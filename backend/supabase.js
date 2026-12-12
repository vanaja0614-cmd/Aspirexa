'use strict';

const { redactSecrets } = require('./redaction');

// =====================================================================
// Supabase Auth bridge
// ---------------------------------------------------------------------
// The ASPIREX app keeps its own lightweight session cookies and per-student
// progress in the local JSON store. Supabase Auth is used as the cloud
// password store so accounts can be verified and recovered from anywhere.
//
// This module intentionally uses Node's built-in fetch instead of pulling in
// @supabase/supabase-js, so the server stays dependency-free. It talks to the
// same GoTrue REST endpoints the official client uses.
//
// Every call fails soft: if Supabase is not configured or temporarily
// unreachable, the caller falls back to the local password hashes so existing
// accounts are never locked out.
// =====================================================================

function pick(...values) {
  for (const value of values) {
    const text = String(value == null ? '' : value).trim();
    if (text) return text;
  }
  return '';
}

function createStore(env) {
  const source = env || {};
  const url = pick(source.SUPABASE_URL, source.NEXT_PUBLIC_SUPABASE_URL).replace(/\/+$/, '');
  const anonKey = pick(
    source.SUPABASE_ANON_KEY,
    source.SUPABASE_PUBLISHABLE_KEY,
    source.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    source.NEXT_PUBLIC_SUPABASE_ANON_KEY
  );
  const serviceKey = pick(
    source.SUPABASE_SERVICE_ROLE_KEY,
    source.SUPABASE_SECRET_KEY,
    source.SUPABASE_SERVICE_KEY
  );
  const adminKey = serviceKey || anonKey;
  // Test runs set this so they never touch the real cloud project.
  const disabled = String(source.ASPIREX_DISABLE_SUPABASE || '') === '1';
  const configured = !disabled && Boolean(url && adminKey);
  const secretValues = [serviceKey, anonKey, adminKey, source.SUPABASE_SERVICE_ROLE_KEY, source.SUPABASE_ANON_KEY]
    .filter(Boolean);

  function safeText(value, fallback) {
    return redactSecrets(String(value == null ? '' : value), {
      secretValues,
      maxLength: 800
    }) || String(fallback || '');
  }

  function isConfigured() {
    return configured;
  }

  function publicUrl() {
    return url;
  }

  async function request(pathname, options) {
    const opts = options || {};
    if (!configured) {
      return { ok: false, configured: false, status: 0, reason: 'not_configured', data: null };
    }
    const key = opts.key || adminKey;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeout || 10000);
    try {
      const headers = Object.assign({
        apikey: key,
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json'
      }, opts.headers || {});
      const response = await fetch(url + pathname, {
        method: opts.method || 'GET',
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: controller.signal
      });
      const text = await response.text();
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch (e) {
          data = { raw: text };
        }
      }
      return { ok: response.ok, configured: true, status: response.status, data };
    } catch (error) {
      const aborted = error && (error.name === 'AbortError' || /aborted/i.test(String(error.message || '')));
      return {
        ok: false,
        configured: true,
        status: 0,
        reason: 'unreachable',
        message: aborted ? 'Supabase request timed out.' : safeText(String((error && error.message) || error), 'Supabase request failed.'),
        data: null
      };
    } finally {
      clearTimeout(timer);
    }
  }

  function errorMessage(data) {
    if (!data || typeof data !== 'object') return '';
    return safeText(
      data.error_description ||
      data.msg ||
      data.message ||
      data.error ||
      (data.error && data.error.message) ||
      ''
    ).trim();
  }

  // Lightweight connectivity probe used by /api/admin/supabase and startup log.
  async function health() {
    if (!configured) return { configured: false, reachable: false };
    const result = await request('/auth/v1/settings', { key: anonKey || adminKey, timeout: 7000 });
    return { configured: true, reachable: Boolean(result.ok), status: result.status, message: result.message || '' };
  }

  // Create a cloud account with a confirmed email (no email round-trip needed).
  async function createUser(details) {
    const payload = {
      email: details.email,
      password: details.password,
      email_confirm: true,
      user_metadata: {
        full_name: details.name || '',
        college: details.college || ''
      }
    };
    const result = await request('/auth/v1/admin/users', { method: 'POST', body: payload });
    if (result.ok && result.data && result.data.id) {
      return { ok: true, id: String(result.data.id), email: details.email };
    }
    if (result.reason === 'unreachable') {
      return { ok: false, reason: 'unreachable', message: result.message };
    }
    if (result.reason === 'not_configured') {
      return { ok: false, reason: 'not_configured' };
    }
    const message = errorMessage(result.data);
    if (
      result.status === 422 ||
      result.status === 409 ||
      /already|registered|exists|duplicate/i.test(message)
    ) {
      return { ok: false, reason: 'exists', message: message || 'Account already exists in Supabase.' };
    }
    return { ok: false, reason: 'error', message: message || 'Supabase returned HTTP ' + result.status };
  }

  // Verify an email/password pair directly against Supabase Auth.
  async function signIn(email, password) {
    const result = await request('/auth/v1/token?grant_type=password', {
      method: 'POST',
      key: anonKey || adminKey,
      body: { email, password }
    });
    if (result.ok && result.data && result.data.user) {
      const user = result.data.user;
      const meta = user.user_metadata || {};
      return {
        ok: true,
        id: String(user.id),
        email: String(user.email || email),
        name: String(meta.full_name || ''),
        college: String(meta.college || '')
      };
    }
    if (result.reason === 'unreachable') {
      return { ok: false, reason: 'unreachable', message: result.message };
    }
    if (result.reason === 'not_configured') {
      return { ok: false, reason: 'not_configured' };
    }
    const message = errorMessage(result.data);
    if (
      result.status === 400 ||
      /invalid login credentials|invalid_grant|user not found|email not confirmed|invalid.*password/i.test(message)
    ) {
      return { ok: false, reason: 'invalid', message: message || 'Invalid login credentials.' };
    }
    return { ok: false, reason: 'error', message: message || 'Supabase returned HTTP ' + result.status };
  }

  async function updatePassword(userId, password) {
    if (!userId) return { ok: false, reason: 'missing_user' };
    const result = await request('/auth/v1/admin/users/' + encodeURIComponent(userId), {
      method: 'PUT',
      body: { password }
    });
    if (result.ok) return { ok: true };
    if (result.reason === 'unreachable') return { ok: false, reason: 'unreachable', message: result.message };
    return { ok: false, reason: 'error', message: errorMessage(result.data) || 'HTTP ' + result.status };
  }

  // Walk the admin user list (paged) to locate an existing account by email.
  async function findUserIdByEmail(email) {
    const target = String(email || '').trim().toLowerCase();
    if (!target) return '';
    for (let page = 1; page <= 10; page += 1) {
      const result = await request('/auth/v1/admin/users?page=' + page + '&per_page=1000');
      if (!result.ok || !result.data || !Array.isArray(result.data.users)) {
        return '';
      }
      const match = result.data.users.find(user =>
        String(user && user.email || '').trim().toLowerCase() === target
      );
      if (match && match.id) return String(match.id);
      if (result.data.users.length < 1000) return '';
    }
    return '';
  }

  async function listUsers() {
    const result = await request('/auth/v1/admin/users?page=1&per_page=1000');
    if (!result.ok || !result.data || !Array.isArray(result.data.users)) {
      return { ok: false, reason: result.reason || 'error', users: [] };
    }
    return {
      ok: true,
      users: result.data.users.map(user => ({
        id: String(user.id || ''),
        email: String(user.email || ''),
        createdAt: user.created_at || '',
        lastSignInAt: user.last_sign_in_at || ''
      }))
    };
  }

  return {
    isConfigured,
    publicUrl,
    health,
    createUser,
    signIn,
    updatePassword,
    findUserIdByEmail,
    listUsers
  };
}

module.exports = { createStore };

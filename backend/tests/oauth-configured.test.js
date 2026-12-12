'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const FAKE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
const FAKE_CLIENT_SECRET = 'test-only-client-secret-value';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aspirex-oauth-configured-'));
const dbPath = path.join(tmpDir, 'test_db.json');
process.env.ASPIREX_DB_PATH = dbPath;
process.env.ASPIREX_DISABLE_SUPABASE = '1';
process.env.SESSION_SECRET = 'oauth-configured-test-session-secret-not-for-production';
process.env.GOOGLE_CLIENT_ID = FAKE_CLIENT_ID;
process.env.GOOGLE_CLIENT_SECRET = FAKE_CLIENT_SECRET;
delete process.env.GOOGLE_OAUTH_REDIRECT;

const { createAppServer } = require('../server');

let server;
let baseUrl;

function requestRaw(method, urlPath, extraHeaders = {}, targetBaseUrl) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, targetBaseUrl || baseUrl);
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers: extraHeaders
    }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: data
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

function cookieHeaders(res) {
  const raw = res.headers['set-cookie'];
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

function oauthCookie(res) {
  const match = cookieHeaders(res).find(value => value.startsWith('ax_oauth_state='));
  return match ? match.split(';')[0] : '';
}

function oauthStateCount() {
  const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  return db.oauthStates ? Object.keys(db.oauthStates).length : 0;
}

function oauthRecord(sid) {
  const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  return (db.oauthStates && db.oauthStates[sid]) || null;
}

test.before(async () => {
  server = createAppServer();
  await new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('status reports configured without exposing credentials', async () => {
  const res = await requestRaw('GET', '/api/auth/google/status');
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.success, true);
  assert.equal(body.configured, true);
  assert.doesNotMatch(res.body, /client-secret|client_secret|GOOGLE_CLIENT/i);
});

test('start redirects to the real Google authorize endpoint with the derived callback', async () => {
  const res = await requestRaw('GET', '/api/auth/google/start');
  assert.equal(res.status, 302);
  const location = new URL(res.headers.location);

  assert.equal(location.origin, 'https://accounts.google.com');
  assert.equal(location.pathname, '/o/oauth2/v2/auth');
  assert.equal(location.searchParams.get('client_id'), FAKE_CLIENT_ID);
  assert.equal(location.searchParams.get('response_type'), 'code');
  assert.equal(location.searchParams.get('scope'), 'openid email profile');
  assert.equal(location.searchParams.get('redirect_uri'), `${baseUrl}/api/auth/google/callback`);
  assert.ok((location.searchParams.get('state') || '').length > 20);

  // The client secret must never travel in a browser-visible redirect.
  assert.ok(!res.headers.location.includes(FAKE_CLIENT_SECRET));
});

test('start issues a short-lived HttpOnly browser-binding cookie and persists a hashed state', async () => {
  const start = await requestRaw('GET', '/api/auth/google/start');
  assert.equal(start.status, 302);

  const cookies = cookieHeaders(start);
  const binding = cookies.find(value => value.startsWith('ax_oauth_state='));
  assert.ok(binding, 'expected an OAuth state cookie');
  assert.match(binding, /HttpOnly/);
  assert.match(binding, /SameSite=Lax/);
  assert.match(binding, /Path=\/api\/auth\/google/);
  const maxAge = Number((binding.match(/Max-Age=(\d+)/) || [])[1]);
  assert.ok(maxAge > 0 && maxAge <= 600, `unexpected cookie lifetime: ${maxAge}`);

  const cookieValue = oauthCookie(start);
  assert.ok(cookieValue.length > 20);
  const cookieSecret = cookieValue.split('=').slice(1).join('=');
  const [sid, browserSecret] = [cookieSecret.split('.')[0], cookieSecret.split('.').slice(1).join('.')];
  assert.ok(sid && browserSecret);

  const record = oauthRecord(sid);
  assert.ok(record, 'OAuth state must be persisted in the database');
  assert.equal(record.sid, sid);
  assert.ok(Number.isFinite(record.expiresAt) && record.expiresAt > Date.now());
  assert.ok(record.expiresAt - record.createdAt <= 10 * 60 * 1000);
  // The stored hash must not contain the raw browser secret.
  assert.ok(record.browserHash && !record.browserHash.includes(browserSecret));
  assert.equal(record.browserHash.length, 64);

  // The signed `state` in the URL must not carry the raw browser secret.
  assert.ok(!new URL(start.headers.location).searchParams.get('state').includes(browserSecret));
});

test('two starts produce independent cryptographic states and cookies', async () => {
  const first = await requestRaw('GET', '/api/auth/google/start');
  const second = await requestRaw('GET', '/api/auth/google/start');
  const stateOne = new URL(first.headers.location).searchParams.get('state');
  const stateTwo = new URL(second.headers.location).searchParams.get('state');
  assert.notEqual(stateOne, stateTwo);
  assert.notEqual(oauthCookie(first), oauthCookie(second));
});

test('callback rejects missing, tampered and expired state without calling Google', async () => {
  for (const query of [
    'state=',
    'state=tampered-value&code=fake-code',
    'state=not.a.valid.token&code=fake-code'
  ]) {
    const res = await requestRaw('GET', `/api/auth/google/callback?${query}`);
    assert.equal(res.status, 302);
    const location = new URL(res.headers.location);
    assert.equal(location.searchParams.get('auth'), 'google');
    assert.equal(location.searchParams.get('error'), 'invalid_state');
    assert.ok(!location.toString().includes('accounts.google.com'));
  }
});

test('callback consumes state before token exchange, so replay is rejected', async () => {
  const start = await requestRaw('GET', '/api/auth/google/start');
  const state = new URL(start.headers.location).searchParams.get('state');
  const cookie = oauthCookie(start);
  const stateCountBefore = oauthStateCount();

  // No `code`: the callback validates and consumes state, then stops before
  // contacting Google. This proves single-use consumption deterministically.
  const first = await requestRaw('GET', `/api/auth/google/callback?state=${encodeURIComponent(state)}`, {
    Cookie: cookie
  });
  assert.equal(first.status, 302);
  assert.equal(new URL(first.headers.location).searchParams.get('error'), 'missing_code');
  assert.equal(oauthStateCount(), stateCountBefore - 1);

  const replay = await requestRaw(
    'GET',
    `/api/auth/google/callback?state=${encodeURIComponent(state)}&code=fake-code`,
    { Cookie: cookie }
  );
  assert.equal(replay.status, 302);
  assert.equal(new URL(replay.headers.location).searchParams.get('error'), 'invalid_state');
});

test('callback rejects a state presented from a different browser and burns it', async () => {
  const start = await requestRaw('GET', '/api/auth/google/start');
  const state = new URL(start.headers.location).searchParams.get('state');
  const cookie = oauthCookie(start);

  const missing = await requestRaw('GET', `/api/auth/google/callback?state=${encodeURIComponent(state)}`);
  assert.equal(new URL(missing.headers.location).searchParams.get('error'), 'invalid_state');

  // Reusing the original browser's cookie after the failed attempt must fail:
  // the mismatched attempt consumed the record.
  const retry = await requestRaw(
    'GET',
    `/api/auth/google/callback?state=${encodeURIComponent(state)}&code=fake-code`,
    { Cookie: cookie }
  );
  assert.equal(new URL(retry.headers.location).searchParams.get('error'), 'invalid_state');

  // A wrong binding secret with the matching sid is also rejected.
  const second = await requestRaw('GET', '/api/auth/google/start');
  const secondState = new URL(second.headers.location).searchParams.get('state');
  const secondCookie = oauthCookie(second);
  const forgedCookie = secondCookie.replace(/\.[^.]*$/, '.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  const forged = await requestRaw(
    'GET',
    `/api/auth/google/callback?state=${encodeURIComponent(secondState)}&code=fake-code`,
    { Cookie: forgedCookie }
  );
  assert.equal(new URL(forged.headers.location).searchParams.get('error'), 'invalid_state');
});

test('concurrent callbacks with one state let exactly one proceed', async () => {
  const start = await requestRaw('GET', '/api/auth/google/start');
  const state = new URL(start.headers.location).searchParams.get('state');
  const cookie = oauthCookie(start);
  const stateCountBefore = oauthStateCount();
  const url = `/api/auth/google/callback?state=${encodeURIComponent(state)}`;

  const results = await Promise.all([
    requestRaw('GET', url, { Cookie: cookie }),
    requestRaw('GET', url, { Cookie: cookie })
  ]);
  const errors = results.map(res => new URL(res.headers.location).searchParams.get('error'));
  assert.equal(errors.filter(value => value === 'missing_code').length, 1);
  assert.equal(errors.filter(value => value === 'invalid_state').length, 1);
  assert.equal(oauthStateCount(), stateCountBefore - 1);
});

test('state survives a process-style restart because it lives in the database', async () => {
  const start = await requestRaw('GET', '/api/auth/google/start');
  const state = new URL(start.headers.location).searchParams.get('state');
  const cookie = oauthCookie(start);

  // A fresh server instance reading the same DB file represents a restart: the
  // in-memory rate limiter is empty, but the OAuth record and signing secret
  // persist. (The JSON store is single-writer, not multi-process atomic.)
  const restarted = createAppServer();
  const restartedBase = await new Promise(resolve => {
    restarted.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${restarted.address().port}`));
  });
  try {
    const res = await requestRaw(
      'GET',
      `/api/auth/google/callback?state=${encodeURIComponent(state)}`,
      { Cookie: cookie },
      restartedBase
    );
    assert.equal(res.status, 302);
    assert.equal(new URL(res.headers.location).searchParams.get('error'), 'missing_code');
  } finally {
    await new Promise(resolve => restarted.close(resolve));
  }
});

test('callback rejects an expired state record and an expired signed state', async () => {
  const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  const sign = payload => {
    const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', db.secret).update(data).digest('base64url');
    return `${data}.${sig}`;
  };

  // Valid signed token, but the persisted record has already expired.
  const expiredSid = 'expired-' + crypto.randomBytes(8).toString('hex');
  const expiredSecret = crypto.randomBytes(32).toString('base64url');
  db.oauthStates = db.oauthStates || {};
  db.oauthStates[expiredSid] = {
    sid: expiredSid,
    returnTo: baseUrl + '/#home',
    redirectUri: baseUrl + '/api/auth/google/callback',
    browserHash: crypto.createHash('sha256').update(expiredSecret).digest('hex'),
    createdAt: Date.now() - 20 * 60 * 1000,
    expiresAt: Date.now() - 1000
  };
  fs.writeFileSync(dbPath, JSON.stringify(db, null, 2), 'utf8');

  const expiredState = sign({ kind: 'google', sid: expiredSid, exp: Date.now() + 60000 });
  const expiredRes = await requestRaw(
    'GET',
    `/api/auth/google/callback?state=${encodeURIComponent(expiredState)}&code=fake`,
    { Cookie: `ax_oauth_state=${expiredSid}.${expiredSecret}` }
  );
  assert.equal(new URL(expiredRes.headers.location).searchParams.get('error'), 'invalid_state');
  assert.equal(oauthRecord(expiredSid), null);

  // Valid record, but the signed state token itself has expired.
  const tokenSid = 'expired-token-' + crypto.randomBytes(8).toString('hex');
  const tokenSecret = crypto.randomBytes(32).toString('base64url');
  db.oauthStates[tokenSid] = {
    sid: tokenSid,
    returnTo: baseUrl + '/#home',
    redirectUri: baseUrl + '/api/auth/google/callback',
    browserHash: crypto.createHash('sha256').update(tokenSecret).digest('hex'),
    createdAt: Date.now(),
    expiresAt: Date.now() + 10 * 60 * 1000
  };
  fs.writeFileSync(dbPath, JSON.stringify(db, null, 2), 'utf8');

  const staleToken = sign({ kind: 'google', sid: tokenSid, exp: Date.now() - 1000 });
  const staleRes = await requestRaw(
    'GET',
    `/api/auth/google/callback?state=${encodeURIComponent(staleToken)}&code=fake`,
    { Cookie: `ax_oauth_state=${tokenSid}.${tokenSecret}` }
  );
  assert.equal(new URL(staleRes.headers.location).searchParams.get('error'), 'invalid_state');
});

test('callback preserves a provider error instead of starting a login', async () => {
  const res = await requestRaw('GET', '/api/auth/google/callback?error=access_denied');
  assert.equal(res.status, 302);
  const location = new URL(res.headers.location);
  assert.equal(location.searchParams.get('auth'), 'google');
  assert.equal(location.searchParams.get('error'), 'access_denied');
});

test('unexpected provider errors are mapped to a safe generic code', async () => {
  const res = await requestRaw('GET', '/api/auth/google/callback?error=' + encodeURIComponent('<script>alert(1)</script>'));
  assert.equal(res.status, 302);
  const location = new URL(res.headers.location);
  assert.equal(location.searchParams.get('error'), 'oauth_error');
});

test('start ignores an external returnTo and stays on the app origin', async () => {
  const res = await requestRaw(
    'GET',
    '/api/auth/google/start?returnTo=' + encodeURIComponent('https://evil.example/steal')
  );
  assert.equal(res.status, 302);
  const location = new URL(res.headers.location);
  // The redirect target after callback is stored in signed state; the Google
  // URL itself must still point at our derived callback, never the attacker.
  assert.equal(location.searchParams.get('redirect_uri'), `${baseUrl}/api/auth/google/callback`);
});

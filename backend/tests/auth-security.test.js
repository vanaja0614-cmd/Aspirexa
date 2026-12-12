'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aspirex-auth-security-'));
const dbPath = path.join(tmpDir, 'test_db.json');
process.env.ASPIREX_DB_PATH = dbPath;
process.env.ASPIREX_DISABLE_SUPABASE = '1';
process.env.SESSION_SECRET = 'auth-security-test-session-secret-not-for-production';
process.env.ADMIN_USERNAME = 'security-admin';
process.env.ADMIN_PASSWORD = 'security-admin-pass';
process.env.APP_BASE_URL = 'https://aspirexa.example';
process.env.RESEND_API_KEY = 're_fake_security_test_key_1234567890';
process.env.RESEND_FROM_EMAIL = 'noreply@aspirexa.example';
// High enough that this suite exercises validation, not throttling.
process.env.RATE_LIMIT_WINDOW_MS = '60000';
process.env.RATE_LIMIT_LOGIN_IP = '1000';
process.env.RATE_LIMIT_LOGIN_ACCOUNT = '1000';
process.env.RATE_LIMIT_REGISTER_IP = '1000';
process.env.RATE_LIMIT_REGISTER_ACCOUNT = '1000';
process.env.RATE_LIMIT_FORGOT_IP = '1000';
process.env.RATE_LIMIT_FORGOT_ACCOUNT = '1000';
process.env.RATE_LIMIT_RESET_IP = '1000';
process.env.RATE_LIMIT_RESET_TOKEN = '1000';

// Simulate a Resend outage without touching the network. Password reset must
// still return the same generic response whether delivery succeeds or fails.
const originalHttpsRequest = https.request;
https.request = function simulatedEmailRequest() {
  const req = new EventEmitter();
  req.setTimeout = () => {};
  req.write = () => {};
  req.destroy = () => {};
  req.end = () => {
    setImmediate(() => req.emit('error', new Error('simulated email provider outage')));
  };
  return req;
};

const { createAppServer } = require('../server');

let server;
let baseUrl;

function requestJson(method, urlPath, body, cookie, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const url = new URL(urlPath, baseUrl);
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers: {
        ...(payload ? {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...extraHeaders
      }
    }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(data); } catch (e) {}
        const setCookie = res.headers['set-cookie'];
        const nextCookie = Array.isArray(setCookie) && setCookie[0] ? setCookie[0].split(';')[0] : cookie;
        resolve({ status: res.statusCode, headers: res.headers, data: parsed, cookie: nextCookie, raw: data });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function readDb() {
  return JSON.parse(fs.readFileSync(dbPath, 'utf8'));
}

function writeDb(db) {
  fs.writeFileSync(dbPath, JSON.stringify(db, null, 2), 'utf8');
}

async function login(email, password) {
  return requestJson('POST', '/api/auth/login', { email, password });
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
  https.request = originalHttpsRequest;
  if (server) await new Promise(resolve => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('registration requires eight characters and never auto-creates a session', async () => {
  const tooShort = await requestJson('POST', '/api/auth/register', {
    name: 'Short Password',
    email: `short-${Date.now()}@example.com`,
    password: '1234567'
  });
  assert.equal(tooShort.status, 400);
  assert.match(tooShort.data.error, /at least 8/i);

  const email = `exactly-eight-${Date.now()}@example.com`;
  const created = await requestJson('POST', '/api/auth/register', {
    name: 'Exactly Eight',
    email,
    password: '12345678'
  });
  assert.equal(created.status, 202);
  assert.equal(created.data.success, true);
  assert.equal(created.cookie, undefined);

  const me = await requestJson('GET', '/api/auth/me', undefined, created.cookie);
  assert.equal(me.data.authenticated, false);

  const signedIn = await login(email, '12345678');
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.data.user.email, email);
});

test('registration responses are identical for a new and an existing address', async () => {
  const email = `enumeration-${Date.now()}@example.com`;
  const first = await requestJson('POST', '/api/auth/register', {
    name: 'First Attempt',
    email,
    password: 'password123'
  });
  const second = await requestJson('POST', '/api/auth/register', {
    name: 'Second Attempt',
    email,
    password: 'completely-different'
  });
  assert.equal(first.status, 202);
  assert.equal(second.status, 202);
  assert.equal(first.raw, second.raw);
});

test('an existing six-character account can still sign in and is not forced to reset', async () => {
  const email = `legacy-six-${Date.now()}@example.com`;
  const salt = crypto.randomBytes(16).toString('hex');
  const legacyPassword = 'abcdef';
  assert.equal(legacyPassword.length, 6);
  const db = readDb();
  const legacyId = 'stu_legacy_' + Date.now();
  db.users[legacyId] = {
    id: legacyId,
    name: 'Legacy Student',
    email,
    college: '',
    createdAt: new Date().toISOString(),
    enrolled: [],
    solved: {},
    testHistory: [],
    roadmapProgress: {},
    authProvider: 'email',
    passwordSalt: salt,
    passwordHash: crypto.scryptSync(legacyPassword, salt, 64).toString('hex')
  };
  writeDb(db);

  const signedIn = await login(email, legacyPassword);
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.data.user.email, email);

  const me = await requestJson('GET', '/api/auth/me', undefined, signedIn.cookie);
  assert.equal(me.data.authenticated, true);
  assert.equal(me.data.user.email, email);
});

test('forgot-password returns the same generic response for known and unknown addresses even when email delivery fails', async () => {
  const knownEmail = `forgot-known-${Date.now()}@example.com`;
  const created = await requestJson('POST', '/api/auth/register', {
    name: 'Forgot Known',
    email: knownEmail,
    password: 'password123'
  });
  assert.equal(created.status, 202);

  const known = await requestJson('POST', '/api/auth/forgot-password', { email: knownEmail });
  const unknown = await requestJson('POST', '/api/auth/forgot-password', {
    email: `forgot-unknown-${Date.now()}@example.com`
  });
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 200);
  assert.equal(known.raw, unknown.raw);
  assert.match(known.data.message, /if an account exists/i);
  assert.doesNotMatch(known.raw, /re_fake_security_test_key|smtp|provider|outage/i);

  // The known address did get a one-time token stored despite the outage.
  const stored = Object.values(readDb().users).find(user => user.email === knownEmail);
  assert.ok(stored.passwordResetTokenHash);
});

test('reset-password requires eight characters, is single-use, and revokes old sessions', async () => {
  const email = `reset-security-${Date.now()}@example.com`;
  const registered = await requestJson('POST', '/api/auth/register', {
    name: 'Reset Security',
    email,
    password: 'password123'
  });
  assert.equal(registered.status, 202);
  const oldLogin = await login(email, 'password123');
  assert.equal(oldLogin.status, 200);
  const oldCookie = oldLogin.cookie;

  const raw = crypto.randomBytes(48).toString('base64url');
  const db = readDb();
  const user = Object.values(db.users).find(item => item.email === email);
  user.passwordResetTokenHash = crypto.createHash('sha256').update(raw).digest('hex');
  user.passwordResetExpiresAt = Date.now() + 30 * 60 * 1000;
  writeDb(db);

  const tooShort = await requestJson('POST', '/api/auth/reset-password', { token: raw, password: '1234567' });
  assert.equal(tooShort.status, 400);
  assert.match(tooShort.data.error, /at least 8/i);

  const reset = await requestJson('POST', '/api/auth/reset-password', { token: raw, password: '12345678' });
  assert.equal(reset.status, 200);
  assert.equal(reset.data.success, true);

  const oldMe = await requestJson('GET', '/api/auth/me', undefined, oldCookie);
  assert.equal(oldMe.data.authenticated, false);
  const newMe = await requestJson('GET', '/api/auth/me', undefined, reset.cookie);
  assert.equal(newMe.data.authenticated, true);

  const reuse = await requestJson('POST', '/api/auth/reset-password', { token: raw, password: 'anotherpass1' });
  assert.equal(reuse.status, 400);
  assert.match(reuse.data.error, /invalid|expired/i);

  const newLogin = await login(email, '12345678');
  assert.equal(newLogin.status, 200);
  const oldPassword = await login(email, 'password123');
  assert.equal(oldPassword.status, 401);
});

test('invalid reset tokens are rejected without revealing whether the account exists', async () => {
  const response = await requestJson('POST', '/api/auth/reset-password', {
    token: 'A'.repeat(43),
    password: 'password123'
  });
  assert.equal(response.status, 400);
  assert.match(response.data.error, /invalid or expired/i);
  assert.doesNotMatch(response.raw, /aspirexa|\.data|backend/i);
});

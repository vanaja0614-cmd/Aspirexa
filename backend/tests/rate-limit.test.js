'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { EventEmitter } = require('node:events');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aspirex-rate-limit-'));
process.env.ASPIREX_DB_PATH = path.join(tmpDir, 'test_db.json');
process.env.ASPIREX_DISABLE_SUPABASE = '1';
process.env.SESSION_SECRET = 'rate-limit-test-session-secret-not-for-production';
process.env.ADMIN_USERNAME = 'rate-admin';
process.env.ADMIN_PASSWORD = 'rate-admin-pass';
process.env.APP_BASE_URL = 'https://aspirexa.example';
process.env.RESEND_API_KEY = 're_fake_rate_limit_key_1234567890';
process.env.RESEND_FROM_EMAIL = 'noreply@aspirexa.example';
// One trusted proxy hop lets each test use a distinct client address without
// interfering with the other tests' buckets.
process.env.TRUSTED_PROXY_HOPS = '1';
process.env.RATE_LIMIT_WINDOW_MS = '60000';
process.env.RATE_LIMIT_LOGIN_IP = '3';
process.env.RATE_LIMIT_LOGIN_ACCOUNT = '2';
process.env.RATE_LIMIT_REGISTER_IP = '3';
process.env.RATE_LIMIT_REGISTER_ACCOUNT = '2';
process.env.RATE_LIMIT_ADMIN_IP = '2';
process.env.RATE_LIMIT_ADMIN_WINDOW_MS = '60000';
process.env.RATE_LIMIT_FORGOT_IP = '2';
process.env.RATE_LIMIT_FORGOT_ACCOUNT = '50';
process.env.RATE_LIMIT_RESET_IP = '4';
process.env.RATE_LIMIT_RESET_TOKEN = '2';

const originalHttpsRequest = https.request;
https.request = function simulatedEmailRequest() {
  const req = new EventEmitter();
  req.setTimeout = () => {};
  req.write = () => {};
  req.destroy = () => {};
  req.end = () => setImmediate(() => req.emit('error', new Error('simulated outage')));
  return req;
};

const { createAppServer } = require('../server');

let server;
let baseUrl;

function requestJson(method, urlPath, body, ip) {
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
        'X-Forwarded-For': ip
      }
    }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(data); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, data: parsed, raw: data });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function assertLimited(res, label) {
  assert.equal(res.status, 429, `${label}: expected 429, got ${res.status}`);
  assert.equal(res.data.success, false);
  assert.match(res.data.error, /too many/i);
  const retryAfter = Number(res.headers['retry-after']);
  assert.ok(Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 60, `${label}: bad Retry-After ${res.headers['retry-after']}`);
  // A generic 429 may mention "account"/"password" in the abstract, but it must
  // never echo the submitted address or hint that a specific account exists.
  assert.doesNotMatch(res.raw, /[^\s"']+@[^\s"']+/);
  assert.doesNotMatch(res.raw, /invalid|incorrect|not found|does not exist|no such/i);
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

test('login account bucket throttles after the configured failures', async () => {
  const email = `locked-${Date.now()}@example.com`;
  const ip = '198.51.100.11';
  const first = await requestJson('POST', '/api/auth/login', { email, password: 'wrong-pass' }, ip);
  const second = await requestJson('POST', '/api/auth/login', { email, password: 'wrong-pass' }, ip);
  assert.equal(first.status, 401);
  assert.equal(second.status, 401);

  const third = await requestJson('POST', '/api/auth/login', { email, password: 'wrong-pass' }, ip);
  assertLimited(third, 'account bucket');

  // Even a correct attempt is refused while the bucket is full.
  const correct = await requestJson('POST', '/api/auth/login', { email, password: 'password123' }, ip);
  assert.equal(correct.status, 429);
});

test('login IP bucket throttles across different accounts', async () => {
  const ip = '198.51.100.12';
  for (let i = 0; i < 3; i += 1) {
    const res = await requestJson('POST', '/api/auth/login', {
      email: `distinct-${Date.now()}-${i}@example.com`,
      password: 'wrong-pass'
    }, ip);
    assert.equal(res.status, 401, `attempt ${i + 1}`);
  }
  const blocked = await requestJson('POST', '/api/auth/login', {
    email: `another-${Date.now()}@example.com`,
    password: 'wrong-pass'
  }, ip);
  assertLimited(blocked, 'ip bucket');
});

test('a successful login clears the account failure counter', async () => {
  const email = `reset-counter-${Date.now()}@example.com`;
  const ip = '198.51.100.13';
  const register = await requestJson('POST', '/api/auth/register', {
    name: 'Counter Reset', email, password: 'password123'
  }, '198.51.100.10');
  assert.equal(register.status, 202);

  assert.equal((await requestJson('POST', '/api/auth/login', { email, password: 'nope-nope' }, ip)).status, 401);
  assert.equal((await requestJson('POST', '/api/auth/login', { email, password: 'password123' }, ip)).status, 200);
  assert.equal((await requestJson('POST', '/api/auth/login', { email, password: 'nope-nope' }, ip)).status, 401);
  assert.equal((await requestJson('POST', '/api/auth/login', { email, password: 'password123' }, ip)).status, 200);
});

test('registration account bucket returns a generic 429 with Retry-After', async () => {
  const email = `register-limit-${Date.now()}@example.com`;
  const ip = '198.51.100.14';
  assert.equal((await requestJson('POST', '/api/auth/register', {
    name: 'Register Limit', email, password: 'password123'
  }, ip)).status, 202);
  assert.equal((await requestJson('POST', '/api/auth/register', {
    name: 'Register Limit', email, password: 'password123'
  }, ip)).status, 202);
  const blocked = await requestJson('POST', '/api/auth/register', {
    name: 'Register Limit', email, password: 'password123'
  }, ip);
  assertLimited(blocked, 'registration account bucket');
});

test('admin login is throttled independently', async () => {
  const ip = '198.51.100.15';
  const bad = { username: 'rate-admin', password: 'wrong' };
  assert.equal((await requestJson('POST', '/api/admin/login', bad, ip)).status, 401);
  assert.equal((await requestJson('POST', '/api/admin/login', bad, ip)).status, 401);
  const blocked = await requestJson('POST', '/api/admin/login', {
    username: 'rate-admin', password: 'rate-admin-pass'
  }, ip);
  assertLimited(blocked, 'admin bucket');
});

test('forgot-password IP bucket returns a generic 429', async () => {
  const ip = '198.51.100.16';
  for (let i = 0; i < 2; i += 1) {
    const res = await requestJson('POST', '/api/auth/forgot-password', {
      email: `forgot-limit-${Date.now()}-${i}@example.com`
    }, ip);
    assert.equal(res.status, 200);
  }
  const blocked = await requestJson('POST', '/api/auth/forgot-password', {
    email: `forgot-limit-${Date.now()}-x@example.com`
  }, ip);
  assertLimited(blocked, 'forgot ip bucket');
});

test('reset-password token bucket throttles repeated attempts', async () => {
  const ip = '198.51.100.17';
  const token = 'A'.repeat(43);
  assert.equal((await requestJson('POST', '/api/auth/reset-password', { token, password: 'password123' }, ip)).status, 400);
  assert.equal((await requestJson('POST', '/api/auth/reset-password', { token, password: 'password123' }, ip)).status, 400);
  const blocked = await requestJson('POST', '/api/auth/reset-password', { token, password: 'password123' }, ip);
  assertLimited(blocked, 'reset token bucket');
});

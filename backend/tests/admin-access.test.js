'use strict';

// Regression coverage for admin/student separation. This file runs in its own
// process so the server module reads configured (non-default) test credentials.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aspirex-admin-access-'));
process.env.ASPIREX_DB_PATH = path.join(tmpDir, 'db.json');
process.env.ASPIREX_DISABLE_SUPABASE = '1';
process.env.SESSION_SECRET = 'admin-access-test-session-secret-0123456789abcdef';
process.env.ADMIN_USERNAME = 'admin-access-test-user';
process.env.ADMIN_PASSWORD = 'admin-access-test-password-not-default';

const { createAppServer } = require('../server');

let server;
let baseUrl;

function request(method, urlPath, body, cookie) {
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
        ...(cookie ? { Cookie: cookie } : {})
      }
    }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(data); } catch (e) {}
        const setCookie = res.headers['set-cookie'];
        const nextCookie = Array.isArray(setCookie) && setCookie[0] ? setCookie[0].split(';')[0] : cookie;
        resolve({ status: res.statusCode, body: parsed, cookie: nextCookie, raw: data });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test.before(async () => {
  server = createAppServer();
  await new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('a student session cannot reach admin APIs, even if copied into the admin cookie', async () => {
  const email = 'separated.' + Date.now() + '@example.test';
  const password = 'a-long-enough-password';
  const reg = await request('POST', '/api/auth/register', { name: 'Separated Student', email, password });
  assert.equal(reg.status, 202);
  const login = await request('POST', '/api/auth/login', { email, password });
  assert.equal(login.status, 200);
  assert.match(login.cookie, /^cc_session=/);

  const asStudent = await request('GET', '/api/admin/me', undefined, login.cookie);
  assert.equal(asStudent.status, 401, 'cc_session must never authenticate the admin portal');

  const studentToken = login.cookie.slice('cc_session='.length);
  const asAdminCookie = await request('GET', '/api/admin/me', undefined, 'ax_admin_session=' + studentToken);
  assert.equal(asAdminCookie.status, 401, 'a student token must not be accepted as an admin token');

  const stats = await request('GET', '/api/admin/stats', undefined, login.cookie);
  assert.equal(stats.status, 401);
});

test('wrong admin password is rejected without a session while the correct one works', async () => {
  const wrong = await request('POST', '/api/admin/login', {
    username: process.env.ADMIN_USERNAME,
    password: 'definitely-the-wrong-password'
  });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.success, false);
  assert.ok(!wrong.cookie || !/^ax_admin_session=/.test(wrong.cookie), 'wrong password must not issue an admin cookie');

  const blank = await request('POST', '/api/admin/login', { username: '', password: '' });
  assert.equal(blank.status, 401);
  assert.ok(!blank.cookie || !/^ax_admin_session=/.test(blank.cookie));

  const ok = await request('POST', '/api/admin/login', {
    username: process.env.ADMIN_USERNAME,
    password: process.env.ADMIN_PASSWORD
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.success, true);
  assert.match(ok.cookie, /^ax_admin_session=/);

  const me = await request('GET', '/api/admin/me', undefined, ok.cookie);
  assert.equal(me.status, 200);
  assert.equal(me.body.admin.role, 'admin');

  const stats = await request('GET', '/api/admin/stats', undefined, ok.cookie);
  assert.equal(stats.status, 200);
  assert.equal(stats.body.success, true);
});

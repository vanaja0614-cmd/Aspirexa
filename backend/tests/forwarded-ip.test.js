'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aspirex-forwarded-ip-'));
process.env.ASPIREX_DB_PATH = path.join(tmpDir, 'test_db.json');
process.env.ASPIREX_DISABLE_SUPABASE = '1';
process.env.SESSION_SECRET = 'forwarded-ip-test-session-secret-not-for-production';
delete process.env.TRUSTED_PROXY_HOPS;
process.env.RATE_LIMIT_WINDOW_MS = '60000';
process.env.RATE_LIMIT_LOGIN_IP = '2';
process.env.RATE_LIMIT_LOGIN_ACCOUNT = '50';

const { createAppServer } = require('../server');

let server;
let baseUrl;

function loginWithHeaders(email, headers) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ email, password: 'wrong-password' });
    const url = new URL('/api/auth/login', baseUrl);
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        ...headers
      }
    }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(data); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, data: parsed });
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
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

test('spoofed X-Forwarded-For / X-Real-IP values cannot bypass the IP bucket when no proxy is trusted', async () => {
  assert.equal((await loginWithHeaders(`spoof-a-${Date.now()}@example.com`, {
    'X-Forwarded-For': '203.0.113.1',
    'X-Real-IP': '203.0.113.1'
  })).status, 401);
  assert.equal((await loginWithHeaders(`spoof-b-${Date.now()}@example.com`, {
    'X-Forwarded-For': '203.0.113.2, 203.0.113.3',
    'X-Real-IP': '203.0.113.3'
  })).status, 401);

  // A fresh spoofed address must still be rejected: identity is the socket
  // peer (127.0.0.1) because hops default to zero.
  const blocked = await loginWithHeaders(`spoof-c-${Date.now()}@example.com`, {
    'X-Forwarded-For': '203.0.113.4',
    'X-Real-IP': '203.0.113.4',
    Forwarded: 'for=203.0.113.4'
  });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers['retry-after']) > 0);
  assert.match(blocked.data.error, /too many/i);
});

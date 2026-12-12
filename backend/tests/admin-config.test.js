'use strict';

// Regression coverage for admin login when Railway has not configured
// ADMIN_USERNAME/ADMIN_PASSWORD. This file must run in its own process so the
// server module reads an environment without admin credentials.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aspirex-admin-config-'));
process.env.ASPIREX_DB_PATH = path.join(tmpDir, 'db.json');
process.env.ASPIREX_DISABLE_SUPABASE = '1';
process.env.APP_BASE_URL = 'https://app.example.invalid';
delete process.env.ADMIN_USERNAME;
delete process.env.ADMIN_PASSWORD;

const { createAppServer } = require('../server');

function postJson(port, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        resolve({ status: res.statusCode, body: parsed, setCookie: res.headers['set-cookie'] });
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

test('admin login is refused when ADMIN_USERNAME/ADMIN_PASSWORD are unset', async () => {
  const server = createAppServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const blank = await postJson(port, '/api/admin/login', { username: '', password: '' });
    assert.equal(blank.status, 503);
    assert.equal(blank.body.success, false);
    assert.ok(!blank.setCookie, 'blank credentials must not receive an admin cookie');

    const named = await postJson(port, '/api/admin/login', { username: 'anything', password: '' });
    assert.equal(named.status, 503);
    assert.ok(!named.setCookie);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('admin comparison uses constant-time crypto and no plain inequality', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(source, /crypto\.timingSafeEqual\(left, right\)/);
  assert.match(source, /createHash\('sha256'\)/);
  assert.ok(!/username\s*!==\s*ADMIN_USERNAME\s*\|\|\s*password\s*!==\s*ADMIN_PASSWORD/.test(source));
});

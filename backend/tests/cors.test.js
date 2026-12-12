'use strict';

// CORS regression coverage. Runs in its own process because APP_BASE_URL and
// NODE_ENV are read once when the server module loads.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aspirex-cors-'));
process.env.ASPIREX_DB_PATH = path.join(tmpDir, 'db.json');
process.env.ASPIREX_DISABLE_SUPABASE = '1';
process.env.NODE_ENV = 'production';
// Trailing slash is deliberately included to prove the value is normalized and
// to prove the public origin is configuration, not a hard-coded literal.
const PUBLIC_ORIGIN = 'https://frontend-production-54dee9f9.up.railway.app';
process.env.APP_BASE_URL = PUBLIC_ORIGIN + '/';
delete process.env.ADMIN_USERNAME;
delete process.env.ADMIN_PASSWORD;

const { createAppServer } = require('../server');

function request(port, method, urlPath, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: headers || {}
    }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('CORS allows only the configured public origin with credentials', async () => {
  const server = createAppServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const allowed = await request(port, 'GET', '/api/health', { Origin: PUBLIC_ORIGIN });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers['access-control-allow-origin'], PUBLIC_ORIGIN);
    assert.equal(allowed.headers['access-control-allow-credentials'], 'true');
    assert.notEqual(allowed.headers['access-control-allow-origin'], '*');

    const preflight = await request(port, 'OPTIONS', '/api/auth/login', {
      Origin: PUBLIC_ORIGIN,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type, authorization'
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], PUBLIC_ORIGIN);
    assert.equal(preflight.headers['access-control-allow-credentials'], 'true');
    assert.match(preflight.headers['access-control-allow-methods'] || '', /POST/);
    assert.match(String(preflight.headers['access-control-allow-headers'] || '').toLowerCase(), /content-type/);
    assert.match(String(preflight.headers['access-control-allow-headers'] || '').toLowerCase(), /authorization/);

    const disallowed = await request(port, 'GET', '/api/health', { Origin: 'https://evil.example' });
    assert.equal(disallowed.status, 200);
    assert.equal(disallowed.headers['access-control-allow-origin'], undefined);
    assert.equal(disallowed.headers['access-control-allow-credentials'], undefined);

    const disallowedPreflight = await request(port, 'OPTIONS', '/api/auth/login', {
      Origin: 'https://evil.example',
      'Access-Control-Request-Method': 'POST'
    });
    assert.equal(disallowedPreflight.status, 204);
    assert.equal(disallowedPreflight.headers['access-control-allow-origin'], undefined);

    // Loopback is a development convenience only; it must not be allowed in
    // production mode.
    const loopback = await request(port, 'GET', '/api/health', { Origin: 'http://localhost:4000' });
    assert.equal(loopback.headers['access-control-allow-origin'], undefined);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('the public frontend origin is configuration, not a hard-coded source literal', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(source.includes('ENV.APP_BASE_URL'), 'server must read APP_BASE_URL from the environment');
  assert.ok(!source.includes('frontend-production-54dee9f9'), 'public frontend origin must not be hard-coded');
  assert.ok(!/Access-Control-Allow-Origin['"],\s*['"]\*/.test(source), 'credentialed CORS must never use a wildcard origin');
});

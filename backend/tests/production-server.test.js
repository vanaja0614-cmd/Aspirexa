'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProductionServer, createGracefulShutdown } = require('../../frontend/production-server');

const FRONTEND_DIR = path.join(__dirname, '..', '..', 'frontend');

function listen(server) {
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function close(server) {
  return new Promise(resolve => server.close(() => resolve()));
}

function requestRaw(base, target, options = {}, bodyChunks = []) {
  const baseUrl = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: baseUrl.hostname,
      port: baseUrl.port,
      protocol: baseUrl.protocol,
      path: target,
      method: options.method || 'GET',
      headers: options.headers || {}
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
    for (const chunk of bodyChunks) req.write(chunk);
    req.end();
  });
}

function request(url, options = {}, bodyChunks = []) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method: options.method || 'GET',
      headers: options.headers || {}
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
    for (const chunk of bodyChunks) req.write(chunk);
    req.end(options.body == null ? undefined : options.body);
  });
}

test('production server serves static assets, SPA, admin routes, cache policy, and health checks', async t => {
  const server = createProductionServer({ frontendDir: FRONTEND_DIR, backendUrl: 'http://127.0.0.1:1' });
  const base = await listen(server);
  t.after(() => close(server));

  const home = await request(base + '/');
  assert.equal(home.status, 200);
  assert.match(home.headers['content-type'], /text\/html/);
  assert.equal(home.headers['cache-control'], 'no-store');
  assert.match(home.body, /ASPIREXA/);
  assert.equal(home.headers['x-content-type-options'], 'nosniff');

  const admin = await request(base + '/admin');
  assert.equal(admin.status, 200);
  assert.match(admin.body, /admin-login-form/);
  assert.match(admin.body, /ASPIREXA Admin/);
  assert.equal(admin.headers['cache-control'], 'no-store');

  const adminSlash = await request(base + '/admin/');
  assert.equal(adminSlash.status, 200);
  assert.match(adminSlash.body, /admin-login-form/);

  const adminHtml = await request(base + '/admin.html');
  assert.equal(adminHtml.status, 200);
  assert.match(adminHtml.body, /admin-login-form/);

  const interview = await request(base + '/#mockinterview');
  // Fragments are not sent to HTTP; test the student SPA shell separately.
  assert.equal(interview.status, 200);

  const spa = await request(base + '/courses');
  assert.equal(spa.status, 200);
  assert.match(spa.body, /aspirex-interview-root/);
  assert.equal(spa.headers['cache-control'], 'no-store');

  const css = await request(base + '/css/style.css');
  assert.equal(css.status, 200);
  assert.match(css.headers['content-type'], /text\/css/);
  assert.equal(css.headers['cache-control'], 'public, max-age=31536000, immutable');

  const js = await request(base + '/js/app.js?v=23');
  assert.equal(js.status, 200);
  assert.match(js.headers['content-type'], /javascript/);

  const logo = await request(base + '/assets/aspirexa-logo.png');
  assert.equal(logo.status, 200);
  assert.equal(logo.headers['content-type'], 'image/png');

  const favicon = await request(base + '/assets/favicon.svg');
  assert.equal(favicon.status, 200);
  assert.equal(favicon.headers['content-type'], 'image/svg+xml');

  const missingAsset = await request(base + '/missing.png');
  assert.equal(missingAsset.status, 404);

  const health = await request(base + '/healthz');
  assert.equal(health.status, 200);
  assert.deepEqual(JSON.parse(health.body), { status: 'ok' });
  assert.equal(health.headers['cache-control'].includes('no-store'), true);
  assert.ok(!health.body.includes('BACKEND_URL'));
  assert.ok(!health.body.includes(FRONTEND_DIR));

  const head = await request(base + '/css/style.css', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
  assert.ok(Number(head.headers['content-length']) > 0);
});

test('production server blocks path traversal, dotfiles, Git, .env, .data, symlinks, and arbitrary targets', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aspirexa-prod-static-'));
  const root = path.join(temp, 'frontend');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'index.html'), '<html><body>ASPIREXA test</body></html>');
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=do-not-serve');
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, '.git', 'config'), 'secret');
  fs.mkdirSync(path.join(root, '.data'));
  fs.writeFileSync(path.join(root, '.data', 'cc_db.local.json'), '{"secret":true}');
  fs.writeFileSync(path.join(root, 'public.txt'), 'safe');
  // Server code and package metadata live beside the browser bundle in the real
  // deployment and must never be downloadable.
  fs.writeFileSync(path.join(root, 'production-server.js'), 'SERVER_SOURCE_MARKER');
  fs.writeFileSync(path.join(root, 'dev-server.js'), 'DEV_SOURCE_MARKER');
  fs.writeFileSync(path.join(root, 'server.js'), 'BACKEND_SOURCE_MARKER');
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"PACKAGE_MARKER"}');
  fs.writeFileSync(path.join(root, 'package-lock.json'), '{"lockfileVersion":"LOCK_MARKER"}');

  // A symlink inside the served root cannot escape to files outside it.
  const outside = path.join(temp, 'outside.txt');
  fs.writeFileSync(outside, 'outside');
  try { fs.symlinkSync(outside, path.join(root, 'link.txt')); } catch { /* Windows privileges */ }

  const server = createProductionServer({ frontendDir: root, backendUrl: 'http://127.0.0.1:1' });
  const base = await listen(server);
  t.after(async () => { await close(server); fs.rmSync(temp, { recursive: true, force: true }); });

  const blocked = [
    '/../package.json',
    '/..%2Fpackage.json',
    '/%2e%2e%2fpackage.json',
    '/%2E%2E%2Fpackage.json',
    '/..%5Cpackage.json',
    '/%2e%2e%5cpackage.json',
    '/js/../../.env',
    '/js/%2e%2e%2f.env',
    '/js%2f..%2f.env',
    '/./.env',
    '/.env',
    '/%2Eenv',
    '/.ENV',
    '/.git/config',
    '/.git%2Fconfig',
    '/.data/cc_db.local.json',
    '/.data%2Fcc_db.local.json',
    '/%2Edata/cc_db.local.json',
    '/production-server.js',
    '/dev-server.js',
    '/server.js',
    '/package.json',
    '/package-lock.json',
    '/production-server%2Ejs',
    '/dev-server%2Ejs',
    '/package%2Ejson',
    '/%70ackage.json',
    '/./production-server.js',
    '/link.txt'
  ];

  for (const requestPath of blocked) {
    const res = await request(base + requestPath);
    assert.ok(res.status === 403 || res.status === 404 || res.status === 400, `${requestPath} returned ${res.status}`);
    assert.ok(!res.body.includes('SECRET=do-not-serve'));
    assert.ok(!res.body.includes('"secret":true'));
    assert.ok(!res.body.includes('outside'));
    assert.ok(!res.body.includes('_SOURCE_MARKER'));
    assert.ok(!res.body.includes('PACKAGE_MARKER'));
    assert.ok(!res.body.includes('LOCK_MARKER'));
  }

  const safe = await request(base + '/public.txt');
  assert.equal(safe.status, 200);
  assert.equal(safe.body, 'safe');

  // No backend URL can override the configured upstream origin.
  const absolute = await requestRaw(base, 'http://evil.example/api');
  assert.ok(absolute.status === 400 || absolute.status === 403 || absolute.status === 404);
  const slashAbsolute = await requestRaw(base, '//evil.example/api');
  assert.ok(slashAbsolute.status === 400 || slashAbsolute.status === 403 || slashAbsolute.status === 404);
});

test('production server rejects unsafe backend URLs and does not expose embedded credentials', () => {
  assert.throws(() => createProductionServer({ backendUrl: 'file:///etc/passwd' }));
  const embeddedCredentialsUrl = 'http://' + 'user:password@example.com';
  assert.throws(() => createProductionServer({ backendUrl: embeddedCredentialsUrl }));
  assert.throws(() => createProductionServer({ backendUrl: 'not a url' }));
});

test('proxy preserves method, path, query, streaming body, cookies and auth while discarding spoofed forwarding headers', async t => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8')
      });
      res.statusCode = 201;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Set-Cookie', ['session=test; Path=/; HttpOnly', 'admin=test; Path=/; Secure; SameSite=Lax']);
      res.setHeader('X-Upstream', 'preserved');
      res.end(JSON.stringify({ ok: true, received: Buffer.concat(chunks).toString('utf8') }));
    });
  });
  const backendBase = await listen(upstream);
  t.after(() => close(upstream));

  const server = createProductionServer({ frontendDir: FRONTEND_DIR, backendUrl: backendBase });
  const base = await listen(server);
  t.after(() => close(server));

  const response = await request(
    base + '/api/admin/me?x=1&x=2&x=3&name=a%20b&note=x\\y',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: 'cc_session=abc; ax_admin_session=def',
        Authorization: 'Bearer test-token',
        'X-Custom-Header': 'custom-value',
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'evil.example.com',
        'X-Forwarded-For': '203.0.113.10',
        'X-Forwarded-Port': '4443',
        'X-Forwarded-Prefix': '/spoof',
        'X-Real-IP': '203.0.113.10',
        Forwarded: 'for=203.0.113.10;host=evil.example.com;proto=https'
      }
    },
    ['{"hello":', '"world"}']
  );

  assert.equal(response.status, 201);
  assert.equal(response.headers['x-upstream'], 'preserved');
  const responseCookies = response.headers['set-cookie'] || [];
  assert.ok(responseCookies.some(v => v.includes('session=test') && v.includes('HttpOnly')));
  assert.ok(responseCookies.some(v => v.includes('admin=test') && v.includes('Secure') && v.includes('SameSite=Lax')));
  assert.deepEqual(JSON.parse(response.body), { ok: true, received: '{"hello":"world"}' });

  assert.equal(seen.length, 1);
  const forwarded = seen[0];
  assert.equal(forwarded.method, 'POST');
  assert.equal(forwarded.url, '/api/admin/me?x=1&x=2&x=3&name=a%20b&note=x\\y');
  assert.equal(forwarded.body, '{"hello":"world"}');
  assert.equal(forwarded.headers.cookie, 'cc_session=abc; ax_admin_session=def');
  assert.equal(forwarded.headers.authorization, 'Bearer test-token');
  assert.equal(forwarded.headers['x-custom-header'], 'custom-value');
  assert.equal(forwarded.headers.host, new URL(backendBase).host);
  assert.ok(!forwarded.headers.host.includes('evil.example.com'));

  // The browser's forwarding headers are overwritten, not appended to.
  assert.equal(forwarded.headers['x-forwarded-for'], '127.0.0.1');
  assert.equal(forwarded.headers['x-real-ip'], '127.0.0.1');
  assert.equal(forwarded.headers['x-forwarded-proto'], 'http');
  assert.equal(forwarded.headers['x-forwarded-host'], undefined);
  assert.equal(forwarded.headers['x-forwarded-port'], undefined);
  assert.equal(forwarded.headers['x-forwarded-prefix'], undefined);
  assert.equal(forwarded.headers.forwarded, undefined);
});

test('trusted proxy hops accept only the verified client address and ignore client-supplied entries', async t => {
  let seenHeaders = null;
  const upstream = http.createServer((req, res) => {
    seenHeaders = req.headers;
    res.end('ok');
  });
  const backendBase = await listen(upstream);
  t.after(() => close(upstream));

  const server = createProductionServer({
    frontendDir: FRONTEND_DIR,
    backendUrl: backendBase,
    trustedProxyHops: 1,
    publicOrigin: 'https://aspirexa.example'
  });
  const base = await listen(server);
  t.after(() => close(server));

  await request(base + '/api/health', {
    headers: {
      // The browser tries to inject its own address first. With one trusted
      // proxy, the right-most value is the verified client.
      'X-Forwarded-For': '6.6.6.6, 198.51.100.7',
      'X-Real-IP': '6.6.6.6',
      'X-Forwarded-Host': 'evil.example',
      'X-Forwarded-Proto': 'http'
    }
  });

  assert.equal(seenHeaders['x-forwarded-for'], '198.51.100.7');
  assert.equal(seenHeaders['x-real-ip'], '198.51.100.7');
  assert.equal(seenHeaders['x-forwarded-proto'], 'https');
  assert.equal(seenHeaders['x-forwarded-host'], 'aspirexa.example');
  assert.equal(seenHeaders['x-forwarded-port'], '443');
});

test('uploads are proxied with streaming bodies, query strings, paths, cookies, and response status', async t => {
  let received = null;
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      received = {
        method: req.method,
        url: req.url,
        cookie: req.headers.cookie,
        authorization: req.headers.authorization,
        contentType: req.headers['content-type'],
        body: Buffer.concat(chunks).toString('utf8')
      };
      res.statusCode = 204;
      res.end();
    });
  });
  const backendBase = await listen(upstream);
  t.after(() => close(upstream));

  const server = createProductionServer({ frontendDir: FRONTEND_DIR, backendUrl: backendBase });
  const base = await listen(server);
  t.after(() => close(server));

  const response = await request(
    base + '/uploads/file.txt?download=1&x=2',
    {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Cookie: 'a=b', Authorization: 'Bearer test' }
    },
    ['chunk-one-', 'chunk-two-', 'chunk-three']
  );
  assert.equal(response.status, 204);
  assert.equal(received.method, 'POST');
  assert.equal(received.url, '/uploads/file.txt?download=1&x=2');
  assert.equal(received.cookie, 'a=b');
  assert.equal(received.authorization, 'Bearer test');
  assert.equal(received.contentType, 'text/plain');
  assert.equal(received.body, 'chunk-one-chunk-two-chunk-three');
});

test('proxy supports uploads GET, query preservation, public paths, and does not match arbitrary namespaces', async t => {
  let requestedUrl = '';
  const upstream = http.createServer((req, res) => { requestedUrl = req.url; res.end('upload'); });
  const backendBase = await listen(upstream);
  t.after(() => close(upstream));
  const server = createProductionServer({ frontendDir: FRONTEND_DIR, backendUrl: backendBase });
  const base = await listen(server);
  t.after(() => close(server));

  const response = await request(base + '/uploads/a%20file.pdf?download=1#fragment-not-sent'.replace('#fragment-not-sent', ''));
  assert.equal(response.status, 200);
  assert.equal(response.body, 'upload');
  assert.equal(requestedUrl, '/uploads/a%20file.pdf?download=1');

  const notProxy = await request(base + '/apiary');
  assert.equal(notProxy.status, 200); // Unknown non-asset SPA route, not proxied.
});

test('upstream failures return safe 502; timeouts return safe 504; no backend details leak', async t => {
  // Connection refused.
  const unused = http.createServer();
  const unusedBase = await listen(unused);
  await close(unused);
  const server = createProductionServer({ frontendDir: FRONTEND_DIR, backendUrl: unusedBase, upstreamTimeoutMs: 50 });
  const base = await listen(server);
  t.after(() => close(server));

  const failure = await request(base + '/api/health');
  assert.equal(failure.status, 502);
  const failureBody = JSON.parse(failure.body);
  assert.equal(failureBody.success, false);
  assert.equal(failureBody.code, 'BACKEND_UNAVAILABLE');
  assert.ok(!failure.body.includes(unusedBase));
  assert.ok(!failure.body.includes('ECONNREFUSED'));

  // Slow upstream.
  const slow = http.createServer(() => { /* intentionally no response */ });
  const slowBase = await listen(slow);
  const slowServer = createProductionServer({ frontendDir: FRONTEND_DIR, backendUrl: slowBase, upstreamTimeoutMs: 50 });
  const slowFrontendBase = await listen(slowServer);
  t.after(async () => { await close(slowServer); await close(slow); });

  const timeout = await request(slowFrontendBase + '/api/slow');
  assert.equal(timeout.status, 504);
  const timeoutBody = JSON.parse(timeout.body);
  assert.equal(timeoutBody.code, 'BACKEND_TIMEOUT');
  assert.ok(!timeout.body.includes('UPSTREAM_TIMEOUT'));
});

test('only intended API/upload namespaces can reach configured backend; no arbitrary open proxy', async t => {
  let hits = 0;
  const upstream = http.createServer((req, res) => { hits += 1; res.end('ok'); });
  const backendBase = await listen(upstream);
  t.after(() => close(upstream));
  const server = createProductionServer({ frontendDir: FRONTEND_DIR, backendUrl: backendBase });
  const base = await listen(server);
  t.after(() => close(server));

  for (const p of ['/', '/admin', '/apiary', '/uploadsx', '/evil', '/apiish']) await request(base + p);
  assert.equal(hits, 0);

  await request(base + '/api/health');
  await request(base + '/uploads/x');
  assert.equal(hits, 2);

  const evil = await request(base + '/api/http://evil.example/x');
  assert.ok(evil.status === 200 || evil.status === 400 || evil.status === 403);
  // `/api/http://evil.example/x` can only reach configured backend `/api/http://evil.example/x`, never evil.example origin.
});

test('methods are constrained on static routes while proxy preserves arbitrary methods', async t => {
  let methodSeen = '';
  const upstream = http.createServer((req, res) => { methodSeen = req.method; res.end('ok'); });
  const backendBase = await listen(upstream);
  t.after(() => close(upstream));
  const server = createProductionServer({ frontendDir: FRONTEND_DIR, backendUrl: backendBase });
  const base = await listen(server);
  t.after(() => close(server));

  assert.equal((await request(base + '/', { method: 'POST' })).status, 405);
  assert.equal((await request(base + '/healthz', { method: 'POST' })).status, 405);
  const proxied = await request(base + '/api/test', { method: 'PATCH', body: 'x' });
  assert.equal(proxied.status, 200);
  assert.equal(methodSeen, 'PATCH');
});

test('graceful shutdown closes server and is idempotent', async () => {
  const server = createProductionServer({ backendUrl: 'http://127.0.0.1:1' });
  const base = await listen(server);
  const response = await request(base + '/healthz');
  assert.equal(response.status, 200);
  const shutdown = createGracefulShutdown(server, { timeoutMs: 100 });
  await shutdown();
  await shutdown();
  assert.equal(server.listening, false);
});

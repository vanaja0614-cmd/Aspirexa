'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aspirex-upload-security-'));
process.env.ASPIREX_DB_PATH = path.join(tmpDir, 'test_db.json');
process.env.ASPIREX_DISABLE_SUPABASE = '1';
process.env.SESSION_SECRET = 'upload-security-test-session-secret-not-for-production';
process.env.ADMIN_USERNAME = 'upload-admin';
process.env.ADMIN_PASSWORD = 'upload-admin-pass';
process.env.APP_BASE_URL = 'https://uploads.example';
process.env.MAX_UPLOAD_BYTES = '4096';
process.env.RATE_LIMIT_WINDOW_MS = '60000';
process.env.RATE_LIMIT_LOGIN_IP = '1000';
process.env.RATE_LIMIT_LOGIN_ACCOUNT = '1000';
process.env.RATE_LIMIT_REGISTER_IP = '1000';
process.env.RATE_LIMIT_REGISTER_ACCOUNT = '1000';
process.env.RATE_LIMIT_ADMIN_IP = '1000';
process.env.RATE_LIMIT_FORGOT_IP = '1000';
process.env.RATE_LIMIT_FORGOT_ACCOUNT = '1000';
process.env.RATE_LIMIT_RESET_IP = '1000';
process.env.RATE_LIMIT_RESET_TOKEN = '1000';

const { createAppServer } = require('../server');

const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');
const createdFiles = new Set();
let createdSymlink = '';

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PNG = Buffer.from(PNG_BASE64, 'base64');

let server;
let baseUrl;
let adminCookie = '';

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

function requestBinary(urlPath) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: 'GET'
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks)
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function uploadFile(fileName, base64) {
  const response = await requestJson('POST', '/api/admin/upload', { fileName, base64 }, adminCookie);
  if (response.status === 200 && response.data.fileName) createdFiles.add(response.data.fileName);
  return response;
}

async function publishCourse(url, extra = {}) {
  return requestJson('POST', '/api/admin/courses', {
    title: 'Upload Security ' + Date.now(),
    url,
    published: true,
    ...extra
  }, adminCookie);
}

test.before(async () => {
  server = createAppServer();
  await new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
  const login = await requestJson('POST', '/api/admin/login', {
    username: 'upload-admin',
    password: 'upload-admin-pass'
  });
  assert.equal(login.status, 200);
  adminCookie = login.cookie;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  for (const name of createdFiles) {
    try { fs.rmSync(path.join(UPLOADS_DIR, name), { force: true }); } catch (e) {}
  }
  if (createdSymlink) {
    try { fs.rmSync(createdSymlink, { force: true }); } catch (e) {}
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('admin upload requires an authenticated admin', async () => {
  const response = await requestJson('POST', '/api/admin/upload', {
    fileName: 'anon.png',
    base64: `data:image/png;base64,${PNG.toString('base64')}`
  });
  assert.equal(response.status, 401);
});

test('upload rejects unsupported extensions, bad magic bytes, MIME mismatches, and oversized files', async () => {
  const executable = await uploadFile('payload.exe', 'TVqQAAMAAAAEAAAA//8AALgAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==');
  assert.equal(executable.status, 400);
  assert.match(executable.data.error, /unsupported/i);

  const fakePdf = await uploadFile('fake.pdf', `data:application/pdf;base64,${Buffer.from('this is not a pdf').toString('base64')}`);
  assert.equal(fakePdf.status, 400);
  assert.match(fakePdf.data.error, /does not match/i);

  const wrongMime = await uploadFile('wrong.png', `data:text/plain;base64,${PNG.toString('base64')}`);
  assert.equal(wrongMime.status, 400);
  assert.match(wrongMime.data.error, /does not match/i);

  const tooLarge = Buffer.concat([PNG, Buffer.alloc(5000 - PNG.length, 0x41)]);
  const oversized = await uploadFile('large.png', `data:image/png;base64,${tooLarge.toString('base64')}`);
  assert.equal(oversized.status, 413);
  assert.match(oversized.data.error, /too large/i);

  const invalidBase64 = await uploadFile('bad.png', '!!!this-is-not-base64!!!');
  assert.equal(invalidBase64.status, 400);
  assert.match(invalidBase64.data.error, /invalid upload/i);
  assert.doesNotMatch(invalidBase64.raw, /uploads|ENOENT|backend|\.data/i);
});

test('uploaded filenames are regenerated without traversal and never echo filesystem paths', async () => {
  const response = await uploadFile('../../evil name.png', `data:image/png;base64,${PNG.toString('base64')}`);
  assert.equal(response.status, 200);
  assert.match(response.data.fileName, /^[0-9]+_[a-f0-9]{16}\.png$/);
  assert.ok(!response.data.fileName.includes('/'));
  assert.ok(!response.data.fileName.includes('\\'));
  assert.ok(!response.data.fileName.includes('..'));
  assert.ok(!response.data.originalName.includes('/'));
  assert.ok(!response.data.originalName.includes('..'));
  assert.ok(response.data.fileUrl.startsWith('https://uploads.example/uploads/'));
  assert.doesNotMatch(response.raw, /Downloads|aspirex-main|backend[\\/]uploads/i);
});

test('a file is only served after it is referenced by published public content', async () => {
  const upload = await uploadFile('course.png', `data:image/png;base64,${PNG.toString('base64')}`);
  assert.equal(upload.status, 200);
  const fileName = upload.data.fileName;

  const before = await requestBinary('/uploads/' + encodeURIComponent(fileName));
  assert.equal(before.status, 404);

  const course = await publishCourse(upload.data.fileUrl);
  assert.equal(course.status, 201);

  const published = await requestBinary('/uploads/' + encodeURIComponent(fileName));
  assert.equal(published.status, 200);
  assert.equal(published.headers['content-type'], 'image/png');
  assert.equal(published.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(published.body, PNG);

  // Unpublishing the only reference removes public access again.
  const unpublish = await requestJson('PUT', `/api/admin/courses/${course.data.item.id}`, { published: false }, adminCookie);
  assert.equal(unpublish.status, 200);
  const afterUnpublish = await requestBinary('/uploads/' + encodeURIComponent(fileName));
  assert.equal(afterUnpublish.status, 404);
});

test('unregistered and private-visibility files stay inaccessible', async () => {
  const stray = await requestBinary('/uploads/1796642212870_6646f1bd.pdf');
  assert.equal(stray.status, 404);

  const upload = await uploadFile('private.png', `data:image/png;base64,${PNG.toString('base64')}`);
  assert.equal(upload.status, 200);
  const course = await publishCourse(upload.data.fileUrl, { visibility: 'private' });
  assert.equal(course.status, 201);
  const privateFile = await requestBinary('/uploads/' + encodeURIComponent(upload.data.fileName));
  assert.equal(privateFile.status, 404);
});

test('encoded traversal and symlinks cannot escape the uploads directory', async () => {
  for (const attempt of [
    '/uploads/..%2fserver.js',
    '/uploads/%2e%2e%2fserver.js',
    '/uploads/..%5cserver.js',
    '/uploads/%2e%2e%5cbackend%5cserver.js',
    '/uploads/%00.png'
  ]) {
    const response = await requestBinary(attempt);
    assert.notEqual(response.status, 200, attempt);
    assert.ok(!response.body.toString('utf8').includes('createAppServer'), attempt);
  }

  const outside = path.join(tmpDir, 'outside-secret.png');
  fs.writeFileSync(outside, 'OUTSIDE_SECRET_MARKER');
  const linkPath = path.join(UPLOADS_DIR, `symlink-${Date.now()}.png`);
  let linked = false;
  try {
    fs.symlinkSync(outside, linkPath, 'file');
    createdSymlink = linkPath;
    linked = true;
  } catch (e) {
    // Windows without symlink privilege: traversal and allowlisting still cover
    // the escape; the realpath check is exercised on supported hosts.
  }

  if (linked) {
    const linkName = path.basename(linkPath);
    const course = await publishCourse(`${process.env.APP_BASE_URL}/uploads/${linkName}`);
    assert.equal(course.status, 201);
    const response = await requestBinary('/uploads/' + encodeURIComponent(linkName));
    assert.equal(response.status, 404);
    assert.ok(!response.body.toString('utf8').includes('OUTSIDE_SECRET_MARKER'));
  }
});

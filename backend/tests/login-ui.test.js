'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');

const FRONTEND_DIR = path.join(__dirname, '..', '..', 'frontend');
const MIC_COMPAT_PATH = path.join(FRONTEND_DIR, 'js', 'mic-compat.js');
const APP_JS_PATH = path.join(FRONTEND_DIR, 'js', 'app.js');
const AUTH_CSS_PATH = path.join(FRONTEND_DIR, 'css', 'auth-gate.css');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aspirex-login-ui-'));
process.env.ASPIREX_DB_PATH = path.join(tmpDir, 'test_db.json');
process.env.ASPIREX_DISABLE_SUPABASE = '1';
process.env.SESSION_SECRET = 'login-ui-test-session-secret-not-for-production';
// Hermetic: this suite asserts the unconfigured OAuth behaviour.
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.GOOGLE_CLIENT_SECRET;
delete process.env.GOOGLE_OAUTH_REDIRECT;

const { createAppServer } = require('../server');

let server;
let baseUrl;

function requestRaw(method, urlPath, body, cookie, extraHeaders = {}) {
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
        resolve({
          status: res.statusCode,
          headers: res.headers,
          data: parsed,
          cookie: nextCookie,
          raw: data
        });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function readAllFrontendAssets(dir = FRONTEND_DIR) {
  const allowed = new Set(['.js', '.html', '.css', '.json', '.map']);
  const files = [];
  (function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (allowed.has(path.extname(entry.name).toLowerCase())) {
        files.push(full);
      }
    }
  })(dir);
  return files.map(file => fs.readFileSync(file, 'utf8')).join('\n');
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

test('login UI source contains no floating Mic check widget or auto mic probing', () => {
  const source = fs.readFileSync(MIC_COMPAT_PATH, 'utf8');

  assert.doesNotMatch(source, /Mic check/i);
  assert.doesNotMatch(source, /ax-mic-fab/);
  assert.doesNotMatch(source, /ax-mic-panel/);
  assert.doesNotMatch(source, /aspirex-mic-styles/);
  assert.doesNotMatch(source, /ensureUi|showFab|openPanel\s*\(/);
  // No boot-time permission/device enumeration.
  assert.doesNotMatch(source, /DOMContentLoaded/);
  assert.doesNotMatch(source, /refreshPermission\(\)\.catch/);

  // The gateway and public API the AI Interview relies on remain present.
  assert.match(source, /Object\.defineProperty\(navigator\.mediaDevices, "getUserMedia"/);
  assert.match(source, /window\.AspirexMic = \{/);
  assert.match(source, /request: requestMic/);
  assert.match(source, /startTest: startTest/);
});

test('AI Interview microphone gateway still serves getUserMedia without rendering UI', async () => {
  const source = fs.readFileSync(MIC_COMPAT_PATH, 'utf8');
  const getUserMediaCalls = [];
  const audioTrack = {
    kind: 'audio',
    addEventListener() {},
    stop() {}
  };
  const fakeStream = {
    getAudioTracks: () => [audioTrack],
    getTracks: () => [audioTrack]
  };

  const sandbox = {
    console: { info() {}, warn() {}, error() {} },
    location: { protocol: 'https:', hostname: 'aspirex.test', hash: '' },
    navigator: {
      mediaDevices: {
        getUserMedia: async constraints => {
          getUserMediaCalls.push(constraints);
          return fakeStream;
        },
        enumerateDevices: async () => []
      }
    },
    document: {
      hidden: false,
      addEventListener() {},
      createElement() { throw new Error('Mic widget must not create DOM nodes'); },
      head: { appendChild() { throw new Error('Mic widget must not inject styles'); } },
      body: null
    },
    setTimeout,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    addEventListener() {}
  };
  sandbox.window = sandbox;
  sandbox.window.isSecureContext = true;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(source, sandbox, { filename: 'mic-compat.js' });

  assert.equal(typeof sandbox.AspirexMic, 'object');
  assert.equal(typeof sandbox.AspirexMic.request, 'function');
  const stream = await sandbox.AspirexMic.request({ keepStream: true });
  assert.equal(stream, fakeStream);
  assert.equal(getUserMediaCalls.length, 1);
  assert.equal(getUserMediaCalls[0].audio.channelCount, 1);
  assert.equal(sandbox.AspirexMic.getState().permission, 'granted');

  // The AI Interview keeps using navigator.mediaDevices.getUserMedia directly;
  // the wrapper above is what serializes those calls.
  const voiceEngine = fs.readFileSync(path.join(FRONTEND_DIR, 'js', 'interview-voice-engine.js'), 'utf8');
  assert.match(voiceEngine, /navigator\.mediaDevices\.getUserMedia/);
});

test('exactly one Google control renders beneath the email/password form', () => {
  const app = fs.readFileSync(APP_JS_PATH, 'utf8');

  assert.equal((app.match(/id="auth-google-btn"/g) || []).length, 1);
  assert.equal((app.match(/Continue with Google/g) || []).length, 1);
  assert.match(app, /OR CONTINUE WITH/);
  assert.match(app, /class="auth-divider"/);
  assert.match(app, /'<\/form>' \+\s*googleBlock \+/);
  assert.doesNotMatch(app, /auth-google-slot/);
  // No stale branch that hides the option when OAuth is missing.
  assert.doesNotMatch(app, /if \(configured\) \{\s*googleSlot/);
});

test('Google status and start endpoints stay safe when OAuth is unconfigured', async () => {
  const status = await requestRaw('GET', '/api/auth/google/status');
  assert.equal(status.status, 200);
  assert.equal(status.data.success, true);
  assert.equal(status.data.configured, false);
  assert.doesNotMatch(status.raw, /GOOGLE_CLIENT|secret/i);

  const start = await requestRaw('GET', '/api/auth/google/start');
  assert.equal(start.status, 302);
  const location = new URL(start.headers.location);
  assert.equal(location.searchParams.get('auth'), 'google');
  assert.equal(location.searchParams.get('error'), 'not_configured');
  assert.ok(!location.toString().includes('accounts.google.com'));
});

test('email/password registration, session, logout and login still work', async () => {
  const email = `login-ui-${Date.now()}@example.com`;
  const registration = await requestRaw('POST', '/api/auth/register', {
    name: 'Login UI Student',
    email,
    password: 'password123'
  });
  assert.equal(registration.status, 202);
  assert.equal(registration.data.success, true);
  assert.ok(!registration.cookie);

  const login = await requestRaw('POST', '/api/auth/login', { email, password: 'password123' });
  assert.equal(login.status, 200);
  assert.ok(login.cookie);
  assert.equal(login.data.user.email, email);
  const sessionCookie = login.cookie;

  const me = await requestRaw('GET', '/api/auth/me', undefined, sessionCookie);
  assert.equal(me.status, 200);
  assert.equal(me.data.user.email, email);

  const logout = await requestRaw('POST', '/api/auth/logout', {}, sessionCookie);
  assert.equal(logout.status, 200);

  const meAfterLogout = await requestRaw('GET', '/api/auth/me', undefined, sessionCookie);
  assert.equal(meAfterLogout.status, 200);
  assert.equal(meAfterLogout.data.authenticated, false);
  assert.equal(meAfterLogout.data.user, null);
});

test('frontend assets never contain Google OAuth secrets or provider keys', () => {
  const assets = readAllFrontendAssets();

  assert.doesNotMatch(assets, /GOCSPX-[A-Za-z0-9_-]{5,}/);
  assert.doesNotMatch(assets, /GOOGLE_CLIENT_SECRET\s*[:=]\s*["'][^"']+["']/);
  assert.doesNotMatch(assets, /client_secret\s*[:=]\s*["'][^"']+["']/);
  assert.doesNotMatch(assets, /AIza[0-9A-Za-z_-]{20,}/);
  assert.doesNotMatch(assets, /SESSION_SECRET\s*[:=]\s*["'][^"']+["']/);
});

test('Google button styling covers desktop, mobile, hover, focus and disabled states', () => {
  const css = fs.readFileSync(AUTH_CSS_PATH, 'utf8');
  const buttonRule = css.match(/\.auth-google-btn\s*\{[\s\S]*?\}/);
  assert.ok(buttonRule);
  assert.match(buttonRule[0], /width:\s*100%/);
  assert.match(buttonRule[0], /border-radius:\s*12px/);
  assert.match(css, /\.auth-google-btn:hover:not\(:disabled\)/);
  assert.match(css, /\.auth-google-btn:focus-visible/);
  assert.match(css, /\.auth-google-btn:active:not\(:disabled\)/);
  assert.match(css, /\.auth-google-btn:disabled/);
  assert.match(css, /\.auth-google-note/);
  assert.match(css, /@media \(max-width: 760px\)/);
});

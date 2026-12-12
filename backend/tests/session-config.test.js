'use strict';

// Regression coverage for production session signing:
//  - weak SESSION_SECRET refuses to start,
//  - a configured SESSION_SECRET is authoritative over the JSON store,
//  - an unconfigured secret is generated once at >= 32 bytes,
//  - the configured secret never appears in logs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const SERVER = path.join(__dirname, '..', 'server.js');

function baseEnv(extra) {
  const env = Object.assign({}, process.env, {
    NODE_TEST_CONTEXT: '1',
    ASPIREX_DISABLE_SUPABASE: '1',
    ASPIREX_DB_PATH: '',
  });
  delete env.SESSION_SECRET;
  delete env.ADMIN_USERNAME;
  delete env.ADMIN_PASSWORD;
  return Object.assign(env, extra);
}

function waitForServer(port, child) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let stderr = '';
    child.stderr.on('data', d => { stderr += d.toString(); });
    const tick = async () => {
      if (Date.now() - started > 15000) return reject(new Error('server did not start: ' + stderr.slice(0, 200)));
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (res.ok) return resolve();
      } catch {}
      setTimeout(tick, 150);
    };
    tick();
  });
}

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aspirex-session-'));
  return { dir, db: path.join(dir, 'cc_db.local.json') };
}

async function withServer(env, fn) {
  const port = 4300 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, [SERVER], {
    env: baseEnv(Object.assign({ PORT: String(port) }, env)),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', d => { out += d.toString(); });
  child.stderr.on('data', d => { out += d.toString(); });
  try {
    await waitForServer(port, child);
    await fn(port, () => out);
  } finally {
    child.kill();
    await new Promise(r => setTimeout(r, 100));
  }
}

test('weak SESSION_SECRET refuses to start', () => {
  const tmp = tempDb();
  try {
    const r = spawnSync(process.execPath, [SERVER], {
      env: baseEnv({ SESSION_SECRET: 'too-short', ASPIREX_DB_PATH: tmp.db }),
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.notEqual(r.status, 0, 'weak secret must abort startup');
    assert.match(String(r.stderr || '') + String(r.stdout || ''), /SESSION_SECRET must be at least 32 characters/);
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('configured SESSION_SECRET overrides an existing stored secret and is never logged', async () => {
  const tmp = tempDb();
  const configured = 'configured-session-secret-for-tests-0123456789abcdef';
  fs.mkdirSync(tmp.dir, { recursive: true });
  fs.writeFileSync(tmp.db, JSON.stringify({ secret: 'old-generated-secret-value-0123456789abcdef', users: {}, interviews: [] }), 'utf8');
  try {
    await withServer({ SESSION_SECRET: configured, ASPIREX_DB_PATH: tmp.db }, async (port, logs) => {
      const me = await fetch(`http://127.0.0.1:${port}/api/auth/me`);
      assert.equal(me.status, 200);
      const db = JSON.parse(fs.readFileSync(tmp.db, 'utf8'));
      assert.equal(db.secret, configured, 'configured secret must be authoritative');
      assert.equal(String(logs()).includes(configured), false, 'configured secret must not be logged');
    });
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('missing SESSION_SECRET generates a 32-byte hex secret exactly once', async () => {
  const tmp = tempDb();
  try {
    await withServer({ ASPIREX_DB_PATH: tmp.db }, async (port) => {
      const me = await fetch(`http://127.0.0.1:${port}/api/auth/me`);
      assert.equal(me.status, 200);
      const db = JSON.parse(fs.readFileSync(tmp.db, 'utf8'));
      assert.equal(typeof db.secret, 'string');
      assert.match(db.secret, /^[a-f0-9]{64}$/, 'generated secret must be 32 random bytes as hex');
    });
    const before = JSON.parse(fs.readFileSync(tmp.db, 'utf8')).secret;
    await withServer({ ASPIREX_DB_PATH: tmp.db }, async (port) => {
      await fetch(`http://127.0.0.1:${port}/api/auth/me`);
      const after = JSON.parse(fs.readFileSync(tmp.db, 'utf8')).secret;
      assert.equal(after, before, 'generated secret must persist across restarts');
    });
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('ASPIREX_DB_PATH creates nested directories and persists data across restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aspirex-dbpath-'));
  const db = path.join(dir, 'nested', 'deeper', 'cc_db.local.json');
  try {
    await withServer({ ASPIREX_DB_PATH: db }, async (port) => {
      const reg = await fetch(`http://127.0.0.1:${port}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Persistence User', email: 'persist.' + Date.now() + '@example.test', password: 'a-long-enough-password' }),
      });
      assert.equal(reg.status, 202);
      assert.ok(fs.existsSync(db), 'database file must be created in the nested path');
    });
    const first = JSON.parse(fs.readFileSync(db, 'utf8'));
    assert.equal(Object.keys(first.users || {}).length, 1);
    await withServer({ ASPIREX_DB_PATH: db }, async () => {
      const second = JSON.parse(fs.readFileSync(db, 'utf8'));
      assert.equal(Object.keys(second.users || {}).length, 1, 'student record must survive restart');
      assert.deepEqual(second.users, first.users);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

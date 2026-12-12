'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { redactSecrets, redactError, SENSITIVE_KEY } = require('../redaction');
const { createStore } = require('../supabase');

// Fake markers only. These are deliberately shaped like real provider
// credentials so the redaction patterns are exercised, but they grant access
// to nothing.
const FAKE_GOOGLE_KEY = 'AIzaSyFAKEfakeFAKEfakeFAKEfake12345';
const FAKE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlLXVzZXItaWQifQ.FAKESIGNATURE1234';
const FAKE_RESEND_KEY = 're_1234567890abcdef1234567890abcdef';
const FAKE_STRIPE_KEY = 'sk_live_ABCDEFGH12345678';
const FAKE_SUPABASE_SERVICE_KEY = 'sb_service_role_fake_marker_do_not_use_1234567890';
const FAKE_SUPABASE_ANON_KEY = 'sb_anon_fake_marker_do_not_use_0987654321';

test('redacts literal secret values anywhere in strings without mutating input', () => {
  const payload = {
    note: `provider said ${FAKE_SUPABASE_SERVICE_KEY} was invalid`,
    nested: { list: [`Bearer ${FAKE_SUPABASE_ANON_KEY}`] }
  };
  const before = JSON.parse(JSON.stringify(payload));
  const output = redactSecrets(payload, {
    secretValues: [FAKE_SUPABASE_SERVICE_KEY, FAKE_SUPABASE_ANON_KEY]
  });

  assert.equal(JSON.stringify(output).includes(FAKE_SUPABASE_SERVICE_KEY), false);
  assert.equal(JSON.stringify(output).includes(FAKE_SUPABASE_ANON_KEY), false);
  assert.match(output.note, /\[redacted\]/);
  // The original object must be untouched.
  assert.deepEqual(payload, before);
});

test('redacts common credential shapes in free-form text', () => {
  const text = [
    `url=https://generativelanguage.googleapis.com/v1beta/models?key=${FAKE_GOOGLE_KEY}`,
    `authorization: Bearer ${FAKE_JWT}`,
    `resend=${FAKE_RESEND_KEY}`,
    `stripe=${FAKE_STRIPE_KEY}`,
    `google=${FAKE_GOOGLE_KEY}`
  ].join('\n');

  const output = redactSecrets(text);
  assert.equal(output.includes(FAKE_GOOGLE_KEY), false);
  assert.equal(output.includes(FAKE_JWT), false);
  assert.equal(output.includes(FAKE_RESEND_KEY), false);
  assert.equal(output.includes(FAKE_STRIPE_KEY), false);
  assert.match(output, /\[redacted-google-key\]/);
  assert.match(output, /\[redacted-jwt\]/);
  assert.match(output, /\[redacted-resend-key\]/);
  assert.match(output, /\[redacted-key\]/);
  assert.match(output, /key=\[redacted\]/);
});

test('redacts sensitive keys in nested objects and header maps', () => {
  const response = {
    ok: false,
    headers: {
      Authorization: `Bearer ${FAKE_SUPABASE_SERVICE_KEY}`,
      Cookie: 'cc_session=abc',
      'Set-Cookie': 'cc_session=def',
      'X-Api-Key': FAKE_GOOGLE_KEY,
      'Content-Type': 'application/json'
    },
    request: {
      api_key: FAKE_GOOGLE_KEY,
      client_secret: 'fake-client-secret',
      password: 'hunter2hunter2',
      access_token: FAKE_JWT,
      display: 'visible-value'
    },
    email: 'student@example.com',
    status: 400
  };

  const output = redactSecrets(response);

  assert.equal(output.headers.Authorization, '[redacted]');
  assert.equal(output.headers.Cookie, '[redacted]');
  assert.equal(output.headers['Set-Cookie'], '[redacted]');
  assert.equal(output.headers['X-Api-Key'], '[redacted]');
  assert.equal(output.headers['Content-Type'], 'application/json');
  assert.equal(output.request.api_key, '[redacted]');
  assert.equal(output.request.client_secret, '[redacted]');
  assert.equal(output.request.password, '[redacted]');
  assert.equal(output.request.access_token, '[redacted]');
  assert.equal(output.request.display, 'visible-value');
  assert.equal(output.email, 'student@example.com');
  assert.equal(output.status, 400);
  assert.equal(output.ok, false);
});

test('sensitive-key detection is exact and case-insensitive, not a substring match', () => {
  for (const key of [
    'authorization',
    'Authorization',
    'proxy-authorization',
    'cookie',
    'set-cookie',
    'x-api-key',
    'x-goog-api-key',
    'api_key',
    'api-key',
    'apikey',
    'access_token',
    'refresh-token',
    'id_token',
    'client_secret',
    'client-secret',
    'secret',
    'password',
    'passwd',
    'token'
  ]) {
    assert.equal(SENSITIVE_KEY.test(key), true, `expected ${key} to be sensitive`);
  }
  for (const key of ['email', 'status', 'message', 'monkey', 'api', 'tokenCount', 'passwordHint']) {
    assert.equal(SENSITIVE_KEY.test(key), false, `expected ${key} to be safe`);
  }
});

test('circular structures and buffers are replaced instead of crashing or leaking', () => {
  const node = { name: 'root', token: FAKE_JWT };
  node.self = node;
  node.buffer = Buffer.from(FAKE_SUPABASE_SERVICE_KEY, 'utf8');

  const output = redactSecrets(node, { secretValues: [FAKE_SUPABASE_SERVICE_KEY] });
  assert.equal(output.name, 'root');
  assert.equal(output.token, '[redacted]');
  assert.equal(output.self, '[circular]');
  assert.equal(output.buffer, '[redacted-buffer]');
  assert.equal(JSON.stringify(output).includes(FAKE_SUPABASE_SERVICE_KEY), false);
});

test('long provider messages are truncated and still redacted', () => {
  const output = redactSecrets(`${FAKE_GOOGLE_KEY} ${'x'.repeat(5000)}`, { maxLength: 100 });
  assert.ok(output.length <= 101);
  assert.equal(output.includes(FAKE_GOOGLE_KEY), false);
});

test('redactError returns a safe fallback and never includes recognizable credentials', () => {
  const error = new Error(`request failed (Authorization: Bearer ${FAKE_JWT}; key=${FAKE_GOOGLE_KEY})`);
  const message = redactError(error);
  assert.equal(message.includes(FAKE_JWT), false);
  assert.equal(message.includes(FAKE_GOOGLE_KEY), false);
  assert.match(message, /\[redacted/);
  assert.equal(redactError(null, 'fallback message'), 'fallback message');
});

test('Supabase error and outage messages are redacted before reaching callers', async () => {
  const store = createStore({
    SUPABASE_URL: 'https://fake-project.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: FAKE_SUPABASE_SERVICE_KEY,
    SUPABASE_ANON_KEY: FAKE_SUPABASE_ANON_KEY
  });
  assert.equal(store.isConfigured(), true);

  const originalFetch = global.fetch;
  try {
    // Provider echoes the secret back in an error body.
    global.fetch = async () => ({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ message: `invalid api key ${FAKE_SUPABASE_SERVICE_KEY}` })
    });
    const invalid = await store.signIn('student@example.com', 'wrong-password');
    assert.equal(invalid.ok, false);
    assert.equal(invalid.reason, 'invalid');
    assert.equal(invalid.message.includes(FAKE_SUPABASE_SERVICE_KEY), false);
    assert.match(invalid.message, /\[redacted\]/);

    // Transport failure whose error message embeds the bearer token.
    global.fetch = async () => {
      throw new Error(`socket hang up while sending Bearer ${FAKE_SUPABASE_ANON_KEY}`);
    };
    const outage = await store.signIn('student@example.com', 'password123');
    assert.equal(outage.ok, false);
    assert.equal(outage.reason, 'unreachable');
    assert.equal(outage.message.includes(FAKE_SUPABASE_ANON_KEY), false);
    assert.match(outage.message, /Bearer \[redacted\]/);
  } finally {
    global.fetch = originalFetch;
  }
});

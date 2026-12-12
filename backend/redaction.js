'use strict';

// Central provider-secret redaction.
//
// Provider SDKs and HTTP APIs sometimes echo credentials back in error bodies
// (Google `?key=...` URLs, Supabase JWTs, Resend/Stripe-style keys, bearer
// tokens, authorization headers). Nothing that came from a provider should be
// forwarded to a browser or written to a log without passing through here.

const SENSITIVE_KEY = /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-goog-api-key|api[-_]?key|apikey|access[-_]?token|refresh[-_]?token|id[-_]?token|client[-_]?secret|secret|password|passwd|token)$/i;

const STRING_PATTERNS = [
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[redacted-google-key]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[redacted-jwt]'],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g, '[redacted-key]'],
  [/\bre_[A-Za-z0-9]{16,}\b/g, '[redacted-resend-key]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/([?&](?:key|api_key|apikey|access_token|refresh_token|token|secret|client_secret)=)[^&\s"']+/gi, '$1[redacted]'],
  [/\b(access_token|refresh_token|client_secret|api_key|apikey|x-api-key|authorization|password|secret)\b\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;}]+)/gi, '$1=[redacted]']
];

function normalizeSecrets(secretValues) {
  if (!secretValues) return [];
  const list = Array.isArray(secretValues) ? secretValues : [secretValues];
  return list
    .map(value => String(value == null ? '' : value).trim())
    .filter(value => value.length >= 6)
    .sort((a, b) => b.length - a.length);
}

function redactString(value, options) {
  let text = String(value == null ? '' : value);
  for (const secret of options.secretValues) {
    text = text.split(secret).join('[redacted]');
  }
  for (const [pattern, replacement] of STRING_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  if (text.length > options.maxLength) {
    text = text.slice(0, options.maxLength) + '…';
  }
  return text;
}

function redactValue(value, options, seen, depth) {
  if (value == null) return value;
  if (typeof value === 'string') return redactString(value, options);
  if (typeof value !== 'object') return value;
  if (depth > 8) return '[redacted-depth]';
  if (Buffer.isBuffer(value)) return '[redacted-buffer]';
  if (seen.has(value)) return '[circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map(item => redactValue(item, options, seen, depth + 1));
  }

  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) output[key] = '[redacted]';
    else output[key] = redactValue(item, options, seen, depth + 1);
  }
  return output;
}

/**
 * Recursively redact credentials from strings, nested objects, arrays and
 * header maps. Returns a new value; the input is never mutated.
 */
function redactSecrets(value, options) {
  const opts = options || {};
  return redactValue(value, {
    secretValues: normalizeSecrets(opts.secretValues),
    maxLength: Number.isFinite(opts.maxLength) && opts.maxLength > 0 ? Math.floor(opts.maxLength) : 1200
  }, new WeakSet(), 0);
}

/** Safe, redacted one-line message for an Error (or arbitrary value). */
function redactError(error, fallback) {
  const message = error && error.message ? error.message : (error == null ? '' : String(error));
  return redactSecrets(message || fallback || 'Request failed.', { maxLength: 600 });
}

module.exports = { redactSecrets, redactError, SENSITIVE_KEY };

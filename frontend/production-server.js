/*
 * ASPIREXA production frontend + same-origin API proxy.
 *
 * Dependency-free production server for Railway / any Node.js host.
 * Serves frontend/, preserves admin + SPA routes, proxies only /api and
 * /uploads to BACKEND_URL, and never reads backend environment files.
 */
'use strict';

const http = require('http');
const https = require('https');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const FRONTEND_DIR = __dirname;
const DEFAULT_BACKEND_URL = 'http://localhost:3000';
const DEFAULT_UPSTREAM_TIMEOUT_MS = 30000;
const FORCE_SHUTDOWN_MS = 10000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject'
};

const STATIC_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const HTML_CACHE_CONTROL = 'no-store';
const NO_STORE = 'no-store, no-cache, must-revalidate';

// Headers that apply to one hop and must not be forwarded verbatim.
const REQUEST_HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
]);
const RESPONSE_HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
]);
const PROXY_ONLY_PREFIXES = ['/api', '/uploads'];
// Server code and package metadata are not public static assets. Blocking them
// keeps implementation details out of reach even though they live beside the
// browser bundle.
const STATIC_DENYLIST = new Set([
  'production-server.js',
  'dev-server.js',
  'server.js',
  'package.json',
  'package-lock.json'
]);

function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const body = JSON.stringify(payload);
  applySecurityHeaders(res);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': NO_STORE,
    ...extraHeaders
  });
  res.end(body);
}

function sendText(res, statusCode, text, contentType = 'text/plain; charset=utf-8') {
  if (res.headersSent) {
    res.end();
    return;
  }
  const body = Buffer.from(String(text));
  applySecurityHeaders(res);
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    'Cache-Control': NO_STORE
  });
  res.end(body);
}

function sendNotFound(res) { sendText(res, 404, 'Not found'); }
function sendForbidden(res) { sendText(res, 403, 'Forbidden'); }
function sendBadRequest(res) { sendText(res, 400, 'Bad request'); }

function connectionTokens(value) {
  if (!value) return [];
  const values = Array.isArray(value) ? value : [value];
  return values
    .flatMap(v => String(v).split(','))
    .map(v => v.trim().toLowerCase())
    .filter(Boolean);
}

function firstForwardedValue(value) {
  if (!value) return '';
  const first = Array.isArray(value) ? value[0] : value;
  return String(first).split(',')[0].trim();
}

// Every browser-supplied forwarding header is discarded at this boundary. Only
// a client address derived from the actual socket (or, when explicitly
// configured, a verified number of trusted upstream proxies) is forwarded.
const FORWARDED_HEADERS = [
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-port',
  'x-forwarded-prefix',
  'x-real-ip',
  'x-client-ip',
  'x-original-forwarded-for',
  'true-client-ip',
  'cf-connecting-ip'
];

function normalizeForwardedIp(value) {
  let ip = firstForwardedValue(value).replace(/^\[|\]$/g, '');
  if (ip.toLowerCase().startsWith('::ffff:')) ip = ip.slice(7);
  if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(ip)) ip = ip.split(':')[0];
  return net.isIP(ip) ? ip : '';
}

function socketClientIp(req) {
  let ip = String(req.socket && req.socket.remoteAddress || '');
  if (ip.toLowerCase().startsWith('::ffff:')) ip = ip.slice(7);
  return net.isIP(ip) ? ip : '';
}

function normalizeTrustedProxyHops(value) {
  const hops = Number(value);
  if (!Number.isFinite(hops) || hops < 1) return 0;
  return Math.min(10, Math.floor(hops));
}

// trustedProxyHops counts proxies between the real client and this server.
// With the default of 0 the socket peer is the client and every forwarded
// header is ignored, so a browser cannot choose its own rate-limit identity.
function forwardedClientIp(req, trustedProxyHops) {
  const remote = socketClientIp(req);
  if (trustedProxyHops < 1) return remote;
  const chain = String(req.headers['x-forwarded-for'] || '')
    .split(',')
    .map(part => normalizeForwardedIp(part))
    .filter(Boolean);
  if (chain.length >= trustedProxyHops) return chain[chain.length - trustedProxyHops];
  if (chain.length) return chain[0];
  return normalizeForwardedIp(req.headers['x-real-ip']) || remote;
}

function normalizePublicOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  return {
    protocol: parsed.protocol.replace(':', ''),
    host: parsed.host,
    port: parsed.port || (parsed.protocol === 'https:' ? '443' : '80')
  };
}

function normalizeBackendUrl(value) {
  const raw = String(value || DEFAULT_BACKEND_URL).trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('BACKEND_URL must be a valid http(s) origin.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('BACKEND_URL must use http or https.');
  }
  if (url.username || url.password) {
    throw new Error('BACKEND_URL must not contain embedded credentials.');
  }
  url.hash = '';
  url.search = '';
  // The app proxies same-origin /api + /uploads paths, not a backend path
  // prefix. Backend services are expected to expose those routes at origin root.
  url.pathname = '';
  return url.toString().replace(/\/+$/, '');
}

function normalizeTimeout(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_UPSTREAM_TIMEOUT_MS;
  return Math.min(120000, Math.max(1, Math.floor(n)));
}

function matchProxyPath(pathname) {
  return PROXY_ONLY_PREFIXES.some(prefix =>
    pathname === prefix || pathname.startsWith(prefix + '/')
  );
}

function rejectAbsoluteRequestTarget(rawUrl) {
  const value = String(rawUrl || '');
  const queryStart = value.indexOf('?');
  const pathPart = queryStart >= 0 ? value.slice(0, queryStart) : value;
  const lowerPath = pathPart.trimStart().toLowerCase();
  return value.includes('\0') ||
    pathPart.includes('\\') ||
    lowerPath.startsWith('http://') ||
    lowerPath.startsWith('https://') ||
    pathPart.startsWith('//');
}

function hasDotSegment(segments) {
  return segments.some(segment =>
    segment === '.' ||
    segment === '..' ||
    segment.startsWith('.')
  );
}

function resolveStaticPath(urlPathname, frontendDir) {
  let decoded;
  try { decoded = decodeURIComponent(urlPathname); }
  catch { return { error: 'bad' }; }

  if (!decoded || decoded.includes('\0') || decoded.includes('\\')) return { error: 'bad' };
  if (decoded.startsWith('//')) return { error: 'bad' };

  const segments = decoded.split('/');
  if (hasDotSegment(segments.filter(Boolean))) return { error: 'forbidden' };
  // Reject explicit current/parent segments even when empty segments are present.
  if (segments.includes('.') || segments.includes('..')) return { error: 'forbidden' };

  const root = path.resolve(frontendDir);
  const relative = decoded.replace(/^\/+/, '');
  const filePath = path.resolve(root, relative);
  const rel = path.relative(root, filePath);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    return { error: 'forbidden' };
  }
  return { filePath, decodedPathname: decoded };
}

function relativeHasDotSegment(root, filePath) {
  const rel = path.relative(root, filePath);
  if (!rel) return false;
  return rel.split(path.sep).some(segment =>
    segment === '.' || segment === '..' || segment.startsWith('.')
  );
}

async function serveFile(req, res, filePath, frontendDir) {
  try {
    const rootReal = await fs.promises.realpath(frontendDir);
    const fileReal = await fs.promises.realpath(filePath);
    const rel = path.relative(rootReal, fileReal);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return false;
    if (relativeHasDotSegment(rootReal, fileReal)) return false;
    // Also reject hidden files reached through symlinks.
    if (fileReal.split(path.sep).some(part => part.startsWith('.') && part !== '.' && part !== '..')) return false;

    const stat = await fs.promises.stat(fileReal);
    if (!stat.isFile()) return false;

    const ext = path.extname(fileReal).toLowerCase();
    const isHtml = ext === '.html';
    const headers = {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': isHtml ? HTML_CACHE_CONTROL : STATIC_CACHE_CONTROL
    };
    applySecurityHeaders(res);
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return true; }

    const stream = fs.createReadStream(fileReal);
    stream.on('error', () => {
      if (res.headersSent) res.end();
      else sendNotFound(res);
    });
    stream.pipe(res);
    return true;
  } catch {
    return false;
  }
}

function sanitizeRequestHeaders(req, targetUrl, options) {
  const opts = options || {};
  const headers = { ...req.headers };
  const drop = new Set(REQUEST_HOP_BY_HOP);
  for (const token of connectionTokens(headers.connection)) drop.add(token);
  for (const key of Object.keys(headers)) {
    if (drop.has(key.toLowerCase())) delete headers[key];
  }

  // Never relay browser-provided forwarding information. The backend derives
  // rate-limit identities (and, in legacy code, URLs) from these headers.
  for (const name of FORWARDED_HEADERS) delete headers[name];

  headers.host = targetUrl.host;

  const clientIp = forwardedClientIp(req, opts.trustedProxyHops || 0);
  if (clientIp) {
    headers['x-forwarded-for'] = clientIp;
    headers['x-real-ip'] = clientIp;
  }

  const publicOrigin = opts.publicOrigin || null;
  if (publicOrigin) {
    headers['x-forwarded-proto'] = publicOrigin.protocol;
    headers['x-forwarded-host'] = publicOrigin.host;
    headers['x-forwarded-port'] = publicOrigin.port;
  } else {
    headers['x-forwarded-proto'] = req.socket && req.socket.encrypted ? 'https' : 'http';
    delete headers['x-forwarded-host'];
    delete headers['x-forwarded-port'];
  }

  // If the client did not send Content-Length, Node will use chunked streaming.
  // If Transfer-Encoding was removed, never send both length + transfer-encoding.
  if (headers['transfer-encoding']) delete headers['transfer-encoding'];
  // We removed transfer-encoding above; check the original request instead.
  if (req.headers['transfer-encoding']) delete headers['content-length'];
  return headers;
}

function sanitizeResponseHeaders(upRes) {
  const headers = { ...upRes.headers };
  const drop = new Set(RESPONSE_HOP_BY_HOP);
  const rawConnection = upRes.headers.connection;
  for (const token of connectionTokens(rawConnection)) drop.add(token);
  for (const key of Object.keys(headers)) {
    if (drop.has(key.toLowerCase())) delete headers[key];
  }
  if (headers['transfer-encoding'] || headers['content-length'] == null) {
    // Node will frame the streamed response. Content-Length is safe only when
    // supplied by upstream and no transfer-encoding is present.
  }
  if (upRes.headers['transfer-encoding']) delete headers['content-length'];
  return headers;
}

function proxyRequest(req, res, incomingUrl, backendUrl, upstreamTimeoutMs, proxyOptions) {
  // `incomingUrl` is parsed against a harmless local base. Reject absolute
  // request targets explicitly so nothing can override the backend origin.
  if (rejectAbsoluteRequestTarget(req.url || '/')) return sendBadRequest(res);

  const rawReqUrl = req.url || '/';
  let targetUrl;
  try {
    targetUrl = new URL(backendUrl + incomingUrl.pathname + incomingUrl.search);
  } catch {
    return sendBadRequest(res);
  }

  // Hard boundary: only the intended API/upload namespaces on the configured
  // backend can ever receive traffic. No arbitrary host or scheme is accepted.
  if (targetUrl.origin !== new URL(backendUrl).origin) return sendForbidden(res);
  if (!matchProxyPath(incomingUrl.pathname)) return sendNotFound(res);
  if (rawReqUrl.includes('\0')) return sendBadRequest(res);

  const headers = sanitizeRequestHeaders(req, targetUrl, proxyOptions || {});
  const transport = targetUrl.protocol === 'https:' ? https : http;
  let upstream;

  try {
    upstream = transport.request({
      protocol: targetUrl.protocol,
      hostname: targetUrl.hostname,
      port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
      method: req.method,
      path: targetUrl.pathname + targetUrl.search,
      headers
    }, upRes => {
      const statusCode = upRes.statusCode || 502;
      const responseHeaders = sanitizeResponseHeaders(upRes);
      if (!res.headersSent) {
        applySecurityHeaders(res);
        res.writeHead(statusCode, responseHeaders);
      }
      upRes.pipe(res);
      upRes.on('error', () => { if (res.headersSent) res.end(); });
    });
  } catch {
    return sendJson(res, 502, { success: false, error: 'Bad Gateway', code: 'BACKEND_UNAVAILABLE' });
  }

  upstream.on('error', err => {
    const timedOut = err && (err.code === 'UPSTREAM_TIMEOUT' || err.message === 'UPSTREAM_TIMEOUT');
    const statusCode = timedOut ? 504 : 502;
    const code = timedOut ? 'BACKEND_TIMEOUT' : 'BACKEND_UNAVAILABLE';
    const error = timedOut ? 'Gateway Timeout' : 'Bad Gateway';
    // Log only a stable error code, never URLs, headers, bodies, or secrets.
    console.error('Production proxy upstream error:', timedOut ? 'UPSTREAM_TIMEOUT' : ((err && err.code) || 'UNKNOWN'));
    if (res.headersSent) { res.end(); return; }
    sendJson(res, statusCode, {
      success: false,
      error,
      code,
      hint: timedOut ? 'The backend did not respond in time.' : 'Check BACKEND_URL and confirm the backend is listening.'
    });
  });

  upstream.setTimeout(upstreamTimeoutMs, () => {
    const err = new Error('UPSTREAM_TIMEOUT');
    err.code = 'UPSTREAM_TIMEOUT';
    upstream.destroy(err);
  });

  req.on('error', () => upstream.destroy());
  req.on('aborted', () => upstream.destroy());
  req.pipe(upstream);
}

function createProductionServer(options = {}) {
  const frontendDir = path.resolve(options.frontendDir || FRONTEND_DIR);
  const backendUrl = normalizeBackendUrl(options.backendUrl || process.env.BACKEND_URL || DEFAULT_BACKEND_URL);
  const upstreamTimeoutMs = normalizeTimeout(options.upstreamTimeoutMs || process.env.UPSTREAM_TIMEOUT_MS || DEFAULT_UPSTREAM_TIMEOUT_MS);
  const trustedProxyHops = normalizeTrustedProxyHops(
    options.trustedProxyHops !== undefined ? options.trustedProxyHops : process.env.TRUSTED_PROXY_HOPS
  );
  const publicOrigin = normalizePublicOrigin(
    options.publicOrigin || process.env.PUBLIC_ORIGIN || process.env.APP_BASE_URL || ''
  );

  const server = http.createServer((req, res) => {
    handleRequest(req, res, { frontendDir, backendUrl, upstreamTimeoutMs, trustedProxyHops, publicOrigin }).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { success: false, error: 'Internal server error' });
      else res.end();
    });
  });
  server.on('error', err => { console.error('Production frontend server error:', err.code || err.message); });
  return server;
}

async function handleRequest(req, res, config) {
  const rawUrl = String(req.url || '/');
  if (rejectAbsoluteRequestTarget(rawUrl)) return sendBadRequest(res);

  let incomingUrl;
  try { incomingUrl = new URL(rawUrl, 'http://localhost'); }
  catch { return sendBadRequest(res); }

  if (incomingUrl.pathname === '/healthz') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { success: false, error: 'Method not allowed' });
    applySecurityHeaders(res);
    const body = JSON.stringify({ status: 'ok' });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': NO_STORE, 'Content-Length': Buffer.byteLength(body) });
    if (req.method === 'HEAD') res.end(); else res.end(body);
    return;
  }

  // API + uploads are streaming reverse-proxied before static parsing.
  if (matchProxyPath(incomingUrl.pathname)) {
    return proxyRequest(req, res, incomingUrl, config.backendUrl, config.upstreamTimeoutMs, {
      trustedProxyHops: config.trustedProxyHops,
      publicOrigin: config.publicOrigin
    });
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { success: false, error: 'Method not allowed' });

  let pathname = incomingUrl.pathname;
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/admin' || pathname === '/admin/') pathname = '/admin.html';
  if (pathname === '/admin.html') pathname = '/admin.html';

  const resolved = resolveStaticPath(pathname, config.frontendDir);
  if (resolved.error === 'bad') return sendBadRequest(res);
  if (resolved.error === 'forbidden') return sendForbidden(res);
  if (resolved.error) return sendNotFound(res);

  const requestedBase = path.basename(resolved.decodedPathname || pathname).toLowerCase();
  if (STATIC_DENYLIST.has(requestedBase)) return sendNotFound(res);

  if (await serveFile(req, res, resolved.filePath, config.frontendDir)) return;

  // Unknown non-asset routes use the student SPA. Unknown assets remain 404.
  const extension = path.extname(resolved.decodedPathname || pathname);
  if (!extension) {
    const indexPath = path.join(config.frontendDir, 'index.html');
    if (await serveFile(req, res, indexPath, config.frontendDir)) return;
  }
  return sendNotFound(res);
}

function createGracefulShutdown(server, options = {}) {
  const timeoutMs = normalizeTimeout(options.timeoutMs || FORCE_SHUTDOWN_MS);
  let called = false;
  return function shutdown() {
    if (called) return Promise.resolve();
    called = true;
    return new Promise(resolve => {
      let forceTimer = null;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (forceTimer) clearTimeout(forceTimer);
        resolve();
      };
      try {
        server.close(finish);
        if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
        forceTimer = setTimeout(() => {
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          finish();
        }, timeoutMs);
        forceTimer.unref();
      } catch { finish(); }
    });
  };
}

if (require.main === module) {
  const requestedPort = process.env.PORT ? Number(process.env.PORT) : 3000;
  const port = Number.isFinite(requestedPort) && requestedPort >= 0 ? requestedPort : 3000;
  let server;
  try { server = createProductionServer(); }
  catch (err) { console.error('Production frontend configuration error:', err.message); process.exit(1); }

  server.listen(port, '0.0.0.0', () => {
    console.log(`ASPIREXA production frontend listening on 0.0.0.0:${port}`);
  });

  const shutdown = createGracefulShutdown(server);
  let shuttingDown = false;
  function onShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received; shutting down production frontend.`);
    shutdown().then(() => process.exit(0));
  }
  process.on('SIGTERM', () => onShutdown('SIGTERM'));
  process.on('SIGINT', () => onShutdown('SIGINT'));
}

module.exports = {
  createProductionServer,
  createGracefulShutdown,
  sanitizeRequestHeaders,
  sanitizeResponseHeaders,
  forwardedClientIp,
  normalizeTrustedProxyHops,
  normalizePublicOrigin,
  FRONTEND_DIR,
  DEFAULT_BACKEND_URL,
  MIME_TYPES
};

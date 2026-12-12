# ASPIREXA production deployment handoff

This file documents the deployment contract that the current code actually
implements. It intentionally contains **no secret values**.

## Architecture

- `backend/server.js` is the API and authentication server. It serves every
  `/api/*` route; it is not the production frontend web server.
- `frontend/production-server.js` is the **production** static server + secure
  reverse proxy. It serves `frontend/`, routes `/admin`, `/admin/`, `/admin.html`,
  preserves SPA routes, exposes `/healthz`, proxies `/api` + `/uploads`, forwards
  methods, query strings, streaming bodies, cookies, `Authorization`, and
  `Set-Cookie`, enforces upstream timeouts, blocks dotfiles/path
  traversal/unsafe proxy targets, and handles graceful `SIGTERM`. Browser
  supplied `Forwarded`, `X-Forwarded-*`, `X-Real-IP` and similar headers are
  discarded at this boundary and rebuilt from the socket peer or a verified
  proxy chain (`TRUSTED_PROXY_HOPS`).
- `frontend/dev-server.js` is a **development-only** static server + proxy. It
  serves `frontend/` and proxies `/api` and `/uploads` to the backend.
- The active interview UI is `frontend/interview-app/interview-app.js` mounted
  in `#aspirex-interview-root`. It uses same-origin relative `/api` URLs.
- The admin portal is `frontend/admin.html`; both `/admin` and `/admin.html`
  should serve it. Admin APIs remain backend-only under `/api/admin/*`.
- The browser and API must be served from the **same origin** in production.
  Route `/api` and `/uploads` to the backend at the reverse proxy; do not run
  `frontend/dev-server.js` in production.

## Required production environment variables

Set these on the backend host. Names only; put values in the host secret store
or a backend-only `.env` that is never committed.

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | optional (default `3000`) | Backend listen port |
| `APP_BASE_URL` | recommended | Public `https://…` origin, no path/trailing slash. Enables Secure cookies, CORS and password-reset links |
| `SESSION_SECRET` | required in production | Signs session cookies. Must be at least 32 characters; a configured value overrides any secret previously generated into the JSON store. Changing it signs every student/admin out |
| `ASPIREX_DB_PATH` | recommended | Writable path for the JSON database (default `.data/cc_db.local.json`). In production put it inside the persistent volume, e.g. `/app/backend/uploads/_db/cc_db.local.json` |
| `ADMIN_USERNAME` | required | Admin portal username |
| `ADMIN_PASSWORD` | required | Admin portal password |
| `GEMINI_API_KEY` | optional | AI evaluation, STT and TTS voice. Local rubric engine is used without it |
| `GEMINI_MODEL` | optional | Gemini model override |
| `GOOGLE_CLIENT_ID` | optional | Google sign-in |
| `GOOGLE_CLIENT_SECRET` | optional | Google sign-in |
| `GOOGLE_OAUTH_REDIRECT` | optional | Exact callback URL when it is not derived from the request |
| `SUPABASE_URL` | optional | Supabase project URL |
| `SUPABASE_ANON_KEY` / `SUPABASE_PUBLISHABLE_KEY` | optional | Supabase publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_SECRET_KEY` | optional | Supabase server key (backend only, never frontend) |
| `RESEND_API_KEY` | optional | Password-reset email |
| `RESEND_FROM_EMAIL` | optional | Verified sender address |
| `MAX_UPLOAD_BYTES` | optional (default `20971520`) | Maximum admin upload size in bytes; minimum enforced `1024` |
| `TRUSTED_PROXY_HOPS` | optional (default `0`) | Trusted reverse proxies in front of this process. `0` ignores all forwarded headers and uses the socket peer; raise only after verifying the real ingress chain |
| `PUBLIC_ORIGIN` | optional | Frontend proxy only: public `http(s)` origin forwarded to the backend as `X-Forwarded-*`. Falls back to `APP_BASE_URL` |
| `RATE_LIMIT_WINDOW_MS` | optional (default `900000`) | Login/registration/password-reset window; admin window is `RATE_LIMIT_ADMIN_WINDOW_MS` (default `60000`) |
| `RATE_LIMIT_LOGIN_IP` / `RATE_LIMIT_LOGIN_ACCOUNT` | optional (default `20` / `8`) | Failed sign-in attempts per window per IP / per account |
| `RATE_LIMIT_REGISTER_IP` / `RATE_LIMIT_REGISTER_ACCOUNT` | optional (default `10` / `5`) | Registration attempts per window per IP / per address |
| `RATE_LIMIT_ADMIN_IP` | optional (default `10`) | Admin sign-in attempts per admin window per IP |
| `RATE_LIMIT_FORGOT_IP` / `RATE_LIMIT_FORGOT_ACCOUNT` | optional (default `5` / `3`) | Forgot-password requests per window per IP / per address |
| `RATE_LIMIT_RESET_IP` / `RATE_LIMIT_RESET_TOKEN` | optional (default `10` / `5`) | Reset-password attempts per window per IP / per token |
| `LIVEAVATAR_API_KEY`, `LIVEAVATAR_SANDBOX`, `LIVEAVATAR_AVATAR_FEMALE`, `LIVEAVATAR_AVATAR_MALE`, `LIVEAVATAR_VOICE_FEMALE`, `LIVEAVATAR_VOICE_MALE` | optional | HeyGen LiveAvatar interviewer |

Do **not** set `ASPIREX_DISABLE_SUPABASE=1` in production. That flag exists only
for hermetic automated tests.

## Startup commands

Backend API:

```bash
cd /srv/aspirexa
npm ci --omit=dev        # no runtime dependencies today; keeps installs reproducible
NODE_ENV=production PORT=3000 node backend/server.js
```

Production frontend + reverse proxy (same origin; Node.js built-ins; no Nginx
required):

```bash
NODE_ENV=production node frontend/production-server.js
```

Set `PORT`, `BACKEND_URL`, and optional `UPSTREAM_TIMEOUT_MS`,
`TRUSTED_PROXY_HOPS` and `PUBLIC_ORIGIN` in the process environment. `PORT`
defaults to `3000`; `BACKEND_URL` defaults to `http://localhost:3000`. Bind
address is `0.0.0.0`. `BACKEND_URL` must be an `http(s)` origin without embedded
credentials. `TRUSTED_PROXY_HOPS` stays `0` unless this frontend is itself
behind a verified proxy. `PUBLIC_ORIGIN` should be the public `https://` origin.
`/healthz` returns `{"status":"ok"}`. Do **not** run `frontend/dev-server.js` in
production.

An Nginx alternative remains documented below.

Health check:

```bash
curl -fsS http://127.0.0.1:3000/api/health
# {"success":true,"status":"ok","uptimeSeconds":...,"timestamp":"..."}
```

Local development (two processes, frontend on `:4000`, API on `:3000`):

```bash
# terminal 1
npm start                      # backend on :3000

# terminal 2
cd frontend && PORT=4000 BACKEND_URL=http://localhost:3000 node dev-server.js
```

`frontend/dev-server.js` injects `window.ASPIREX_API_BASE` for the current
origin and proxies `/api` and `/uploads`; it is not a production requirement.

## Railway production (two Node services, no Nginx)

Create two Railway services from this repository. Do not run
`frontend/dev-server.js`. No secrets below are shown; set secret **names** with
values in Railway's encrypted variables, not in `.env` committed to Git.

### `Frontend` service

```text
Root Directory:       /
Build Command:        npm ci
Start Command:        node frontend/production-server.js
Healthcheck Path:     /healthz
```

Variables:

```text
PORT                  Railway injects this; do not hard-code a conflicting port
BACKEND_URL           http://${{Backend.RAILWAY_PRIVATE_DOMAIN}}:${{Backend.PORT}}
UPSTREAM_TIMEOUT_MS   30000   # optional; 1..120000 milliseconds
PUBLIC_ORIGIN         https://${{Frontend.RAILWAY_PUBLIC_DOMAIN}}
TRUSTED_PROXY_HOPS    0       # keep 0 until Railway ingress is verified
```

`BACKEND_URL` may instead point to the backend public HTTPS origin, e.g.
`https://${{Backend.RAILWAY_PUBLIC_DOMAIN}}`, when private networking is not
used. It must not contain embedded credentials. Replace `Backend` with the actual
Railway service name if it is not `Backend`. Private-network target port must
match backend `PORT`. `BACKEND_URL` is server-only; browser API calls remain
same-origin `/api`, `/uploads`; do not set `window.ASPIREX_API_BASE` for this
Railway layout.

### `Backend` service

```text
Root Directory:       /
Build Command:        npm ci
Start Command:        node backend/server.js
Healthcheck Path:     /api/health
```

Variables:

```text
NODE_ENV=production
PORT                  Railway injects; don't hard-code; target port must match Frontend BACKEND_URL
APP_BASE_URL=https://${{Frontend.RAILWAY_PUBLIC_DOMAIN}}
ASPIREX_DB_PATH=/app/backend/uploads/_db/cc_db.local.json
SESSION_SECRET=<secret>   # >=32 chars, stable; generate with node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
ADMIN_USERNAME=<non-default-name>
ADMIN_PASSWORD=<secret>   # generate with node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
TRUSTED_PROXY_HOPS=0  # raise only after the Frontend -> Backend chain is verified
MAX_UPLOAD_BYTES=20971520
# Optional rate-limit overrides (defaults shown):
RATE_LIMIT_WINDOW_MS=900000
RATE_LIMIT_LOGIN_IP=20
RATE_LIMIT_LOGIN_ACCOUNT=8
RATE_LIMIT_REGISTER_IP=10
RATE_LIMIT_REGISTER_ACCOUNT=5
RATE_LIMIT_ADMIN_IP=10
RATE_LIMIT_ADMIN_WINDOW_MS=60000
RATE_LIMIT_FORGOT_IP=5
RATE_LIMIT_FORGOT_ACCOUNT=3
RATE_LIMIT_RESET_IP=10
RATE_LIMIT_RESET_TOKEN=5
```

Optional external integrations, values supplied only in Railway secrets:

```text
GEMINI_API_KEY
GEMINI_MODEL
SARVAM_API_KEY
LIVEAVATAR_API_KEY
LIVEAVATAR_SANDBOX
LIVEAVATAR_AVATAR_FEMALE
LIVEAVATAR_AVATAR_MALE
LIVEAVATAR_VOICE_FEMALE
LIVEAVATAR_VOICE_MALE
GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET
GOOGLE_OAUTH_REDIRECT
SUPABASE_URL
SUPABASE_ANON_KEY / SUPABASE_PUBLISHABLE_KEY
SUPABASE_SERVICE_ROLE_KEY / SUPABASE_SECRET_KEY
RESEND_API_KEY
RESEND_FROM_EMAIL
```

For Google sign-in, authorized JavaScript origin and production callback both use
the frontend origin. The login page always shows one "Continue with Google"
button: it stays disabled with "Google sign-in is temporarily unavailable." until
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are present, then uses the real
`/api/auth/google/start` flow. Unless `GOOGLE_OAUTH_REDIRECT` explicitly
overrides it, callback = `https://${{Frontend.RAILWAY_PUBLIC_DOMAIN}}/api/auth/google/callback`
(the existing backend route). If set, `GOOGLE_OAUTH_REDIRECT` must exactly match
Google Cloud Console. Google credentials belong only on the Backend service and
must never appear in `frontend/`.

### Google Cloud Console production setup (owner actions)

Use a custom domain you own for a public launch; do not rely on the
Railway-generated `*.up.railway.app` hostname for consent-screen branding.

1. Authorized JavaScript origin: `https://YOUR_OWN_DOMAIN`
2. Authorized redirect URI: `https://YOUR_OWN_DOMAIN/api/auth/google/callback`
3. Application homepage: `https://YOUR_OWN_DOMAIN/`
4. Privacy policy URL: a real, hosted policy for your organisation
5. Terms of service URL: a real, hosted terms page
6. Branding: app name, support email, logo
7. Scopes: only `openid`, `email`, `profile` — do not add sensitive scopes
8. Audience: External; keep the app in **Testing** with explicit test users until
   the privacy/terms pages are live
9. Publish to **Production** only after the policy pages are reachable and the
   domain is verified
10. Confirm the OAuth client belongs to the same Google Cloud project as
    `GOOGLE_CLIENT_ID`, and keep the rotated client secret in the Backend
    environment only

The repository does not ship privacy/terms pages, so those must be authored and
hosted before requesting external production access. The callback path is fixed;
only the origin changes between environments.

`APP_BASE_URL` must be `https://` + frontend public domain, no path or trailing
slash. HTTPS enables `Secure`. `CORS` accepts `APP_BASE_URL`. The production
frontend no longer blindly preserves browser forwarding headers: it deletes
them and emits `X-Forwarded-Proto`, `X-Forwarded-Host`, `X-Forwarded-Port` and
`X-Forwarded-For` from `PUBLIC_ORIGIN`/`APP_BASE_URL` plus the real socket peer.
The backend only reads those headers when its own `TRUSTED_PROXY_HOPS` is at
least `1`; otherwise it uses the direct peer address.

### Railway volumes

Attach persistent volumes; ephemeral container filesystems are not production
persistence. Back up before deploying and test restore.

```text
Backend volume mount: /app/backend/uploads → fixed upload root + DB at /app/backend/uploads/_db/cc_db.local.json
```

Upload storage is fixed to `<repo>/backend/uploads` in code. `ASPIREX_UPLOAD_DIR`
is not read by the backend and must not be used; mount the Railway volume at the
fixed path instead (for a `/app` repo root that is `/app/backend/uploads`). Put
`ASPIREX_DB_PATH` inside the same volume if you want one persistent disk, as in
the deployed configuration.

Do not mount volumes at `/app`, `/app/frontend`, `.env`, `.data` inside repo
with test data, or Git files. Confirm actual repo root before choosing upload
mount. Without a persistent upload volume, `/uploads/*` returns `404` after
restart/deploy. Without a persistent DB volume, local JSON is lost. Supabase does
not replace backend `/uploads` persistence in current code. Railway HTTPS is
terminated by Railway; `X-Forwarded-Proto: https` is preserved. No `localhost`
API URLs, test DB, `ASPIREX_DISABLE_SUPABASE`, or test credentials in production.

### Verified Railway deployment (read-only inspection, 2026-12-12)

- Project `aspirexa`, environment `production`, services `Backend` and
  `Frontend`, one replica each in region `iad`, restart policy `ON_FAILURE`.
- Backend: start `node backend/server.js`, health check `/api/health`, volume
  `backend-volume` (500 MB) mounted at `/app/backend/uploads`. The database path
  `ASPIREX_DB_PATH=/app/backend/uploads/_db/cc_db.local.json` is inside that
  volume. The Backend has no public domain.
- Frontend: start `node frontend/production-server.js`, health check `/healthz`,
  public domain `frontend-production-54dee9f9.up.railway.app`, pointed at the
  Backend through its private `http://…railway.internal` URL.
- Deployment source is a CLI upload (`agent: external`, repository `null`), not
  a GitHub deployment trigger. Pushing to GitHub will **not** deploy anything;
  deploy deliberately per service with `railway up` after explicit approval.
  `.railwayignore` excludes `.env`, `.data`, local uploads, dependencies and the
  nested/separate applications so a CLI upload cannot publish local secrets.
- The project is on a `trial` plan. Resolve plan/ownership with the account
  owner before a public launch.
- Backend variables configured at inspection: `APP_BASE_URL` (frontend public
  origin), `ASPIREX_DB_PATH`, `NODE_ENV=production`, `SESSION_SECRET`. Missing:
  Google OAuth (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
  `GOOGLE_OAUTH_REDIRECT`), admin credentials, AI/email provider keys,
  `MAX_UPLOAD_BYTES`, `TRUSTED_PROXY_HOPS` and `PUBLIC_ORIGIN`. As a result the
  deployed `/api/auth/google/status` reports `configured:false`, the admin portal
  fails closed, and password reset returns `503`.
- Frontend variables contain no secrets: only `BACKEND_URL` plus Railway's own
  injected values.
- Railway stages variable changes; the CLI does not expose staged-vs-deployed
  state. Review staged changes in the Railway dashboard, then deploy, before
  claiming a configuration is live.

### Same-origin routes in production

```text
/                    frontend/index.html
/admin               frontend/admin.html
/admin/              frontend/admin.html
/admin.html          frontend/admin.html
/admin*              no separate backend; only /admin, /admin/, /admin.html required
/api/*               backend /api/*, methods + query + body + cookies + Authorization
/uploads/*           backend /uploads/*, methods + query + streaming + cookies
/healthz             production frontend readiness
/api/health          backend readiness
```

Unknown non-asset routes fall back to student `index.html`; unknown assets return
`404`. Static files use safe `public, max-age=31536000, immutable`; HTML uses
`no-store`. HTML responses are no-store. `.env`, `.git`, `.data`, dotfiles, path
traversal, symlink escape, backend environment variables, arbitrary proxy hosts,
and schemes outside `http(s)` are blocked.

## Reverse proxy (same origin; Nginx alternative)

The proxy must:

1. Serve `frontend/` as static files for `/`, `/admin`, `/admin.html`, and the
   SPA entry point.
2. Forward `/api/*` and `/uploads/*` to the backend unchanged (method, body,
   cookies, `Authorization`, `Origin`, `X-Forwarded-Proto`, `X-Forwarded-Host`).
3. Preserve `Set-Cookie` from the backend (do not strip it).
4. Terminate HTTPS and forward `X-Forwarded-Proto: https`.
5. Return the SPA entry point for unknown non-asset paths (the app uses hash
   routing, so normal deep links are not required).

Example nginx server block (replace `aspirexa.example.com`):

```nginx
server {
  listen 443 ssl http2;
  server_name aspirexa.example.com;

  root /srv/aspirexa/frontend;
  index index.html;

  client_max_body_size 20m;

  location /api/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    # Overwrite, never append: a browser must not choose its own IP identity.
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header Cookie $http_cookie;
    proxy_pass_request_headers on;
  }

  location /uploads/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
  }

  location = /admin { rewrite ^ /admin.html last; }
  location = /admin/ { rewrite ^ /admin.html last; }

  location / {
    try_files $uri $uri/ /index.html;
  }
}
```

With this Nginx alternative, Nginx is the only proxy in front of the backend,
so set backend `TRUSTED_PROXY_HOPS=1`. If another load balancer/CDN already sits
in front of Nginx, count it only after verifying that it overwrites the client
address; otherwise leave `TRUSTED_PROXY_HOPS=0` and accept coarse per-proxy
rate limiting. Never append untrusted values to `X-Forwarded-For`.

## Rate limiting, client IP and OAuth state

- Login, registration, admin login, forgot-password and reset-password use
  fixed-window, in-memory buckets keyed by both client IP and account/token.
  Exceeding a bucket returns a generic `429` with `Retry-After`; the account
  key resets after a successful sign-in, the IP key does not.
- **Limitation:** buckets are per-process and reset on restart. With more than
  one backend instance, each instance enforces its own counters. This is
  defence in depth, not distributed abuse protection.
- **Why the JSON store is not used for counters:** it is a single-writer file;
  incrementing counters on every login/registration request would add a disk
  write and a global serialization point to the hottest auth paths. The current
  single-replica deployment is correct for this design.
- **Multi-instance path (not implemented):** to run more than one backend
  replica, add a managed Redis instance (TLS + auth, Backend-only `REDIS_URL`) and
  replace the in-memory store with atomic `INCR`/`PEXPIRE` operations keyed by
  bucket + IP/account, with a documented fail-closed or local-fallback policy.
  That is both a code change and a new infrastructure dependency; do not scale
  the Backend replicas before it exists.
- **Unresolved Railway caveat:** the real client IP behind Railway's ingress
  has not been verified locally. `TRUSTED_PROXY_HOPS` therefore defaults to
  `0`; rate limiting then keys on the direct peer, which may be a shared proxy.
  Do not raise it until the actual Railway ingress chain is confirmed to
  overwrite (not append) forwarding headers.
- OAuth state records live in the JSON database (`db.oauthStates`) and are
  single-use. The JSON store uses a temp-file + rename write and is
  single-writer only: run a single backend process against a given database
  file. Multiple processes sharing one JSON file can race state consumption.
  State records and the browser-binding cookie expire within 10 minutes.

## Upload serving and validation

- Admin uploads validate extension, declared MIME type, magic bytes and size
  (`MAX_UPLOAD_BYTES`), regenerate a safe filename and never echo filesystem
  paths. `.exe`, `.js`, `.html`, `.svg` and similar types are rejected.
- `/uploads/<name>` only serves files that are referenced by published,
  non-private course/roadmap/recording/note content. Unreferenced or private
  files, traversal attempts and symlink escapes return `404`, with
  `X-Content-Type-Options: nosniff`.

## Persistence and backups

The database and uploads share `/app/backend/uploads`, so back them up together.
A database copied without its referenced uploads (or vice versa) is not a valid
restore point.

```powershell
# Read-only download of the live volume (requires an SSH key registered with Railway).
railway volume files --volume backend-volume download /_db ./backup/volume/_db --overwrite
railway volume files --volume backend-volume download / ./backup/volume/uploads --overwrite --concurrency 8
```

- Prefer a maintenance window or a volume snapshot for a consistent copy. The
  JSON store uses temp-file + rename, so a single file copy is atomic, but upload
  files written during the copy may not be included.
- Restore into a new empty volume (or a verified backup path), never over the
  only copy of production data.
- Test a restore locally before switching: point `ASPIREX_DB_PATH` at the
  downloaded database, start a throwaway process, and confirm accounts, courses
  and referenced uploads resolve.
- Back up before every deploy. Do not run destructive migrations; the app has no
  migration runner and extends the JSON store in place.
- Back up `backend/uploads/` because it contains student-uploaded material. It is
  never served from a public directory listing.
- Rolling back application code does not roll back data. If a deploy changes the
  data shape, restore the matching backup instead of deploying an older commit
  against newer data.

## Security checklist

- `APP_BASE_URL` must be the public `https://` origin so session and admin
  cookies are emitted with `Secure`.
- `.env` must stay untracked and backend-only.
- Supabase service-role/secret keys must never appear in `frontend/`.
- Keep `GOOGLE_OAUTH_REDIRECT` exactly equal to the Google Cloud authorized
  redirect URI.
- Leave `TRUSTED_PROXY_HOPS=0` until the real ingress chain is verified; it is
  the safe default that ignores spoofable forwarding headers.
- Run a single backend process per JSON database file; OAuth state consumption
  and rate-limit buckets are not distributed.
- `/uploads/*` only serves files referenced by published, non-private content.
- `/api/health` is public and returns no secrets.
- Rotate any credential that was ever exposed before going live.

## Not included

There is no CI workflow or container image in the repository. The live Railway
project is deployed from the CLI rather than a GitHub trigger, so a push does not
deploy. Use the commands above from a clean, approved working tree and keep the
`.railwayignore` file in place; adapt the proxy block if moving to another host
without changing the URL contract.

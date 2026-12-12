# ASPIREXA — Production Launch Checklist

Single source of truth for the nine remaining release blockers. Items marked
**[LOCAL — DONE]** were completed in the working tree. Items marked
**[OWNER]** need a human with accounts, secrets, DNS, billing or approval.
Nothing here was deployed, committed, or pushed.

> **Security:** never paste secrets into chat, code, tickets or docs. Set them
> only in the Railway dashboard or the local `.env`. Never put Backend secrets in
> `frontend/`. Never use `admin123`, `aspirex2026`, or any default password.

Current state: **B. NOT READY — BLOCKERS REMAIN** (see the readiness report).

---

## 1. Real Google authentication  **[OWNER + LOCAL]**

- [x] **[LOCAL — DONE]** Local OAuth client configured; start → 302 to Google;
      exact callback; scopes `openid email profile`.
- [x] **[LOCAL — DONE]** Browser-bound state, single-use consumption, replay,
      cross-browser, expiry and concurrent-callback rejection are covered by
      `backend/tests/oauth-configured.test.js`.
- [ ] **[OWNER]** Complete a real consent/login at `http://localhost:4000` in your
      browser and confirm you land signed in. This is the only way to prove real
      Google login; it cannot be faked.
- [ ] **[OWNER]** Create the **production** OAuth client (see §2 and §4).

## 2. Production domain and Google verification  **[OWNER]**

- [x] **[LOCAL — DONE]** Draft `frontend/privacy.html` and `frontend/terms.html`
      (clearly marked DRAFT, `noindex`, placeholders to fill).
- [x] **[LOCAL — DONE]** Footer links to Privacy/Terms added in `frontend/index.html`.
- [ ] **[OWNER]** Choose and register the domain (`YOUR_DOMAIN`). Do not invent it.
- [ ] **[OWNER]** Railway → Frontend service → **Settings → Networking → Custom
      Domain → Add**. Railway returns a **CNAME target** and a **TXT record** for
      verification.
- [ ] **[OWNER]** DNS at your registrar:
      - `CNAME  www  →  <railway-target>` (or apex via ALIAS/ANAME/an apex-capable
        provider if Railway asks for the root).
      - `TXT  _railway-verify  →  <railway-verification-value>` (exact name/value
        shown by Railway).
- [ ] **[OWNER]** Wait for Railway to show **Certificate: Active** (Let’s Encrypt
      auto-issues once DNS validates). Verify `https://YOUR_DOMAIN` loads with a
      valid cert and no mixed content.
- [ ] **[OWNER]** Google Search Console → add property → verify by **DNS TXT**
      (preferred) or HTML file. This proves domain ownership.
- [ ] **[OWNER]** Fill every `[PLACEHOLDER]` in `privacy.html` / `terms.html`
      (legal entity, address, jurisdiction, minimum age, effective date, paid-plan
      terms) and have them legally reviewed **before** removing the DRAFT banner.
- [ ] **[OWNER]** Set Railway Backend `APP_BASE_URL=https://YOUR_DOMAIN` and
      `PUBLIC_ORIGIN=https://YOUR_DOMAIN`.
- **Result:** one public HTTPS frontend; Backend stays private (no public domain);
  all `/api` traffic flows through the frontend proxy.

## 3. Railway account ownership and plan  **[OWNER]**

- [ ] **[OWNER]** Confirm the Railway project `aspirexa` belongs to the intended
      owner/workspace. Do **not** transfer ownership without explicit approval.
- [ ] **[OWNER]** Current plan is `trial`; pre-deploy step was rejected by the
      trial feature rule. Choose the plan/billing needed for production. No
      billing change was made here.

## 4. Production admin credentials  **[OWNER]**

- [x] **[LOCAL — DONE]** Admin is fail-closed with constant-time comparison;
      student tokens are rejected in the admin cookie (tests pass).
- [ ] **[OWNER]** Generate a strong password locally **without printing it**:
      `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`
- [ ] **[OWNER]** Set Railway Backend `ADMIN_USERNAME` (non-default) and
      `ADMIN_PASSWORD` (the generated value). Never reuse a shared/default password.
- [ ] **[OWNER]** After deploy, confirm blank login → `503`, wrong password → `401`
      with no cookie, correct login → `200` + `ax_admin_session`.

## 5. Production AI provider configuration  **[OWNER, billable]**

- [x] **[LOCAL — DONE]** Missing keys degrade honestly (local evaluation engine;
      STT returns `503 NO_STT_KEY`). No provider was called.
- [ ] **[OWNER]** Approve billable usage, then set Railway Backend `GEMINI_API_KEY`.
      Optionally `SARVAM_API_KEY`. Verified by `/api/health` flags
      (`aiConfigured`, `speechConfigured`).
- [ ] **[OWNER]** Run one real practice interview and confirm live generation,
      transcription and report — do not assume from flags alone.

## 6. Password recovery and email delivery  **[OWNER]**

- [x] **[LOCAL — DONE]** With no email provider, forgot-password returns `503`
      (honest, no silent success).
- [ ] **[OWNER]** Verify a sending domain in Resend, then set `RESEND_API_KEY` and
      `RESEND_FROM_EMAIL` (backend only).
- [ ] **[OWNER]** Test: request reset → receive email → reset → old sessions
      revoked, new password works.

## 7. Railway client-IP and trusted proxy  **[OWNER + verification]**

- [x] **[LOCAL — DONE]** Backend ignores forwarding headers unless
      `TRUSTED_PROXY_HOPS >= 1`; frontend strips incoming forwarding headers and
      emits its own. Default stays `0` (safe).
- [ ] **[OWNER/verification]** Confirm the real ingress chain overwrites (not
      appends) `X-Forwarded-For`. If confirmed, set `TRUSTED_PROXY_HOPS=1` and
      verify rate limiting keys per real client IP.
- [ ] Document: rate limits are per-process; scaling beyond one Backend replica
      needs Redis (documented, not implemented). Keep **1 replica** until then.

## 8. GitHub release source, commit and push  **[OWNER approval]**

- [x] **[LOCAL — DONE]** Readiness commit prepared (file list + message); **not**
      committed or pushed. `.env`, `.data`, uploads excluded; `.railwayignore` in
      place.
- [ ] **[OWNER]** Approve the commit, then:
      `git add -A && git commit` (message below) `&& git push origin main`.
- [ ] **[OWNER]** Decide whether Railway should stay on **CLI upload** (current:
      `agent: external`, no GitHub trigger) or be connected to GitHub. A GitHub
      push does **not** deploy today. Connecting GitHub is a separate, deliberate
      action; never add secrets to the repo.

Proposed commit message:
```
Harden auth, sessions, persistence and deploy readiness

- Fail-closed constant-time admin auth; student/admin token separation
- Configured SESSION_SECRET (>=32) authoritative over stored secret, never logged
- DB path resolves after .env load; real env wins
- In-memory rate limiting + secret redaction, with tests
- OAuth/CORS/forwarded-IP/upload security regression tests
- Add Privacy/Terms draft pages and footer links
- Docs: verified Railway state, backup/restore, Google Cloud + Redis guidance
- Add .railwayignore to keep secrets/data out of CLI uploads
```

## 9. Supabase / cloud sync decision  **[OWNER]**

- [x] **[LOCAL — DONE]** Supabase is optional; production currently reports
      `configured:false, reachable:false` and uses the local JSON store.
- [ ] **[OWNER]** Decide: keep local-only auth, or enable the Supabase account
      bridge. If enabling, set **backend-only** `SUPABASE_URL`,
      `SUPABASE_ANON_KEY`/`SUPABASE_PUBLISHABLE_KEY`,
      `SUPABASE_SERVICE_ROLE_KEY`/`SUPABASE_SECRET_KEY`. Never place the
      service-role/secret key in `frontend/`.
- [ ] **[OWNER]** If enabled, verify register/login/persistence end-to-end before
      declaring cloud sync live.

---

## Go-live sequence (only after all approvals)

1. **[OWNER]** Back up the volume (DB + uploads) together; test a restore locally.
2. **[OWNER]** Set/verify all Backend variables; review staged changes in Railway.
3. **Deploy Backend** (`railway up --service Backend`). Verify `/api/health`,
   Google status, admin fail-closed, uploads, persistence across a restart.
4. **Deploy Frontend** (`railway up --service Frontend`). Verify `https://YOUR_DOMAIN`,
   `/healthz`, live Google login, API proxy, Privacy/Terms.
5. Monitor redacted logs; keep 1 replica; roll back code only (never data).

**Do not:** force-push, deploy without explicit final approval, change
billing/ownership, delete volumes/data, or publish the DRAFT legal pages as-is.

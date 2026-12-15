# Proposal: Replace Home-Built Login with Cloudflare Access (SSO) and Harden the D1 Deployment

**Date:** 2026-12-14
**Status:** Draft for review
**Scope:** `worker/index.ts` auth routes, `src/services/dataService.ts`, `src/views/AuthView.tsx`, `src/views/AdminView.tsx`, D1 migrations, `wrangler.toml`, `public/_headers`, security docs

---

## 1. Summary

The app authenticates users with its own email/password system (PBKDF2, HMAC bearer tokens, invite flow) and stores the session token in `localStorage` on web. A source review of the Worker found the SQL layer and RBAC generally sound, but the login system is the weakest boundary. It has no MFA, per-email-only brute-force limits, a first-user admin bootstrap race, and no central identity lifecycle.

This proposal moves authentication to **Cloudflare Access** (backed by the organization's identity provider), keeps **authorization** (admin / analyst / viewer) in D1, and adds a short list of hardening fixes found in the review.

## 2. Problem Statement

Findings from the review, ordered by priority:

| # | Finding | Severity (est.) |
|---|---------|-----------------|
| 1 | `POST /api/auth/register` grants admin to the first caller when `users` is empty. The count and insert are not atomic, so it is racy and open on any fresh or wiped deployment | High (conditional) |
| 2 | No MFA, phishing-resistant auth, or breached-password check. PBKDF2 is capped at 100k iterations by the Workers runtime. A legacy static-salt hash path still exists | Medium |
| 3 | Lockout is per email only. It enables targeted lockout DoS, has no per-IP limit, and the lock check reveals account existence | Medium |
| 4 | Bearer token in web `localStorage`, 24 h lifetime, no refresh or idle timeout. XSS leads to token theft | Medium |
| 5 | `audit_logs` is described as immutable but has no enforcement. `X-Forwarded-For` is used as an IP fallback. Request-supplied `filterCriteria` is logged verbatim | Medium |
| 6 | Body-size limits rely on `Content-Length`, and most endpoints call `request.json()` unbounded | Low–Medium |
| 7 | Predictable IDs (`Date.now()` + `Math.random()`). Detainee IDs embed names or jacket numbers | Low |
| 8 | Full PII visible to the `viewer` role. `/api/export` uses `SELECT *` | Design question |

## 3. Goals and Non-Goals

**Goals**
- Remove password handling and the session-token store from the app.
- Enforce MFA and conditional access through the identity provider.
- Make the API unreachable to unauthenticated internet traffic.
- Keep role-based authorization and the app-level audit trail.
- Close the remaining Worker-level findings.

**Non-goals**
- Replacing D1 or the relational data model.
- Row-level permissions beyond the existing three roles (see Open Questions).
- Mobile native builds that cannot carry an Access session (see Risks).

## 4. Proposed Design

### 4.1 Architecture

```mermaid
flowchart LR
  U[Browser] --> A[Cloudflare Access policy]
  A -->|IdP login + MFA| IDP[Identity provider]
  A -->|Cf-Access-Jwt-Assertion| W[Worker API]
  A --> P[Pages static app]
  W -->|email -> role/status| D1[(D1)]
  W --> AL[audit_logs]
```

- Cloudflare Access protects both the Pages site and the Worker API.
- The Worker validates the `Cf-Access-Jwt-Assertion` JWT on every request. It checks the signature against the team JWKS, the `aud` claim, `iss`, and the expiry, with a cached JWKS.
- The verified `email` claim is looked up in `users`. A missing or non-`active` user gets 403. Role comes from D1, as it does today.
- Both hostnames need to share a parent domain (a custom domain such as `app.example.org` and `api.example.org`) so the Access cookie is sent with API calls.

### 4.2 Authorization model

- Keep roles `admin`, `analyst`, `viewer` in `users.role`, and keep the live D1 lookup on every request.
- Optional: map IdP groups to roles on first login (`admin-group` → admin) instead of manual assignment.
- Admins pre-create users by email (or JIT-provision as `viewer`). Invites become simple role assignments.

### 4.3 Endpoints

| Action | Routes |
|---|---|
| Remove | `/api/auth/login`, `/register`, `/activate`, `/invite/:token`, `/invite`; admin `reset-invite` and `password` |
| Keep | `/api/auth/setup-status` replaced with `GET /api/auth/me` (returns role and status). All data, analytics and admin routes unchanged |
| Add | `PUT /api/admin/users/:email` (create or assign a role). Keep suspend, role change and delete |

### 4.4 Frontend

- Remove the password forms from `AuthView` and the token handling from `dataService.ts`. Requests rely on the Access cookie (`credentials: 'include'`).
- Update the CORS handler: `Access-Control-Allow-Credentials: true` and an exact origin (no wildcard subdomains).
- Show "access denied" when the API returns 403 for an unknown user.

### 4.5 Data migration

- New migration `0012_access_sso.sql`:
  - Make `users.email` unique and case-normalized.
  - Drop `password_hash`, `salt`, `invite_token`, `invite_expires_at` and the `failed_logins` table after a verification period.
  - Keep `token_version` only if sessions remain in some form, otherwise drop it.
- Backfill: confirm every existing user's email matches an IdP identity.

## 5. Additional Hardening (independent of SSO)

1. **Audit log integrity:** add `BEFORE UPDATE` and `BEFORE DELETE` triggers on `audit_logs`. Exempt retention only if required. Stream logs externally (Workers Logpush). Use only `CF-Connecting-IP`. Cap and validate the size and shape of logged metadata.
2. **Atomic bootstrap:** with SSO there is no public first-user path. The initial admin comes from the `ADMIN_EMAILS` secret or a one-time `wrangler d1 execute` seed. This closes finding 1.
3. **Request size:** read the body in a bounded stream and reject beyond the limit regardless of `Content-Length`. Add per-endpoint limits for small JSON routes.
4. **IDs:** use `crypto.randomUUID()` for all new IDs. Do not embed PII in detainee IDs.
5. **Export:** use explicit column lists, and add an alert threshold or an admin-only gate for bulk exports.
6. **Headers/CSP:** confirm `connect-src` matches the API hostname, and drop `style-src 'unsafe-inline'` if feasible.
7. **Destructive endpoints:** require a typed confirmation or a second request for scope=`all` deletes. Enable D1 Time Travel and scheduled exports.

## 6. Implementation Plan

| Phase | Work | Effort (est.) |
|---|---|---|
| 0 | Decide IdP and custom domain. Create the Access application and policies. Add the `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` vars | 0.5 day |
| 1 | JWT validation module in `worker/src/access.ts`, with unit tests (bad signature, wrong `aud`, expired, unknown user, suspended user) | 1 day |
| 2 | Replace `getAuthenticatedUser`. Add `/api/auth/me` and admin user upsert. Keep the old login behind a flag for rollback | 1 day |
| 3 | Frontend: remove login UI and token storage, use credentialed fetch, update CORS | 1 day |
| 4 | Hardening items from section 5 and migration `0012` | 1–2 days |
| 5 | Update `SECURITY_REVIEW.md`, `TECHNICAL_ARCHITECTURE.md`, `DEPLOYMENT_GUIDE.md`. Run `./scripts/test_ci.sh` and the admin and RBAC scripts | 0.5 day |
| 6 | Staged rollout. Run both auth paths for a short window, then disable passwords and remove the legacy code | 0.5 day + soak |

Estimated total: about 5–7 working days.

## 7. Testing and Verification

- Unit tests for JWT validation and role resolution.
- Update `scripts/test_admin_suite.js` and the other suites that use the login flow.
- Negative tests: request without the Access header, a forged JWT, a JWT for a different application (`aud`), a suspended user, a user not in D1.
- `npx tsc --noEmit`, `npm run build:web`, and a local `wrangler dev` run with a mocked JWKS.
- Confirm that `ALLOW_LOCALHOST_CORS` and any dev auth bypass are absent from the production config.

## 8. Risks and Mitigations

| Risk | Mitigation |
|---|---|
| Access cookie not sent cross-origin (Pages vs `workers.dev`) | Use a shared custom domain. Test credentialed CORS before cutover |
| Native (Expo) clients can't hold an Access browser session | Use Access service tokens or a mobile-specific policy, or limit native to web-view. Decide before phase 3 |
| IdP outage locks everyone out | Document a break-glass admin (a second Access policy plus a hardware-key admin) |
| Lockout during cutover | Run both paths in parallel and keep a rollback flag until verified |
| JWT validation bug gives a bypass | Use a vetted JWT library, pin the algorithm to RS256, and require `aud` and `iss`. Review by a second person |
| Header spoofing if the Worker is reachable directly | Disable the `workers.dev` route and the Worker's public route for anything but the Access-protected hostname. Always validate the JWT, never trust the header's presence |

## 9. Success Criteria

- No password, token, or invite code is handled or stored by the app.
- Unauthenticated requests to the API fail at the edge, and also at the Worker if they bypass it.
- MFA is enforced for every user through the IdP.
- All findings in section 2 are closed or documented as accepted risks.
- `audit_logs` rows cannot be updated or deleted by the application.
- Security docs are updated and the CI script passes.

## 10. Open Questions

1. Which identity provider does the organization use (Google Workspace, Microsoft Entra, Okta, GitHub, one-time PIN)?
2. Is a custom domain available for the Pages site and the Worker?
3. Are native mobile builds a requirement, or is the web app the primary client?
4. Should the `viewer` role see all PII fields, or a reduced set?
5. What is the required retention for audit logs, and is external log shipping available?
6. Who owns the break-glass admin account?

## 11. Alternatives Considered

| Option | Why not (or when) |
|---|---|
| Keep the home-built login and add TOTP and rate limits | Smaller change, but we keep the maintenance burden, the `localStorage` token, and the missing lifecycle management |
| Hosted spreadsheet (Google Sheets or Excel Online) | Stronger baseline identity controls, but no row- or field-level permissions, weaker integrity and audit guarantees, and data lives with a third party |
| Auth provider SDK in the Worker (Auth0, Clerk) | Good middle ground if Access can't be used, but adds a vendor, cost and custom integration |

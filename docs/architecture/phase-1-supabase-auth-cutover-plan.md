# Phase 1 — Supabase Auth cutover plan

**Status:** design baseline; no application code or hosted service changed.  
**Parent:** `work/firebase-supabase-cutover-assessment` at `a7f015444b4fc7a66cb6b9fecfdde483d15ddafe`.

## 1. Confirmed starting point

The source audit on the parent branch confirms:

- `src/context/AuthContext.tsx` exposes a Firebase `User`, Google popup sign-in, logout and Firebase ID-token retrieval.
- `src/lib/firebase.ts` initializes Firebase Auth and Firestore from the applet JSON config or `VITE_FIREBASE_*`.
- `src/services/data-source.service.ts` chooses Firestore repositories when Firebase is configured; otherwise it creates Express-backed repositories. Demo mode is separate.
- `src/services/api.service.ts` attaches the token returned by the auth context as a Bearer token.
- `src/middleware/auth.ts` verifies that token with Firebase Admin `verifyIdToken`.
- `src/lib/firebase-admin.ts` initializes Firebase Admin from environment/config.
- The current Express entry point mounts spaces, ledger and AI routers. The auth middleware is applied in route modules and must be inventoried before changing enforcement.

The owner has confirmed that Firebase Auth users and Firestore documents were test-only. No client identity or business data needs to be migrated.

## 2. Target contract

Use Supabase Auth as the only identity provider.

1. Browser auth state is owned by one Supabase client using the public project URL and publishable/anon key.
2. The application identity is a Supabase user. Its canonical identifier is `user.id` (UUID); never translate or synthesize a Firebase UID.
3. API requests carry the current Supabase access token in `Authorization: Bearer <access_token>`.
4. Express validates the token as a Supabase Auth token before trusting `sub`, email or metadata. It must not trust decoded, unverified JWT claims.
5. Database access is authorized by workspace/activity permissions and RLS. A valid authenticated user is not automatically an owner or member of every workspace.
6. Profile and personal-workspace creation is performed by the tested Auth provisioning trigger on signup. The browser must not self-assign roles or workspace ownership.
7. The Supabase `service_role` key is server-only and must never be exposed through `VITE_*`, client bundles, logs or API responses.

## 3. Deliberate separation of concerns

This phase changes identity and token verification only. It does **not** claim that the application data layer has already moved to Supabase.

- Firestore repositories must stop being selected for authenticated sessions as part of the cutover.
- The existing Express/Drizzle repositories are a separate legacy persistence path. Their schema and ownership assumptions must be checked against Supabase UUID identities before they are retained, adapted or replaced.
- Direct Supabase database access should be introduced only where the live schema, RLS policies and tested RPC contracts support the requested operation.
- No financial operation may silently fall back to demo data, Firestore or a second database after an authenticated request fails.

## 4. Implementation sequence

### 1A — Auth surface inventory (read-only)

- Find every `useAuth()` consumer and every use of Firebase-specific `User`, `uid`, `getIdToken`, `signInWithGoogle` and auth metadata.
- Inventory all Express routes and identify exactly where `requireAuth` is applied.
- Identify all login, signup, recovery, callback and logout screens.
- Record current OAuth redirect URLs and required Supabase Auth provider settings without changing hosted settings.

**Exit:** a complete list of affected call sites and route protection boundaries.

### 1B — Supabase client and typed auth context

- Add the supported Supabase JS client dependency and a single browser client module.
- Validate required public environment variables at startup; fail closed with a clear configuration error.
- Replace the Firebase-shaped context contract with an application-owned `AppUser` contract based on Supabase Auth.
- Subscribe to Supabase auth state changes and expose loading, user, session, sign-in, sign-out and access-token methods.
- Preserve Google sign-in through Supabase OAuth only if the current UI uses Google; use the configured provider and an allow-listed redirect URL.
- Add email/password or recovery flows only if they are present in the current product UX; do not silently invent a second sign-in method.

**Exit:** no frontend component imports Firebase Auth types or SDK methods.

### 1C — Express token verification

- Replace Firebase Admin verification with a Supabase token-verification adapter.
- Initial implementation should call Supabase Auth `getUser(accessToken)` using the project URL and publishable/anon key, unless an inspected signing-key configuration supports a separately tested JWKS verifier.
- Verify issuer/audience through the trusted Supabase Auth verification path; reject missing, malformed, expired, wrong-project and invalid tokens with 401.
- Build a minimal request principal from the verified Supabase user ID and safe profile fields. Do not trust client-supplied role, workspace ID or `user_metadata` for authorization.
- Keep permission checks in the existing database/RPC layer; do not replace them with a generic “authenticated” check.
- Never use `service_role` to validate user identity or bypass RLS.

**Exit:** Express accepts a real Supabase Auth JWT and rejects Firebase tokens and forged/expired tokens.

### 1D — Repository routing and removal of Firebase runtime paths

- Remove Firestore as an authenticated repository selection path.
- Route authenticated requests only to the explicitly selected, supported backend adapter.
- Keep demo mode explicit and isolated from authenticated mode.
- Remove Firebase browser/Admin initialization only after all imports and tests have been migrated.
- Remove Firebase dependencies and configuration references only after a repository-wide reference scan is clean.

**Exit:** no Firebase runtime dependency remains in authentication or authenticated persistence routing.

### 1E — Verification and release gate

Automated tests must cover:

- signup/profile/personal-workspace provisioning in local Supabase Auth;
- Google OAuth callback/session restoration if Google sign-in is retained;
- sign-in, sign-out, refresh and expired-session behavior;
- missing, malformed, expired, wrong-project and Firebase JWT rejection;
- user A cannot read or mutate user B's workspace;
- workspace/activity roles and custom permissions remain enforced;
- unauthenticated requests cannot reach protected API handlers;
- demo mode cannot be selected for an authenticated user;
- browser bundle contains no service-role secret;
- no Firebase SDK/Admin imports remain in active application paths.

Run the complete migration replay, PostgREST/JWT tests, application typecheck and production build in CI.

**Release gate:** do not deploy or remove Firebase configuration from hosted environments until all checks pass and the user explicitly approves the cutover.

## 5. Environment contract

Browser-only:
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY` (or the project's publishable key, matching the Supabase client version)

Server:
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY` (or publishable key) for trusted Auth user verification

Never expose:
- `SUPABASE_SERVICE_ROLE_KEY`
- database passwords
- signing secrets/private keys

Use separate local, staging and production projects/configurations. No secrets belong in source control or chat.

## 6. Non-goals and safety boundaries

- No Firebase user migration or UID mapping: all Firebase accounts were test accounts.
- No Firestore data export/backfill: all Firestore records were test data.
- No hosted Supabase schema/data changes in this phase.
- No disabling or deleting Firebase projects, Auth providers, Firestore databases or credentials as part of code preparation.
- No PR merge or production deployment without explicit approval.
- No changes to financial ledger semantics, transaction immutability, transfer idempotency or fee-reversal policy.

## 7. Current blockers before implementation

1. Complete the call-site and route-protection inventory in the application branch.
2. Confirm the current sign-in UI and OAuth callback behavior so the Supabase flow preserves the intended UX.
3. Confirm the exact Supabase Auth provider configuration and redirect allow-list in the target environment (read-only inspection first).
4. Decide whether Express remains a transitional API for legacy Drizzle repositories or whether each domain is moved directly to the live Supabase schema. This must be explicit per route; authentication cutover alone does not migrate persistence.


## 8. Additional findings from the Express route audit

The read-only route inspection found an important transitional identity dependency:

- `/api/spaces` and `/api/ledger` apply `requireAuth` at router level.
- Their handlers call `resolveDbUserFromRequest`, which currently reads `req.user.uid`, then upserts a legacy Drizzle `users` row and uses its internal serial integer ID for ownership/FKs.
- The legacy Drizzle `users.uid` column is text and unique; related legacy business tables still use integer user IDs. This is not the live Supabase workspace/UUID schema.
- The AI router is mounted without the current Firebase `requireAuth` middleware. Its access policy is a separate product/security decision; do not change it implicitly during the identity cutover.

### Required transitional adapter decision

For the auth-only stage, if the Express/Drizzle API is intentionally retained, use the verified Supabase Auth `user.id` UUID as the stable external identity key stored in the legacy `users.uid` text column. Update the request principal and resolver to consume a canonical `id`/subject field rather than pretending a Supabase user is a Firebase `DecodedIdToken`. Keep the legacy integer `users.id` only as a temporary database surrogate for its existing foreign keys.

This adapter is a bridge, not the target data model. It must:
- derive the external identity exclusively from a verified Supabase token;
- never accept a user ID from request body, query or route parameters;
- never infer identity by email;
- avoid treating the legacy row as the canonical Supabase profile;
- be covered by tests for first-login upsert, repeated login, changed email, absent email and cross-user isolation;
- have an explicit retirement point when each domain moves to the live Supabase schema.

The live `user_profiles.id` remains the canonical profile identity and is provisioned by the Auth trigger. Do not add a second Auth provisioning path in Express.

### Route protection inventory status

- Spaces router: protected at router level; legacy DB identity resolution confirmed.
- Ledger router: protected at router level; legacy DB identity resolution confirmed.
- AI router: currently unprotected; access policy requires an explicit decision before release (public, authenticated, or rate-limited public endpoint).
- Other routers or route mounts: not yet exhaustively inventoried; complete repository-wide route and frontend call-site scan before implementation.

This additional audit is static code inspection only. No routes, identities, databases or hosted settings were changed.


## 9. First implementation slice — Express verification adapter

A provider-neutral verified request principal and an isolated Supabase Auth middleware adapter have now been added:

- `src/middleware/auth.ts` defines the minimal `AuthenticatedPrincipal` shared by the existing Firebase verifier and the new Supabase adapter. The active `requireAuth` remains Firebase-backed for now.
- `src/middleware/supabase-auth.ts` defines `createRequireSupabaseAuth()` and `requireSupabaseAuth`. It validates the presented bearer token by calling the trusted Supabase Auth `/auth/v1/user` endpoint with the server-side public/anon key. It does not decode JWTs locally, trust caller-supplied roles/workspace IDs, or use a service-role key.
- The verifier fails closed on missing configuration, invalid/expired tokens, malformed UUID identity, oversized tokens, upstream/network errors and timeout. Requests are not cached and redirects are rejected. Downstream Express errors are not swallowed as Auth errors.
- `src/middleware/supabase-auth.test.ts` covers missing token/configuration, verified identity normalization, invalid/expired token, malformed UUID, absent email, network failure and oversized token.
- `src/db/users.ts` no longer fabricates `<uid>@nkawari.local`. The legacy Drizzle `users.email` is NOT NULL, so an authenticated identity with no email now receives a clear 422 until the legacy schema is deliberately adapted or retired. A regression test was added in `src/db/__tests__/db-foundation.test.ts`.

**Important scope boundary:** this is an additive, unused adapter. The existing routes still use the Firebase middleware, the frontend still uses Firebase Auth, and Firestore repository selection has not been changed. This avoids a half-cutover that would lock out the current application. No Supabase Auth provider settings or hosted services were modified.

## 10. Application validation workflow

Added `.github/workflows/app-auth-checks.yml`, which runs Bun locked install, TypeScript validation, Vite production build and the focused Supabase Auth middleware tests on branch pushes and PRs.

At the time of this update, the latest run for commit `71dac9a5362454c517e367cf4817a92a3701cee5` is queued/pending. No green application CI result is claimed until that run completes.

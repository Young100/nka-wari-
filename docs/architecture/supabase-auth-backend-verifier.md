# Supabase Auth backend verifier

## Scope

This change adds an opt-in Express middleware that verifies Supabase access
tokens against the Supabase Auth `/auth/v1/user` endpoint. It does not switch
any existing API route from Firebase.

## Verification contract

- Accept only a Bearer access token from the Authorization header.
- Reject missing, malformed, or oversized tokens before making a network call.
- Verify the token with `GET {SUPABASE_URL}/auth/v1/user`.
- Send the Supabase publishable key (or legacy anon key) as `apikey`; never use
  a service-role key for end-user token verification.
- Disable caching and redirects, and bound the upstream request with a timeout.
- Map only the verified Supabase UUID, email, and display name to the
  provider-neutral request principal.
- Ignore role, workspace, and authorization claims in user-editable metadata.
- Fail closed: invalid tokens return 401; missing server configuration or
  unavailable Supabase Auth returns 503.

## Environment

Backend-only variables:

- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY` (preferred), or `SUPABASE_ANON_KEY` during
  transition.

Do not add these to Vite's `VITE_*` variables. The public key is not a secret,
but it belongs in server configuration for this middleware. Never configure
`SUPABASE_SERVICE_ROLE_KEY` as an end-user authentication key.

## Why this middleware is not enabled on the current routes

The current Express routes still resolve users through the legacy Drizzle
schema (`users`, `personal_spaces`, etc.). The hosted Supabase project has a
different live schema (`user_profiles`, `workspaces`, `financial_accounts`,
`transactions`, and related ledger tables). Merely verifying a Supabase token
does not make the old data repositories compatible with that schema.

Therefore:

- `requireAuth` remains Firebase-backed and continues protecting existing
  routes.
- `requireSupabaseAuth` is exported for isolated tests and later route wiring.
- No authenticated route is switched to Supabase yet.
- No database migration, RLS change, Supabase user creation, or deployment is
  performed by this change.

Before enabling Supabase auth on any financial route, implement and test the
repository/service layer against the actual Supabase schema, including workspace
membership authorization and financial transaction invariants. Do not map a
Supabase UUID to a legacy numeric user ID by email or by guessing.

## Live Supabase onboarding prerequisite (read-only audit, 2026-12-20)

The hosted project's current public trigger inventory includes
`workspaces_add_owner_membership`, which creates the owner membership after a
workspace is inserted. It does **not** include an `auth.users` insert trigger
that provisions `user_profiles` and a personal `workspaces` row.

Consequently, successful Google OAuth alone must not be treated as complete
application onboarding. Before enabling Supabase Auth for end users, prepare
and review an additive `auth.users` provisioning migration that:

1. Creates `user_profiles` using the Auth UUID as its primary/foreign key.
2. Creates exactly one personal workspace for that Auth UUID.
3. Relies on the existing workspace-owner trigger for the owner membership.
4. Uses only a bounded display name from user metadata; never copies metadata
   roles, workspace IDs, or permissions.
5. Does not create a business workspace, financial account, or transaction
   automatically.
6. Does not backfill, rewrite, or delete existing Auth users.

The current `user_profiles` table has no email column. The application must
read email from the verified Auth session rather than expecting it in the
profile row.

This audit was read-only. No trigger or migration was applied to the hosted
Supabase project. The provisioning migration remains a prerequisite for the
later signup cutover.

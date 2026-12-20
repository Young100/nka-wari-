# Supabase Auth provider abstraction

## Status

This change introduces a provider-neutral identity contract in the React application.
It does **not** switch authentication providers. Firebase Auth remains the active
provider until the Supabase client, callback handling, API verification, and data
source routing are implemented and tested together.

## Application contract

The UI consumes `AppAuthUser` only:

- `uid`: provider subject identifier (opaque; do not derive it from email).
- `email`: nullable verified/account email supplied by the provider.
- `displayName`: nullable display label.

The UI must not depend on Firebase SDK `User` methods or provider-specific metadata.
Token acquisition remains behind `getIdToken()`; the next implementation must
rename this to a provider-neutral token method if needed, or preserve it as a
compatibility alias during the migration.

## Required next implementation steps

1. Add and lock `@supabase/supabase-js` using the repository's Bun version; do not
   hand-edit the lockfile package graph.
2. Add a browser Supabase client configured only with
   `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (or the current publishable
   key). Never expose a service-role key in Vite variables.
3. Implement Supabase session restoration and `onAuthStateChange`, Google OAuth
   via `signInWithOAuth`, a fixed application callback route, and sign-out.
4. Configure Supabase Auth Site URL and Redirect URLs for local development and
   the deployed application origin. The Google OAuth client's authorized
   redirect URI remains the Supabase callback URL shown in the Supabase provider
   settings; it is not the application callback URL.
5. Change the backend to verify Supabase access tokens before changing the
   frontend provider. Do not trust client-supplied user IDs, workspace IDs, roles,
   or metadata for authorization.
6. Route authenticated repositories to the intended Supabase/API implementation.
   Do not silently fall back to Firestore or demo data after an authenticated
   request fails.
7. Add tests for session restoration, OAuth callback errors, expired tokens,
   sign-out, user switching, and the backend's Supabase token verification.
8. Only remove Firebase Auth/Firestore after repository-wide reference checks
   and CI demonstrate that no production path still depends on them.

## Current safety boundary

- Firebase remains active; this PR does not alter existing sign-in behavior.
- Firestore remains in place for the legacy authenticated data path.
- No Supabase schema, RLS policy, RPC, user, or production resource is changed.
- No deployment or production configuration is changed.
- No Google OAuth client secret is required in source code or in a chat message.

# Supabase Auth provider abstraction

## Status

This change introduces a provider-neutral identity contract in the React application.
It does **not** switch authentication providers. Firebase Auth remains the active
provider until the Supabase client, OAuth return handling, API verification, and
data-source routing are implemented and tested together.

## Application contract

The UI consumes `AppAuthUser` only:

- `uid`: provider subject identifier (opaque; do not derive it from email).
- `email`: nullable account email supplied by the provider.
- `displayName`: nullable display label.

The UI must not depend on Firebase SDK `User` methods or provider-specific
metadata. Token acquisition remains behind `getIdToken()`; during the migration
this is a compatibility name for the active provider's access token. Rename it
to a provider-neutral token method in a separately tested change if that reduces
confusion across API clients.

## Deployment-aware OAuth configuration

Nka Wari will initially be hosted on Cloudflare Workers without a custom domain.
The frontend must derive its OAuth return origin at runtime from
`window.location.origin`; do not hardcode a future domain or a guessed
`workers.dev` hostname.

For the browser client, use Supabase Auth's `signInWithOAuth({ provider: 'google' })`
and set `redirectTo` to the current application origin. The Supabase JS browser
client restores the returned session from the URL. A dedicated server callback
route is not required for this browser-only client flow; if the app later moves
to cookie-based SSR/PKCE on the server, implement the server callback and cookie
exchange as a separate architecture change.

### Supabase Dashboard

Configure **Authentication → URL Configuration** as follows:

- During local development, set Site URL to `http://localhost:5173`.
- Add `http://localhost:5173/**` to Redirect URLs.
- After the first Cloudflare Worker deployment, add the exact HTTPS Worker origin
  plus `/**` to Redirect URLs, and change Site URL to that production origin.
- Keep localhost in the allowlist only while local development is still needed.

Do not guess the Worker URL before Cloudflare creates it. Use the exact URL shown
by the successful deployment.

### Google Cloud Console

The Google OAuth web client must have:

- Authorized JavaScript origins for the local app origin and, after deployment,
  the exact Cloudflare Worker origin.
- The Supabase project's callback URI as an Authorized redirect URI. Use the
  callback value displayed on Supabase's Google provider settings page (for this
  project it follows the `https://<project-ref>.supabase.co/auth/v1/callback`
  pattern).

The Google redirect URI is the Supabase callback, not the frontend's
`redirectTo` URL. The Google Client Secret stays only in Supabase provider
configuration; never put it in Vite variables, source control, or chat.

## Required next implementation steps

1. Add and lock `@supabase/supabase-js` using the repository's Bun version; do not
   hand-edit the lockfile package graph.
2. Add a browser Supabase client configured only with
   `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. A legacy anon key
   is acceptable for compatibility. Never expose a service-role/secret key in
   Vite variables.
3. Implement Supabase session restoration and `onAuthStateChange`, Google OAuth
   via `signInWithOAuth`, and sign-out behind the existing provider-neutral
   auth contract. Keep Firebase as the default provider until backend token
   verification is ready.
4. Change the backend to verify Supabase access tokens before enabling the
   Supabase frontend provider. Do not trust client-supplied user IDs, workspace
   IDs, roles, or user-editable metadata for authorization.
5. Route authenticated repositories to the intended Supabase/API implementation.
   Do not silently fall back to Firestore or demo data after an authenticated
   request fails.
6. Add tests for session restoration, OAuth return handling, expired tokens,
   sign-out, user switching, and backend Supabase token verification.
7. Only remove Firebase Auth/Firestore after repository-wide reference checks
   and CI demonstrate that no production path still depends on them.

## Current safety boundary

- Firebase remains active; this PR does not alter existing sign-in behavior.
- Firestore remains in place for the legacy authenticated data path.
- No Supabase schema, RLS policy, RPC, user, or production resource is changed.
- No deployment or production configuration is changed.
- No Google OAuth client secret is required in source code or in a chat message.

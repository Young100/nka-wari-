# Phase 1A — Frontend and API authentication inventory

**Branch:** `work/supabase-auth-cutover-plan`  
**Parent plan:** `docs/architecture/phase-1-supabase-auth-cutover-plan.md`  
**Nature:** static read-only source audit. No application code or hosted configuration changed.

## 1. Current authentication provider contract

`src/context/AuthContext.tsx` exposes a Firebase-specific `User` and these methods/states:

- `user`, `loading`, `authReady`, `authError`
- `signInWithGoogle()`
- `logout()`
- `getIdToken()`

The provider subscribes to Firebase `onAuthStateChanged`, signs in with `signInWithPopup`, signs out with Firebase Auth, and obtains Firebase ID tokens from `currentUser.getIdToken()`.

`src/App.tsx` wraps the complete application in `AuthProvider`, then `WorkspaceProvider`. The authentication provider can therefore be replaced centrally without changing the top-level routing composition.

## 2. UI and user experience

The login route in `src/routes/AppRouter.tsx` currently offers exactly:
- Google sign-in;
- continue in local demo mode.

The page explicitly says Google is connected through Firebase Auth. No email/password form or password-reset flow was found in this inspected route. The replacement should preserve Google OAuth and demo mode; it must not add a new credential flow as an accidental side effect.

The Supabase Google OAuth callback must return to the app's configured callback URL and preserve the intended post-login route. Provider enablement and redirect allow-list are hosted Auth configuration prerequisites, not code-only tasks.

## 3. Auth-dependent workspace controller

`src/hooks/useWorkspaceController.ts` is the main integration point:

- consumes `user`, auth readiness/loading, Google sign-in, logout and token retrieval from `useAuth()`;
- derives `dataSourceMode` from whether a user exists;
- creates repositories with `user.uid`, email, display name and `getIdToken`;
- uses the UID as the owner key for persisted transfer-intent recovery;
- resets workspace state and clears old user's transfer intents when identity changes;
- exposes login/logout actions and pending/error states to the workspace context.

Migration contract:
- replace Firebase's `uid` with a canonical `user.id` Supabase UUID;
- use the same stable UUID as the transfer-intent owner key;
- use `session.access_token` (or `supabase.auth.getSession()`) for Bearer tokens;
- preserve identity-change cleanup, race protection, demo-mode separation and all current loading/error states;
- never use email as an identity key.

A dedicated app-owned `AppUser` adapter is recommended so the rest of the UI does not depend on Firebase or Supabase SDK user types. Minimum UI fields currently observed are `id`, `email`, and `displayName` (map from Supabase `user.id`, `user.email`, and safe metadata such as `user_metadata.full_name`/name).

## 4. Repository selection is an independent cutover concern

`src/services/data-source.service.ts` currently has three modes:
- demo repositories for unauthenticated demo sessions;
- Firestore repositories when a Firebase user and configured Firestore exist;
- Express-backed repositories otherwise.

After Firebase is removed, the authenticated branch must always choose an explicitly supported authenticated adapter. A failed API call must remain an error; it must not fall back to demo or Firestore.

The existing Express repositories still target legacy Drizzle tables. They are not automatically compatible with the current Supabase live schema. Do not label this as a completed Supabase data migration merely because Supabase Auth supplies the JWT.

## 5. Express API boundary

Root `server.ts` mounts:
- `/api/spaces` → `spacesRouter`;
- `/api/ledger` → `ledgerRouter`;
- `/api/ai` → `aiRouter`;
- `/api/health` → health response.

Spaces and ledger routers apply `requireAuth` at router level. The middleware currently uses Firebase Admin `verifyIdToken` and types `req.user` as Firebase `DecodedIdToken`.

The AI router currently has no auth middleware. It accepts message, model, role key, context summary and bounded history, then calls Gemini with a server-side API key. Since context may contain financial workspace summaries and the endpoint can consume paid Gemini quota, its public/authenticated/rate-limited policy must be decided and implemented as a separate explicit security item. Do not silently alter its access behavior in the auth refactor.

## 6. Legacy user row bridge

The spaces and ledger routes call `resolveDbUserFromRequest`. This reads `req.user.uid`, inserts/upserts legacy Drizzle `users` with that external key, and uses the returned serial integer `users.id` for existing foreign keys.

For the transitional Express path only:
- the verified Supabase `user.id` UUID may occupy the existing text `users.uid` column;
- legacy integer `users.id` remains a surrogate until those routes are migrated;
- email may be updated as profile contact data but must never identify or merge users;
- do not fabricate an email address as `<uid>@nkawari.local` for Supabase Auth users with no email; schema and service assumptions need explicit handling;
- no second profile/workspace provisioning path is allowed: the Supabase Auth trigger owns `user_profiles` and personal workspace creation.

This bridge must have an explicit retirement plan when spaces and ledger are moved to the live Supabase schema.

## 7. Configuration and dependency status

Current `package.json` includes `firebase` and `firebase-admin`, but no `@supabase/supabase-js` dependency. Browser Firebase configuration is loaded from `firebase-applet-config.json` or `VITE_FIREBASE_*`. Server Firebase Admin resolves project ID from Firebase/Google environment variables and the applet config.

Before editing dependencies:
- inspect the repository's lockfile/package manager and CI install commands;
- pin a compatible `@supabase/supabase-js` version and update the matching lockfile;
- validate only public URL/publishable key in the browser;
- use a trusted server-side Auth verification path for Express;
- never expose service-role credentials to the browser.

## 8. Phase 1A exit status

Completed findings:
- central Auth provider and top-level provider composition;
- current Google-only sign-in plus demo UX;
- main workspace controller auth dependencies and UID persistence key;
- Firestore/API repository routing;
- root API mounts and current auth middleware;
- legacy numeric user surrogate bridge;
- unprotected AI route identified as a separate security decision.

Remaining before implementation:
1. inspect all direct imports/usages of Firebase types and SDK across the repository (not only central provider);
2. identify the lockfile/package manager and CI application checks;
3. inspect Supabase Auth provider settings and redirect allow-list read-only, then request user configuration only if missing;
4. settle the Express persistence transition boundary and the AI route access policy;
5. implement the Supabase client/context and token verification in isolated, testable commits.

No secrets were requested or read. No production data, hosted Auth settings, hosted schema, or Firebase resources were changed.


## 9. Package manager and CI detail

The repository uses Bun: `bun.lock` is present; npm, pnpm and Yarn lockfiles are absent. Dependency changes must update `package.json` and `bun.lock` together, using a Bun version compatible with the lockfile's `lockfileVersion: 2`. Do not hand-edit dependency resolution records.

The existing CI workflows verified in the migration work are focused on PostgreSQL/Supabase replay and SQL/RPC checks. The documentation-only commit did not produce a workflow run, so no application build/typecheck result is claimed for this branch. Before the first auth code commit, add or confirm an application CI job that runs:
- `bun install --frozen-lockfile`;
- `bun run lint` (TypeScript no-emit);
- `bun run build`;
- targeted auth/middleware tests and the existing Supabase migration/JWT suites.

This is a release prerequisite: a green database-only workflow is not a substitute for a green frontend/Express build.

# Supabase Auth user provisioning

## Status

Design review only. This file is **not** an executable migration and has not
been applied to the hosted Supabase project. The repository currently has no
`supabase/migrations/` directory on this branch. Generate the eventual
migration filename with `supabase migration new auth_user_provisioning`
using the Supabase CLI, then move the reviewed SQL below into that file.

## Verified live-schema contract

Read-only inspection of project `mpsbzyiewkfanjmisogt` on 2026-12-20
confirmed:

- `public.user_profiles(id, display_name, avatar_path, locale, timezone,
  created_at, updated_at)`; `id` references `auth.users(id)` with
  `ON DELETE CASCADE`. There is no email column.
- `public.workspaces` has `id`, `type`, `owner_user_id`, `name`,
  `status`, timestamps. `type` is restricted to `personal` or
  `business`.
- Partial unique index `workspaces_one_personal_per_owner` already enforces
  one personal workspace per owner.
- `public.workspace_members` has a composite primary key on
  `(workspace_id, user_id)`.
- Existing trigger
  `workspaces_add_owner_membership` calls
  `app_private.add_workspace_owner_membership()`, which inserts the owner
  membership with role `owner` and status `active`.
- There is no existing trigger on `auth.users` to provision profiles and
  personal workspaces.

## Proposed migration SQL

The migration is deliberately additive. It does not backfill existing Auth
users, alter existing profiles/workspaces, create business workspaces,
financial accounts, or transactions.

```sql
create or replace function app_private.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_display_name text;
begin
  v_display_name := nullif(
    left(
      btrim(
        coalesce(
          new.raw_user_meta_data ->> 'full_name',
          new.raw_user_meta_data ->> 'name',
          ''
        )
      ),
      120
    ),
    ''
  );

  insert into public.user_profiles (id, display_name)
  values (new.id, v_display_name);

  insert into public.workspaces (type, owner_user_id, name)
  values (
    'personal',
    new.id,
    coalesce(v_display_name, 'Espace personnel')
  );

  -- The existing workspaces_add_owner_membership trigger creates the
  -- owner's active membership. Do not insert a second membership here.
  return new;
end;
$function$;

revoke all on function app_private.handle_new_auth_user()
  from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row
  execute function app_private.handle_new_auth_user();
```

## Security and behavior

- The Auth UUID is the sole profile and workspace owner identity.
- User metadata is used only for a bounded display name. It is never used for
  roles, workspace IDs, permissions, or authorization.
- Email remains in the verified Auth user/session; it is not copied into
  `user_profiles`.
- The trigger function is `SECURITY DEFINER` because signup runs through the
  Auth service and must create rows protected by application RLS. Its
  `search_path` is empty and every application object is schema-qualified.
- The function intentionally does not swallow errors or use
  `ON CONFLICT DO NOTHING`: a partial onboarding state must not be silently
  accepted. PostgreSQL runs the trigger in the same transaction as the Auth
  user insert, so a provisioning failure rolls back signup.
- The existing partial unique index protects against duplicate personal
  workspaces; the existing workspace trigger creates exactly one owner
  membership.

## Required validation before applying anywhere

Run on a disposable local Supabase instance first, not production:

1. New Auth user with `full_name` creates one profile, one personal workspace,
   and one active owner membership.
2. User with only `name` metadata receives that display name.
3. Missing, blank, or whitespace-only name uses `Espace personnel` for the
   workspace and leaves profile display name null.
4. A name longer than 120 characters is truncated to 120 characters.
5. No business workspace, financial account, or transaction is created.
6. A second personal workspace for the same owner is rejected by the existing
   unique index.
7. A forced provisioning error rolls back the Auth user insert and all
   provisioning rows.
8. Existing Auth users are not backfilled or modified by this migration.
9. Verify function ownership, trigger attachment, RLS policies, and
   `app_private` execute grants after applying locally.

Only after local validation and review should the migration be considered for
a staging environment. Do not apply it to the hosted project as part of this
PR.

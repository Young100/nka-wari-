-- CI ONLY: seed valid business entities for PostgREST/JWT integration tests.
-- The actor is created by GoTrue in the ephemeral Supabase stack. Its personal
-- workspace is provisioned by the Auth trigger before this fixture runs.

\set ON_ERROR_STOP on

-- Run account guards with the synthetic actor identity, just as PostgREST
-- does after validating the user's JWT. Keep the fixture privileged for setup.
select set_config('request.jwt.claim.sub', :'actor_id', false);

insert into public.workspaces(id,type,owner_user_id,name,status)
values (
  :'business_workspace_id'::uuid,
  'business',
  :'actor_id'::uuid,
  'PostgREST business fixture',
  'active'
);

insert into public.business_activities(id,workspace_id,name,created_by)
values (
  :'activity_id'::uuid,
  :'business_workspace_id'::uuid,
  'PostgREST API fixture',
  :'actor_id'::uuid
);

insert into public.financial_accounts(
  id,workspace_id,workspace_type,activity_id,name,account_type,currency,created_by
)
select
  :'personal_account_id'::uuid,
  w.id,
  'personal',
  null,
  'PostgREST personal cash',
  'cash',
  'XOF',
  :'actor_id'::uuid
from public.workspaces w
where w.owner_user_id=:'actor_id'::uuid and w.type='personal' and w.status='active';

insert into public.financial_accounts(
  id,workspace_id,workspace_type,activity_id,name,account_type,currency,created_by
)
values (
  :'business_account_id'::uuid,
  :'business_workspace_id'::uuid,
  'business',
  :'activity_id'::uuid,
  'PostgREST business cash',
  'cash',
  'XOF',
  :'actor_id'::uuid
);

insert into public.transactions(
  id,workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,
  financial_account_id,description,created_by
)
select
  :'personal_opening_id'::uuid,w.id,'personal',null,'opening_balance','draft',50000,'XOF',
  :'personal_account_id'::uuid,'PostgREST personal opening balance',:'actor_id'::uuid
from public.workspaces w
where w.owner_user_id=:'actor_id'::uuid and w.type='personal' and w.status='active';

insert into public.transactions(
  id,workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,
  financial_account_id,description,created_by
)
values
(
  :'business_opening_id'::uuid,:'business_workspace_id'::uuid,'business',:'activity_id'::uuid,
  'opening_balance','draft',50000,'XOF',:'business_account_id'::uuid,
  'PostgREST business opening balance',:'actor_id'::uuid
),
(
  :'ordinary_transaction_id'::uuid,
  (select id from public.workspaces where owner_user_id=:'actor_id'::uuid and type='personal' and status='active'),
  'personal',null,'income','draft',250,'XOF',:'personal_account_id'::uuid,
  'PostgREST ordinary transaction',:'actor_id'::uuid
),
(
  :'concurrent_transaction_a_id'::uuid,
  (select id from public.workspaces where owner_user_id=:'actor_id'::uuid and type='personal' and status='active'),
  'personal',null,'income','draft',25,'XOF',:'personal_account_id'::uuid,
  'PostgREST concurrent income A',:'actor_id'::uuid
),
(
  :'concurrent_transaction_b_id'::uuid,
  (select id from public.workspaces where owner_user_id=:'actor_id'::uuid and type='personal' and status='active'),
  'personal',null,'income','draft',35,'XOF',:'personal_account_id'::uuid,
  'PostgREST concurrent income B',:'actor_id'::uuid
);

reset request.jwt.claim.sub;

insert into auth.users(id) values ('10000000-0000-0000-0000-000000000001');
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',false);

do $business_creation_test$
declare
 first_result jsonb;
 replay_result jsonb;
 second_result jsonb;
 v_workspace_id uuid;
 v_activity_id uuid;
begin
 first_result := public.create_business_workspace(
  '20000000-0000-0000-0000-000000000001',
  'Atelier test', 'Entreprise Individuelle', 'IFU-TEST', 'RCCM-TEST',
  'Fabrication de meubles', 'Artisanat & métiers'
 );
 v_workspace_id := (first_result->>'id')::uuid;
 v_activity_id := (first_result->'activities'->0->>'id')::uuid;

 if first_result->>'name' <> 'Atelier test'
  or first_result->>'legalForm' <> 'Entreprise Individuelle'
  or first_result->>'ifuNumber' <> 'IFU-TEST'
  or first_result->>'rccmNumber' <> 'RCCM-TEST'
  or first_result->'activities'->0->>'sector' <> 'Artisanat & métiers' then
  raise exception 'Business workspace response did not preserve submitted fields';
 end if;

 if (select count(*) from public.workspace_members wm
   where wm.workspace_id=v_workspace_id and wm.user_id=auth.uid()
    and role='owner' and status='active') <> 1 then
  raise exception 'Owner membership trigger did not provision the business owner';
 end if;
 if (select count(*) from public.business_activities where id=v_activity_id
   and workspace_id=v_workspace_id and code='ACT-01') <> 1 then
  raise exception 'Initial business activity was not created correctly';
 end if;
 if (select count(*) from public.financial_accounts where workspace_id=v_workspace_id
   and activity_id=v_activity_id and account_type='cash' and currency='XOF') <> 1 then
  raise exception 'Initial XOF cash account was not created';
 end if;

 replay_result := public.create_business_workspace(
  '20000000-0000-0000-0000-000000000001',
  'Atelier test', 'Entreprise Individuelle', 'IFU-TEST', 'RCCM-TEST',
  'Fabrication de meubles', 'Artisanat & métiers'
 );
 if replay_result->>'id' <> first_result->>'id' then
  raise exception 'Repeated request must return the original workspace';
 end if;
 if (select count(*) from public.workspaces where owner_user_id=auth.uid()) <> 1 then
  raise exception 'Idempotent replay created a duplicate workspace';
 end if;

 second_result := public.create_business_workspace(
  '30000000-0000-0000-0000-000000000001',
  'Deuxième activité', 'SARL', null, null,
  'Vente de matériel', 'Commerce & distribution'
 );
 if second_result->>'id' = first_result->>'id' then
  raise exception 'A distinct request id must allow another business workspace';
 end if;
 if (select count(*) from public.workspaces where owner_user_id=auth.uid() and type='business') <> 2 then
  raise exception 'Second business workspace was not created';
 end if;
end;
$business_creation_test$;

do $business_creation_security$
begin
 if not has_function_privilege('authenticated',
  'public.create_business_workspace(uuid,text,text,text,text,text,text)','EXECUTE') then
  raise exception 'Authenticated must be able to execute business creation RPC';
 end if;
 if has_function_privilege('anon',
  'public.create_business_workspace(uuid,text,text,text,text,text,text)','EXECUTE') then
  raise exception 'Anonymous must not execute business creation RPC';
 end if;
end;
$business_creation_security$;

select 'business workspace creation SQL integration tests passed' as result;

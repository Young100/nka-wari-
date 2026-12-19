-- CI ONLY: smoke tests for live reference foundation draft.
\set ON_ERROR_STOP on

-- ACT starts at 01; custom codes remain available and reserve their namespace.
insert into public.business_activities(id,workspace_id,name)
values ('21000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Activité automatique 1');

insert into public.business_activities(workspace_id,name,code)
values ('20000000-0000-4000-8000-000000000001','Activité personnalisée','act-sol');

insert into public.business_activities(workspace_id,name,code)
values ('20000000-0000-4000-8000-000000000001','Code manuel séquentiel','ACT-03');

insert into public.business_activities(workspace_id,name)
values ('20000000-0000-4000-8000-000000000001','Activité automatique 2');

insert into public.business_activities(workspace_id,name)
values ('20000000-0000-4000-8000-000000000001','Activité automatique 4');

do $assert_activities$
begin
  if (select code from public.business_activities where id='21000000-0000-4000-8000-000000000001')
     is distinct from 'ACT-01' then
    raise exception 'First activity should receive ACT-01';
  end if;
  if not exists(select 1 from public.business_activities where name='Activité personnalisée' and code='ACT-SOL') then
    raise exception 'Manual activity code was not normalized';
  end if;
  if not exists(select 1 from public.business_activities where name='Activité automatique 2' and code='ACT-02') then
    raise exception 'Automatic ACT-02 allocation failed';
  end if;
  if not exists(select 1 from public.business_activities where name='Activité automatique 4' and code='ACT-04') then
    raise exception 'Automatic ACT allocator did not skip manual ACT-03';
  end if;
end;
$assert_activities$;

-- Duplicate manual code is rejected.
do $assert_duplicate_manual_code$
begin
  begin
    insert into public.business_activities(workspace_id,name,code)
    values ('20000000-0000-4000-8000-000000000001','Code dupliqué','ACT-SOL');
    raise exception 'Expected duplicate manual activity code rejection';
  exception when unique_violation then null;
  end;
end;
$assert_duplicate_manual_code$;

-- Activity codes cannot occupy financial document reference namespaces.
do $assert_reserved_prefix$
begin
  begin
    insert into public.business_activities(workspace_id,name,code)
    values ('20000000-0000-4000-8000-000000000001','Code réservé','NW-2026-000001');
    raise exception 'Expected reserved financial prefix rejection';
  exception when check_violation then null;
  end;
end;
$assert_reserved_prefix$;

-- NW sequence is per workspace and UTC year.
insert into public.transactions(id,workspace_id,transaction_type,transaction_date)
values
 ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','income','2025-02-01T10:00:00Z'),
 ('30000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','expense','2025-02-02T10:00:00Z');

-- Same-workspace transfer and interspace parent share one TRF counter
-- in the source workspace/year.
insert into public.transactions(id,workspace_id,transaction_type,transaction_date)
values ('30000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000001','transfer','2025-02-03T10:00:00Z');

insert into public.interspace_transfers(id,source_workspace_id,created_at)
values ('40000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','2025-02-04T10:00:00Z');

-- A caller-supplied reference is ignored and replaced by the server allocator.
insert into public.transactions(id,workspace_id,transaction_type,transaction_date,reference)
values ('50000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','income','2026-05-01T12:00:00Z','FORGED');

insert into public.transactions(workspace_id,transaction_type,transaction_date)
values ('20000000-0000-4000-8000-000000000001','transfer','2026-05-02T12:00:00Z');

insert into public.interspace_transfers(source_workspace_id,created_at)
values ('20000000-0000-4000-8000-000000000001','2026-05-03T12:00:00Z');

-- 00:30 at UTC+01 is still the previous UTC calendar year.
insert into public.transactions(id,workspace_id,transaction_type,transaction_date)
values ('50000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','income','2026-01-01T00:30:00+01:00');

-- Same year in another workspace starts at sequence 1 independently.
insert into public.transactions(id,workspace_id,transaction_type,transaction_date)
values ('50000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000002','income','2026-05-01T12:00:00Z');

do $assert_references$
declare
  ref text;
  tx_id uuid := '50000000-0000-4000-8000-000000000001';
begin
  if (select reference from public.transactions where id='30000000-0000-4000-8000-000000000001')
     is distinct from 'NW-2025-000001' then
    raise exception 'First NW reference incorrect';
  end if;
  if (select reference from public.transactions where id='30000000-0000-4000-8000-000000000002')
     is distinct from 'NW-2025-000002' then
    raise exception 'Second NW reference incorrect';
  end if;
  if (select reference from public.transactions where id='30000000-0000-4000-8000-000000000003')
     is distinct from 'TRF-2025-000001' then
    raise exception 'Internal transfer TRF reference incorrect';
  end if;
  if (select reference from public.interspace_transfers where id='40000000-0000-4000-8000-000000000001')
     is distinct from 'TRF-2025-000002' then
    raise exception 'Interspace transfer should share the TRF counter';
  end if;

  select reference into ref from public.transactions where id=tx_id;
  if ref is distinct from 'NW-2026-000001' then
    raise exception 'Transaction reference should be generated by trigger, got %', ref;
  end if;
  if (select reference from public.transactions where transaction_type='transfer' and transaction_date='2026-05-02T12:00:00Z')
     is distinct from 'TRF-2026-000001' then
    raise exception 'Internal transfer should receive TRF reference';
  end if;
  if (select reference from public.interspace_transfers where created_at='2026-05-03T12:00:00Z')
     is distinct from 'TRF-2026-000002' then
    raise exception 'Interspace transfer should share TRF counter';
  end if;
  if (select reference from public.transactions where id='50000000-0000-4000-8000-000000000002')
     is distinct from 'NW-2025-000003' then
    raise exception 'Transaction year must be derived from UTC, not local offset';
  end if;
  if (select reference from public.transactions where id='50000000-0000-4000-8000-000000000003')
     is distinct from 'NW-2026-000001' then
    raise exception 'Document counters must be isolated by workspace';
  end if;
  if app_private.allocate_document_reference(
    '20000000-0000-4000-8000-000000000001','NW',2026,'transaction',tx_id
  ) is distinct from ref then
    raise exception 'Allocation for same resource was not idempotent';
  end if;
end;
$assert_references$;

-- Reference and code identity cannot be changed after creation.
do $assert_immutable$
begin
  begin
    update public.transactions set reference='NW-2026-999999'
    where reference='NW-2026-000001';
    raise exception 'Expected immutable transaction reference guard';
  exception when sqlstate '55000' then null;
  end;

  begin
    update public.business_activities set code='ACT-99'
    where name='Activité automatique 2';
    raise exception 'Expected immutable activity code guard';
  exception when sqlstate '55000' then null;
  end;
end;
$assert_immutable$;

-- Private tables and functions are not directly accessible to client roles.
do $assert_acl$
begin
  if pg_catalog.has_table_privilege('authenticated','app_private.document_counters','SELECT')
     or pg_catalog.has_table_privilege('anon','app_private.document_counters','SELECT')
     or pg_catalog.has_table_privilege('service_role','app_private.document_counters','SELECT')
     or pg_catalog.has_table_privilege('authenticated','app_private.document_reference_registry','SELECT')
     or pg_catalog.has_table_privilege('anon','app_private.document_reference_registry','SELECT')
     or pg_catalog.has_table_privilege('service_role','app_private.document_reference_registry','SELECT') then
    raise exception 'Private reference tables leaked table privileges';
  end if;

  if pg_catalog.has_function_privilege(
    'authenticated','app_private.allocate_document_reference(uuid,text,integer,text,uuid)','EXECUTE'
  ) or pg_catalog.has_function_privilege(
    'anon','app_private.allocate_document_reference(uuid,text,integer,text,uuid)','EXECUTE'
  ) or pg_catalog.has_function_privilege(
    'service_role','app_private.allocate_document_reference(uuid,text,integer,text,uuid)','EXECUTE'
  ) then
    raise exception 'Allocator function is executable by a client role';
  end if;

  if pg_catalog.has_function_privilege(
    'authenticated','app_private.assign_business_activity_code()','EXECUTE'
  ) or pg_catalog.has_function_privilege(
    'authenticated','app_private.assign_transaction_reference()','EXECUTE'
  ) or pg_catalog.has_function_privilege(
    'authenticated','app_private.assign_interspace_transfer_reference()','EXECUTE'
  ) then
    raise exception 'A trigger wrapper is directly executable by authenticated';
  end if;
end;
$assert_acl$;

select 'live reference foundation smoke tests passed' as result;

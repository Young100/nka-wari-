insert into auth.users(id) values
 ('10000000-0000-0000-0000-000000000001'),
 ('10000000-0000-0000-0000-000000000002');

insert into public.workspaces(id,type,owner_user_id) values
 ('20000000-0000-0000-0000-000000000001','personal','10000000-0000-0000-0000-000000000001'),
 ('20000000-0000-0000-0000-000000000002','business','10000000-0000-0000-0000-000000000001'),
 ('20000000-0000-0000-0000-000000000003','personal','10000000-0000-0000-0000-000000000002');
insert into public.workspace_members(workspace_id,user_id,role,status) values
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','owner','active'),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','owner','active'),
 ('20000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000002','owner','active');
insert into public.financial_accounts(id,workspace_id,workspace_type,name,currency) values
 ('30000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','personal','Compte personnel','XOF'),
 ('30000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002','business','Compte professionnel','XOF');

set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',false);

insert into public.personal_budgets(workspace_id,name,category,allocated,currency,period,period_start,period_kind,alert_thresholds)
values ('20000000-0000-0000-0000-000000000001','Courses','Alimentation',50000,'XOF','Décembre 2026','2026-12-01','Mois',array['50','80','100','OVER']);

do $personal_scope_test$
begin
  if (select count(*) from public.personal_budgets) <> 1 then
    raise exception 'Authenticated user cannot read their personal budget';
  end if;
  begin
    insert into public.personal_budgets(workspace_id,category,allocated,currency,period,period_start,period_kind)
    values ('20000000-0000-0000-0000-000000000002','Business',10000,'XOF','Décembre 2026','2026-12-01','Mois');
    raise exception 'Business workspace accepted a personal budget';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.personal_budgets(workspace_id,category,allocated,currency,period,period_start,period_kind)
    values ('20000000-0000-0000-0000-000000000003','Other user',10000,'XOF','Décembre 2026','2026-12-01','Mois');
    raise exception 'Cross-user workspace accepted a personal budget';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.personal_budgets(workspace_id,category,allocated,currency,period,period_start,period_kind)
    values ('20000000-0000-0000-0000-000000000001','Invalid precision',100.25,'XOF','Décembre 2026','2026-12-01','Mois');
    raise exception 'XOF budget accepted decimal amount';
  exception when check_violation then null;
  end;
end;
$personal_scope_test$;

insert into public.personal_savings_goals(workspace_id,title,mode,target_amount,current_amount,currency,target_date)
values ('20000000-0000-0000-0000-000000000001','Fonds d’urgence','VIRTUAL_ENVELOPE',100000,0,'XOF','2027-06-30');

do $savings_idempotency_test$
declare
  v_goal_id uuid;
  first_contribution public.personal_savings_contributions;
  replay_contribution public.personal_savings_contributions;
begin
  select id into v_goal_id from public.personal_savings_goals where title='Fonds d’urgence';
  first_contribution := public.add_personal_savings_contribution(
    v_goal_id, 25000, 'Premier versement', '40000000-0000-0000-0000-000000000001'
  );
  replay_contribution := public.add_personal_savings_contribution(
    v_goal_id, 25000, 'Premier versement', '40000000-0000-0000-0000-000000000001'
  );
  if first_contribution.id <> replay_contribution.id then
    raise exception 'Idempotent replay did not return the original contribution';
  end if;
  if (select current_amount from public.personal_savings_goals where personal_savings_goals.id=v_goal_id) <> 25000 then
    raise exception 'Savings goal amount was not updated exactly once';
  end if;
  if (select count(*) from public.personal_savings_contributions where personal_savings_contributions.goal_id=v_goal_id) <> 1 then
    raise exception 'Idempotent replay created a duplicate contribution';
  end if;
  begin
    perform public.add_personal_savings_contribution(
      v_goal_id, 30000, 'Different payload', '40000000-0000-0000-0000-000000000001'
    );
    raise exception 'Idempotency key accepted a different contribution payload';
  exception when unique_violation then null;
  end;
  if (select current_amount from public.personal_savings_goals where id=v_goal_id) <> 25000 then
    raise exception 'Idempotency conflict changed the savings total';
  end if;
end;
$savings_idempotency_test$;


do $savings_mode_update_test$
declare goal_id uuid;
begin
  select id into goal_id from public.personal_savings_goals where title='Fonds d’urgence';
  update public.personal_savings_goals
  set mode='LINKED_ACCOUNT',
      linked_account_id='30000000-0000-0000-0000-000000000001',
      linked_account_name='Compte personnel',
      current_amount=0,
      updated_at=now()
  where id=goal_id;
  if not found then raise exception 'Authenticated could not switch savings mode'; end if;
  if (select mode from public.personal_savings_goals where id=goal_id) <> 'LINKED_ACCOUNT' then
    raise exception 'Savings mode update did not persist';
  end if;
end;
$savings_mode_update_test$;

insert into public.personal_savings_goals(
 workspace_id,title,mode,linked_account_id,linked_account_name,target_amount,current_amount,currency,target_date
) values (
 '20000000-0000-0000-0000-000000000001','Compte associé','LINKED_ACCOUNT',
 '30000000-0000-0000-0000-000000000001','Compte personnel',200000,0,'XOF','2027-06-30'
);

do $linked_account_scope_test$
declare linked_goal_id uuid;
begin
  begin
    insert into public.personal_savings_goals(
      workspace_id,title,mode,linked_account_id,target_amount,current_amount,currency,target_date
    ) values (
      '20000000-0000-0000-0000-000000000001','Compte professionnel','LINKED_ACCOUNT',
      '30000000-0000-0000-0000-000000000002',200000,0,'XOF','2027-06-30'
    );
    raise exception 'Business account was linked to a personal savings goal';
  exception when foreign_key_violation then null;
  end;
  select id into linked_goal_id from public.personal_savings_goals where title='Compte associé';
  begin
    perform public.add_personal_savings_contribution(linked_goal_id, 1000, 'Doit être refusé',
      '40000000-0000-0000-0000-000000000002');
    raise exception 'Manual contribution was accepted on linked account goal';
  exception when object_not_in_prerequisite_state then null;
  end;
end;
$linked_account_scope_test$;

reset role;
do $rpc_grants_test$
begin
  if not has_function_privilege('authenticated',
    'public.add_personal_savings_contribution(uuid,numeric,text,uuid)','EXECUTE') then
    raise exception 'Authenticated cannot execute idempotent savings RPC';
  end if;
  if has_function_privilege('anon',
    'public.add_personal_savings_contribution(uuid,numeric,text,uuid)','EXECUTE') then
    raise exception 'Anonymous can execute savings RPC';
  end if;
  if has_function_privilege('authenticated',
    'public.apply_personal_savings_contribution()','EXECUTE')
    or has_function_privilege('authenticated',
    'public.enforce_personal_savings_linked_account()','EXECUTE') then
    raise exception 'Trigger-only functions must not be callable by API roles';
  end if;
  if has_table_privilege('anon','public.personal_budgets','SELECT')
    or has_table_privilege('service_role','public.personal_budgets','SELECT')
    or has_table_privilege('authenticated','public.personal_budgets','UPDATE,DELETE,TRUNCATE')
    or has_table_privilege('authenticated','public.personal_savings_goals','DELETE,TRUNCATE')
    or has_table_privilege('authenticated','public.personal_savings_contributions','UPDATE,DELETE,TRUNCATE')
    or not has_column_privilege('authenticated','public.personal_savings_goals','mode','UPDATE')
    or has_column_privilege('authenticated','public.personal_savings_goals','title','UPDATE') then
    raise exception 'Personal tables have excessive or missing column grants';
  end if;
end;
$rpc_grants_test$;

select 'personal budgets and savings migration tests passed' as result;

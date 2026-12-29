select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',false);
insert into auth.users(id) values ('10000000-0000-0000-0000-000000000001');
insert into public.workspaces(id,type,status) values ('20000000-0000-0000-0000-000000000001','business','active');
insert into public.business_activities(id,workspace_id,status) values ('30000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','active');
insert into public.financial_accounts(id,workspace_id,workspace_type,activity_id,currency,status)
values ('40000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','business','30000000-0000-0000-0000-000000000001','XOF','active');

insert into public.transactions(workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,financial_account_id,created_by)
values ('20000000-0000-0000-0000-000000000001','business','30000000-0000-0000-0000-000000000001','opening_balance','validated',100000,'XOF','40000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001');
insert into public.transaction_entries(transaction_id,financial_account_id,amount,currency,entry_role)
select id,financial_account_id,100000,currency,'opening_balance' from public.transactions
where transaction_type='opening_balance';

do $expense_test$
declare created jsonb; v_expense_id uuid; v_supplier_id uuid; result jsonb; available numeric;
begin
 created:=public.create_business_expense(
  '20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',
  'Achat test','Fournisseur test','Achats','BANK_TRANSFER',70000,'XOF','committed',
  '40000000-0000-0000-0000-000000000001',null,'50000000-0000-0000-0000-000000000001',null);
 v_expense_id:=(created->>'expense_id')::uuid;
 select supplier_id into v_supplier_id from public.business_expenses where id=v_expense_id;
 if not exists(select 1 from public.business_expenses e
  join public.business_suppliers s on s.id=e.supplier_id and s.workspace_id=e.workspace_id
  where e.id=v_expense_id and s.name='Fournisseur test'
   and s.normalized_name='fournisseur test') then
  raise exception 'Expense must reference its canonical workspace supplier';
 end if;
 select available_balance into available from public.account_available_balances
 where financial_account_id='40000000-0000-0000-0000-000000000001';
 if available<>30000 then raise exception 'Expected 30000 available after reservation, got %',available; end if;

 begin
  insert into public.transactions(workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,financial_account_id,created_by)
  values ('20000000-0000-0000-0000-000000000001','business','30000000-0000-0000-0000-000000000001','transfer','draft',40000,'XOF','40000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001')
  returning id into v_expense_id;
  perform app_private.validate_transaction(v_expense_id);
  raise exception 'Expected transfer to fail against reserved expense funds';
 exception when check_violation then null;
 end;

 begin
  insert into public.transactions(workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,financial_account_id,created_by)
  values ('20000000-0000-0000-0000-000000000001','business','30000000-0000-0000-0000-000000000001','expense','draft',40000,'XOF','40000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001')
  returning id into v_expense_id;
  perform app_private.validate_transaction(v_expense_id);
  raise exception 'Expected a manual expense to preserve funds reserved for an engaged expense';
 exception when check_violation then null;
 end;

 insert into public.transactions(workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,financial_account_id,created_by)
 values ('20000000-0000-0000-0000-000000000001','business','30000000-0000-0000-0000-000000000001','transfer','draft',20000,'XOF','40000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001')
 returning id into v_expense_id;
 perform app_private.validate_transaction(v_expense_id);

 begin
  insert into public.interspace_transfers(source_account_id,source_amount,fee_amount,status,expires_at)
  values ('40000000-0000-0000-0000-000000000001',15000,0,'pending_acceptance',now()+interval '1 day');
  raise exception 'Expected interspace transfer to fail against reserved expense funds';
 exception when check_violation then null;
 end;

 insert into public.interspace_transfers(source_account_id,source_amount,fee_amount,status,expires_at)
 values ('40000000-0000-0000-0000-000000000001',5000,0,'pending_acceptance',now()+interval '1 day');

 -- Recover the expense id after reusing the local variable for transfer rows.
 select id into v_expense_id from public.business_expenses where id=(created->>'expense_id')::uuid;
 result:=public.pay_business_expense(v_expense_id,'40000000-0000-0000-0000-000000000001',20000,'60000000-0000-0000-0000-000000000001');
 if result->>'status'<>'committed' or (result->>'remaining_amount')::numeric<>50000 then
  raise exception 'Partial payment did not retain the remaining commitment: %',result;
 end if;
 if not exists(select 1 from public.business_expenses
  where id=v_expense_id and category='Achats' and channel='BANK_TRANSFER') then
  raise exception 'Expense record did not preserve its category and channel';
 end if;
 if not exists(select 1 from public.transactions
  where id=(result->>'transaction_id')::uuid
   and description='Dépense professionnelle — Achat test'
   and category='Achats' and channel='BANK_TRANSFER') then
  raise exception 'Ledger transaction did not preserve expense reference and metadata';
 end if;
 result:=public.pay_business_expense(v_expense_id,'40000000-0000-0000-0000-000000000001',50000,'60000000-0000-0000-0000-000000000002');
 if result->>'status'<>'paid' or (result->>'remaining_amount')::numeric<>0 then
  raise exception 'Final payment did not settle expense: %',result;
 end if;
 result:=public.pay_business_expense(v_expense_id,'40000000-0000-0000-0000-000000000001',50000,'60000000-0000-0000-0000-000000000002');
 if result->>'idempotent_replay'<>'true' then raise exception 'Payment retry was not idempotent'; end if;

 created:=public.create_business_expense(
  '20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',
  'Dette test','Fournisseur test','Achats','CASH',1000,'XOF','payable',
  null,'2027-01-15','50000000-0000-0000-0000-000000000002',null);
 v_expense_id:=(created->>'expense_id')::uuid;
 if (select count(*) from public.business_suppliers
  where workspace_id='20000000-0000-0000-0000-000000000001'
   and normalized_name='fournisseur test')<>1 then
  raise exception 'The same supplier must be reused within a business workspace';
 end if;
 if (select supplier_id from public.business_expenses
  where id=v_expense_id) is distinct from v_supplier_id then
  raise exception 'The same supplier identity must be reused across expenses';
 end if;
 perform public.cancel_business_expense(v_expense_id);
 result:=public.cancel_business_expense(v_expense_id);
 if result->>'idempotent_replay'<>'true' then raise exception 'Cancellation retry was not idempotent'; end if;

 created:=public.create_business_expense(
  '20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',
  'Engagement annulable','Fournisseur test','Services','CASH',1000,'XOF','committed',
  '40000000-0000-0000-0000-000000000001',null,'50000000-0000-0000-0000-000000000003',null);
 v_expense_id:=(created->>'expense_id')::uuid;
 begin
  update public.financial_accounts set status='archived'
  where id='40000000-0000-0000-0000-000000000001';
  raise exception 'Expected an account with a committed reservation to remain active';
 exception when check_violation then null;
 end;
 perform public.cancel_business_expense(v_expense_id);
 select reserved_outgoing into available from public.account_available_balances
 where financial_account_id='40000000-0000-0000-0000-000000000001';
 if available<>5000 then raise exception 'Cancellation did not release the expense reservation: %',available; end if;

 created:=public.create_business_expense(
  '20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',
  'Paiement immédiat','Fournisseur test','Services','CASH',1000,'XOF','paid',
  null,null,'50000000-0000-0000-0000-000000000004','40000000-0000-0000-0000-000000000001');
 v_expense_id:=(created->>'expense_id')::uuid;
 if not exists(select 1 from public.business_expenses where id=v_expense_id and status='paid') then
  raise exception 'Immediate paid expense was not settled';
 end if;
 if not exists(select 1 from public.business_expenses
  where id=v_expense_id and category='Services' and channel='CASH') then
  raise exception 'Immediate payment did not preserve the expense metadata';
 end if;
 if not exists(select 1 from public.business_expense_payments p
  join public.transactions t on t.id=p.transaction_id
  where p.expense_id=v_expense_id
   and t.description='Dépense professionnelle — Paiement immédiat'
   and t.category='Services' and t.channel='CASH') then
  raise exception 'Immediate payment did not preserve metadata in the ledger transaction';
 end if;
end $expense_test$;

do $expense_security$
begin
 if has_table_privilege('authenticated','public.business_expenses','INSERT')
  or has_table_privilege('authenticated','public.business_expenses','UPDATE')
  or has_table_privilege('authenticated','public.business_expenses','DELETE') then
  raise exception 'Authenticated users must not write directly to expense tables';
 end if;
 if has_table_privilege('public','public.business_suppliers','SELECT')
  or has_table_privilege('public','public.business_suppliers','INSERT')
  or has_table_privilege('public','public.business_suppliers','UPDATE')
  or has_table_privilege('public','public.business_suppliers','DELETE')
  or has_table_privilege('anon','public.business_suppliers','SELECT')
  or has_table_privilege('authenticated','public.business_suppliers','SELECT')
  or has_table_privilege('authenticated','public.business_suppliers','INSERT')
  or has_table_privilege('authenticated','public.business_suppliers','UPDATE')
  or has_table_privilege('authenticated','public.business_suppliers','DELETE') then
  raise exception 'Supplier records must be inaccessible to public API roles';
 end if;
 if has_function_privilege('anon',
  'public.create_business_expense(uuid,uuid,text,text,text,text,numeric,text,text,uuid,date,uuid,uuid)','EXECUTE')
  or has_function_privilege('anon',
  'public.pay_business_expense(uuid,uuid,numeric,uuid)','EXECUTE')
  or has_function_privilege('anon',
  'public.cancel_business_expense(uuid)','EXECUTE') then
  raise exception 'Anonymous users must not execute expense RPCs';
 end if;
 if not has_function_privilege('authenticated',
  'public.create_business_expense(uuid,uuid,text,text,text,text,numeric,text,text,uuid,date,uuid,uuid)','EXECUTE') then
  raise exception 'Authenticated users must be able to execute the authorized expense RPC';
 end if;
 if has_function_privilege('authenticated','app_private.guard_transfer_overdraft()','EXECUTE')
  or has_function_privilege('authenticated','app_private.guard_expense_reservation_account()','EXECUTE') then
  raise exception 'Internal trigger functions must not be directly executable by authenticated users';
 end if;
end;
$expense_security$;

set role authenticated;
select count(*) from public.business_expenses;
select count(*) from public.business_expense_payments;
reset role;

select 'business expense lifecycle SQL integration tests passed' as result;

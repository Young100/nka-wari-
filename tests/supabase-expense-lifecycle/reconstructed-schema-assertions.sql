-- End-to-end expense lifecycle against the reconstructed hosted-schema snapshot.
-- All synthetic rows are rolled back. Run only on nka_wari_expense_validation_v2.
BEGIN;

SELECT set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);

INSERT INTO auth.users(id) VALUES ('10000000-0000-0000-0000-000000000001');
INSERT INTO public.user_profiles(id,display_name)
VALUES ('10000000-0000-0000-0000-000000000001','Expense validation user');

INSERT INTO public.workspaces(id,type,owner_user_id,name)
VALUES
 ('20000000-0000-0000-0000-000000000001','business','10000000-0000-0000-0000-000000000001','Expense validation business'),
 ('20000000-0000-0000-0000-000000000002','personal','10000000-0000-0000-0000-000000000001','Expense validation personal');

INSERT INTO public.workspace_members(workspace_id,user_id,role,status)
VALUES
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','owner','active'),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','owner','active');

INSERT INTO public.business_activities(id,workspace_id,workspace_type,name,created_by)
VALUES (
 '30000000-0000-0000-0000-000000000001',
 '20000000-0000-0000-0000-000000000001',
 'business','Expense validation activity',
 '10000000-0000-0000-0000-000000000001'
);

DO $expense_live_schema$
DECLARE
 source_account_id uuid;
 second_account_id uuid;
 destination_account_id uuid;
 expense_id uuid;
 supplier_id uuid;
 transfer_id uuid;
 account_result jsonb;
 created jsonb;
 result jsonb;
 available numeric;
 reserved numeric;
BEGIN
 account_result:=public.create_financial_account(
  '20000000-0000-0000-0000-000000000001','business',
  '30000000-0000-0000-0000-000000000001',
  'Compte source validation','CASH',null,'XOF',100000
 );
 source_account_id:=(account_result->>'id')::uuid;

 account_result:=public.create_financial_account(
  '20000000-0000-0000-0000-000000000001','business',
  '30000000-0000-0000-0000-000000000001',
  'Compte cible validation','CASH',null,'XOF',0
 );
 second_account_id:=(account_result->>'id')::uuid;

 account_result:=public.create_financial_account(
  '20000000-0000-0000-0000-000000000002','personal',
  null,'Compte destination validation','CASH',null,'XOF',0
 );
 destination_account_id:=(account_result->>'id')::uuid;

 created:=public.create_business_expense(
  '20000000-0000-0000-0000-000000000001',
  '30000000-0000-0000-0000-000000000001',
  'Achat test','Fournisseur test','Achats','BANK_TRANSFER',
  70000,'XOF','committed',source_account_id,null,
  '50000000-0000-0000-0000-000000000001',null
 );
 expense_id:=(created->>'expense_id')::uuid;

 SELECT e.supplier_id INTO supplier_id
 FROM public.business_expenses e WHERE e.id=expense_id;
 IF supplier_id IS NULL OR NOT EXISTS (
  SELECT 1 FROM public.business_suppliers s
  WHERE s.id=supplier_id AND s.workspace_id='20000000-0000-0000-0000-000000000001'
   AND s.normalized_name='fournisseur test'
 ) THEN
  RAISE EXCEPTION 'Expense must reference its canonical workspace supplier';
 END IF;

 SELECT available_balance INTO available
 FROM public.account_available_balances
 WHERE financial_account_id=source_account_id;
 IF available<>30000 THEN
  RAISE EXCEPTION 'Expected 30000 available after reservation, got %',available;
 END IF;

 -- Real internal-transfer RPC must not consume the committed expense reserve.
 BEGIN
  PERFORM public.create_internal_transfer(
   source_account_id,second_account_id,40000,'Transfert supérieur au disponible',
   '51000000-0000-0000-0000-000000000001',now()
  );
  RAISE EXCEPTION 'Expected internal transfer to fail against reserved funds'
   USING ERRCODE='P0001';
 EXCEPTION WHEN check_violation THEN NULL;
 END;

 -- Real manual debit RPC must preserve the same reserve.
 BEGIN
  PERFORM public.create_and_validate_transaction(
   source_account_id,40000,'DEBIT','Test','Débit manuel supérieur au disponible',
   'CASH',now(),null,'test-manual-expense-too-large-01'
  );
  RAISE EXCEPTION 'Expected manual debit to fail against reserved funds'
   USING ERRCODE='P0001';
 EXCEPTION WHEN check_violation THEN NULL;
 END;

 -- A transfer that fits in the unreserved balance remains valid.
 PERFORM public.create_internal_transfer(
  source_account_id,second_account_id,20000,'Transfert dans le disponible',
  '51000000-0000-0000-0000-000000000002',now()
 );

 -- A smaller manual debit can consume only unreserved funds.
 PERFORM public.create_and_validate_transaction(
  source_account_id,5000,'DEBIT','Test','Débit manuel autorisé',
  'CASH',now(),null,'test-manual-expense-allowed-01'
 );

 -- Exercise the actual interspace-transfer trigger against the remaining 5000.
 BEGIN
  INSERT INTO public.interspace_transfers(
   source_workspace_id,source_workspace_type,source_activity_id,source_account_id,
   destination_workspace_id,destination_workspace_type,destination_activity_id,destination_account_id,
   requested_by,source_amount,source_currency,destination_amount,destination_currency,
   fee_amount,fee_currency
  ) VALUES (
   '20000000-0000-0000-0000-000000000001','business',
   '30000000-0000-0000-0000-000000000001',source_account_id,
   '20000000-0000-0000-0000-000000000002','personal',null,destination_account_id,
   '10000000-0000-0000-0000-000000000001',6000,'XOF',6000,'XOF',0,'XOF'
  );
  RAISE EXCEPTION 'Expected interspace transfer to fail against reserved funds'
   USING ERRCODE='P0001';
 EXCEPTION WHEN check_violation THEN NULL;
 END;

 INSERT INTO public.interspace_transfers(
  source_workspace_id,source_workspace_type,source_activity_id,source_account_id,
  destination_workspace_id,destination_workspace_type,destination_activity_id,destination_account_id,
  requested_by,source_amount,source_currency,destination_amount,destination_currency,
  fee_amount,fee_currency
 ) VALUES (
  '20000000-0000-0000-0000-000000000001','business',
  '30000000-0000-0000-0000-000000000001',source_account_id,
  '20000000-0000-0000-0000-000000000002','personal',null,destination_account_id,
  '10000000-0000-0000-0000-000000000001',5000,'XOF',5000,'XOF',0,'XOF'
 ) RETURNING id INTO transfer_id;
 DELETE FROM public.interspace_transfers WHERE id=transfer_id;

 -- Partial and final settlement use real ledger postings and durable idempotency.
 result:=public.pay_business_expense(
  expense_id,source_account_id,20000,
  '60000000-0000-0000-0000-000000000001'
 );
 IF result->>'status'<>'committed'
  OR (result->>'remaining_amount')::numeric<>50000 THEN
  RAISE EXCEPTION 'Partial payment did not retain the remaining commitment: %',result;
 END IF;

 IF NOT EXISTS (
  SELECT 1 FROM public.business_expenses
  WHERE id=expense_id AND category='Achats' AND channel='BANK_TRANSFER'
 ) OR NOT EXISTS (
  SELECT 1 FROM public.transactions
  WHERE id=(result->>'transaction_id')::uuid
   AND description='Dépense professionnelle — Achat test'
   AND category='Achats' AND channel='BANK_TRANSFER'
 ) THEN
  RAISE EXCEPTION 'Expense metadata was not preserved in the ledger';
 END IF;

 result:=public.pay_business_expense(
  expense_id,source_account_id,50000,
  '60000000-0000-0000-0000-000000000002'
 );
 IF result->>'status'<>'paid' OR (result->>'remaining_amount')::numeric<>0 THEN
  RAISE EXCEPTION 'Final payment did not settle expense: %',result;
 END IF;

 result:=public.pay_business_expense(
  expense_id,source_account_id,50000,
  '60000000-0000-0000-0000-000000000002'
 );
 IF result->>'idempotent_replay'<>'true' THEN
  RAISE EXCEPTION 'Payment retry was not idempotent';
 END IF;

 -- Supplier identity is canonical within the workspace; unpaid debts do not post.
 created:=public.create_business_expense(
  '20000000-0000-0000-0000-000000000001',
  '30000000-0000-0000-0000-000000000001',
  'Dette test','Fournisseur test','Achats','CASH',
  1000,'XOF','payable',null,'2027-01-15',
  '50000000-0000-0000-0000-000000000002',null
 );
 IF (SELECT count(*) FROM public.business_suppliers
     WHERE workspace_id='20000000-0000-0000-0000-000000000001'
      AND normalized_name='fournisseur test')<>1 THEN
  RAISE EXCEPTION 'The same supplier must be reused within a business workspace';
 END IF;
 IF (SELECT supplier_id FROM public.business_expenses
     WHERE id=(created->>'expense_id')::uuid) IS DISTINCT FROM supplier_id THEN
  RAISE EXCEPTION 'Supplier identity was not reused across expenses';
 END IF;
 PERFORM public.cancel_business_expense((created->>'expense_id')::uuid);
 result:=public.cancel_business_expense((created->>'expense_id')::uuid);
 IF result->>'idempotent_replay'<>'true' THEN
  RAISE EXCEPTION 'Cancellation retry was not idempotent';
 END IF;

 -- A committed reservation blocks account archival until cancellation.
 created:=public.create_business_expense(
  '20000000-0000-0000-0000-000000000001',
  '30000000-0000-0000-0000-000000000001',
  'Engagement annulable','Fournisseur test','Services','CASH',
  1000,'XOF','committed',source_account_id,null,
  '50000000-0000-0000-0000-000000000003',null
 );
 BEGIN
  UPDATE public.financial_accounts SET status='archived'
  WHERE id=source_account_id;
  RAISE EXCEPTION 'Expected an account with an active reservation to remain active'
   USING ERRCODE='P0001';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
 PERFORM public.cancel_business_expense((created->>'expense_id')::uuid);

 SELECT reserved_outgoing INTO reserved
 FROM public.account_available_balances
 WHERE financial_account_id=source_account_id;
 IF reserved<>0 THEN
  RAISE EXCEPTION 'Cancellation did not release the reservation: %',reserved;
 END IF;

 -- Immediate paid expenses must create their ledger payment atomically.
 created:=public.create_business_expense(
  '20000000-0000-0000-0000-000000000001',
  '30000000-0000-0000-0000-000000000001',
  'Paiement immédiat','Fournisseur test','Services','CASH',
  1000,'XOF','paid',null,null,
  '50000000-0000-0000-0000-000000000004',source_account_id
 );
 expense_id:=(created->>'expense_id')::uuid;
 IF NOT EXISTS (
  SELECT 1 FROM public.business_expenses
  WHERE id=expense_id AND status='paid' AND category='Services' AND channel='CASH'
 ) OR NOT EXISTS (
  SELECT 1 FROM public.business_expense_payments p
  JOIN public.transactions t ON t.id=p.transaction_id
  WHERE p.expense_id=expense_id
   AND t.description='Dépense professionnelle — Paiement immédiat'
   AND t.category='Services' AND t.channel='CASH'
 ) THEN
  RAISE EXCEPTION 'Immediate paid expense did not post its ledger payment and metadata';
 END IF;
END;
$expense_live_schema$;

DO $expense_security$
BEGIN
 IF has_table_privilege('authenticated','public.business_expenses','INSERT')
  OR has_table_privilege('authenticated','public.business_expenses','UPDATE')
  OR has_table_privilege('authenticated','public.business_expenses','DELETE') THEN
  RAISE EXCEPTION 'Authenticated users must not write directly to expense tables';
 END IF;

 IF has_table_privilege('public','public.business_suppliers','SELECT')
  OR has_table_privilege('public','public.business_suppliers','INSERT')
  OR has_table_privilege('public','public.business_suppliers','UPDATE')
  OR has_table_privilege('public','public.business_suppliers','DELETE')
  OR has_table_privilege('anon','public.business_suppliers','SELECT')
  OR has_table_privilege('authenticated','public.business_suppliers','SELECT')
  OR has_table_privilege('authenticated','public.business_suppliers','INSERT')
  OR has_table_privilege('authenticated','public.business_suppliers','UPDATE')
  OR has_table_privilege('authenticated','public.business_suppliers','DELETE') THEN
  RAISE EXCEPTION 'Supplier records must be inaccessible to public API roles';
 END IF;

 IF has_function_privilege('anon',
  'public.create_business_expense(uuid,uuid,text,text,text,text,numeric,text,text,uuid,date,uuid,uuid)','EXECUTE')
  OR has_function_privilege('anon',
  'public.pay_business_expense(uuid,uuid,numeric,uuid)','EXECUTE')
  OR has_function_privilege('anon',
  'public.cancel_business_expense(uuid)','EXECUTE') THEN
  RAISE EXCEPTION 'Anonymous users must not execute expense RPCs';
 END IF;

 IF NOT has_function_privilege('authenticated',
  'public.create_business_expense(uuid,uuid,text,text,text,text,numeric,text,text,uuid,date,uuid,uuid)','EXECUTE') THEN
  RAISE EXCEPTION 'Authenticated users must be able to execute authorized expense RPCs';
 END IF;

 IF has_function_privilege('authenticated','app_private.guard_transfer_overdraft()','EXECUTE')
  OR has_function_privilege('authenticated','app_private.guard_expense_reservation_account()','EXECUTE') THEN
  RAISE EXCEPTION 'Internal trigger functions must not be directly executable by authenticated users';
 END IF;
END;
$expense_security$;

SET LOCAL ROLE authenticated;
DO $expense_rls$
BEGIN
 IF (SELECT count(*) FROM public.business_expenses)<>4 THEN
  RAISE EXCEPTION 'Authenticated owner should read the four synthetic expenses through RLS';
 END IF;
 IF (SELECT count(*) FROM public.business_expense_payments)<>3 THEN
  RAISE EXCEPTION 'Authenticated owner should read the three synthetic payments through RLS';
 END IF;
END;
$expense_rls$;
RESET ROLE;

ROLLBACK;
SELECT 'reconstructed hosted-schema expense lifecycle tests passed; all synthetic data rolled back' AS result;

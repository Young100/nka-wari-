-- Stable receipt references for transfers and their immutable ledger entries.
-- Existing entry UUIDs receive deterministic reference codes; new entries get unique codes by default.
ALTER TABLE public.transaction_entries
  ADD COLUMN reference_code text;

UPDATE public.transaction_entries
SET reference_code = 'ECR-' || pg_catalog.upper(pg_catalog.replace(id::text, '-', ''))
WHERE reference_code IS NULL;

ALTER TABLE public.transaction_entries
  ALTER COLUMN reference_code SET DEFAULT ('ECR-' || pg_catalog.upper(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''))),
  ALTER COLUMN reference_code SET NOT NULL;

CREATE UNIQUE INDEX transaction_entries_reference_code_uidx
  ON public.transaction_entries (reference_code);

-- Replace the transfer RPC without changing its authorization, validation, locking or ledger semantics.

CREATE OR REPLACE FUNCTION public.create_internal_transfer(
  p_source_account_id uuid,
  p_target_account_id uuid,
  p_amount numeric,
  p_label text,
  p_transfer_group_id uuid,
  p_occurred_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  actor_id uuid := (SELECT auth.uid());
  source_account public.financial_accounts%ROWTYPE;
  target_account public.financial_accounts%ROWTYPE;
  existing_tx public.transactions%ROWTYPE;
  transfer_tx public.transactions%ROWTYPE;
  entry_count integer;
  debit_count integer;
  credit_count integer;
  clean_label text;
  transfer_id uuid := pg_catalog.gen_random_uuid();
  debit_reference_code text;
  credit_reference_code text;
BEGIN
  IF actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_source_account_id IS NULL OR p_target_account_id IS NULL
     OR p_transfer_group_id IS NULL OR p_occurred_at IS NULL THEN
    RAISE EXCEPTION 'Transfer parameters are required' USING ERRCODE = '22023';
  END IF;
  IF p_source_account_id = p_target_account_id THEN
    RAISE EXCEPTION 'Source and destination accounts must be different' USING ERRCODE = '22023';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 9999999999999999.99
     OR p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'Transfer amount must be positive and have at most two decimals' USING ERRCODE = '22023';
  END IF;
  IF NOT pg_catalog.isfinite(p_occurred_at)
     OR EXTRACT(YEAR FROM (p_occurred_at AT TIME ZONE 'UTC')) NOT BETWEEN 2000 AND 9999 THEN
    RAISE EXCEPTION 'Transfer timestamp is outside the supported range' USING ERRCODE = '22023';
  END IF;

  clean_label := NULLIF(pg_catalog.btrim(p_label), '');
  IF clean_label IS NULL OR pg_catalog.char_length(clean_label) > 180 THEN
    RAISE EXCEPTION 'Transfer label must contain between 1 and 180 characters' USING ERRCODE = '22023';
  END IF;

  -- Serialize all attempts carrying this UUID before reading or writing its result.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('nkawari:internal-transfer:' || p_transfer_group_id::text, 0)
  );

  -- Lock both visible accounts in a deterministic order to prevent concurrent
  -- transfers from spending the same source balance.
  PERFORM fa.id
  FROM public.financial_accounts AS fa
  WHERE fa.id IN (p_source_account_id, p_target_account_id)
  ORDER BY fa.id
  FOR UPDATE;

  SELECT * INTO source_account
  FROM public.financial_accounts AS fa
  WHERE fa.id = p_source_account_id;

  SELECT * INTO target_account
  FROM public.financial_accounts AS fa
  WHERE fa.id = p_target_account_id;

  IF source_account.id IS NULL OR target_account.id IS NULL THEN
    RAISE EXCEPTION 'Source or destination account not found or inaccessible' USING ERRCODE = 'P0002';
  END IF;

  IF NOT app_private.has_permission('accounts.read', source_account.workspace_id, source_account.activity_id)
     OR NOT app_private.has_permission('accounts.read', target_account.workspace_id, target_account.activity_id) THEN
    RAISE EXCEPTION 'Missing accounts.read permission' USING ERRCODE = '42501';
  END IF;
  IF source_account.status <> 'active' OR target_account.status <> 'active' THEN
    RAISE EXCEPTION 'Archived or inactive accounts cannot be used for a transfer' USING ERRCODE = '23514';
  END IF;
  IF source_account.workspace_id <> target_account.workspace_id
     OR source_account.workspace_type <> target_account.workspace_type
     OR source_account.activity_id IS DISTINCT FROM target_account.activity_id THEN
    RAISE EXCEPTION 'Internal transfers must remain within the same workspace and activity' USING ERRCODE = '23514';
  END IF;
  IF source_account.currency <> target_account.currency THEN
    RAISE EXCEPTION 'Internal transfers require identical account currencies' USING ERRCODE = '23514';
  END IF;
  IF source_account.currency = 'XOF' AND p_amount <> trunc(p_amount) THEN
    RAISE EXCEPTION 'XOF amounts must be whole francs' USING ERRCODE = '22023';
  END IF;

  -- Safe idempotent replay: return only if the original transfer and both ledger
  -- entries exactly match this request and are fully validated.
  -- Do not use FOR UPDATE here: validated transactions are immutable and the
  -- UPDATE RLS policy intentionally hides them from row-locking queries.
  -- The advisory transaction lock above already serializes all uses of this key.
  SELECT * INTO existing_tx
  FROM public.transactions AS t
  WHERE t.workspace_id = source_account.workspace_id
    AND t.idempotency_key = p_transfer_group_id::text;

  IF FOUND THEN
    IF existing_tx.transaction_type <> 'transfer'
       OR existing_tx.amount <> p_amount
       OR existing_tx.currency <> source_account.currency
       OR existing_tx.financial_account_id <> source_account.id
       OR existing_tx.destination_account_id <> target_account.id
       OR existing_tx.description IS DISTINCT FROM clean_label
       OR existing_tx.transaction_date <> p_occurred_at
       OR existing_tx.transfer_mode <> 'manual'
       OR existing_tx.transfer_status <> 'completed'
       OR existing_tx.amount_received <> p_amount
       OR existing_tx.destination_currency <> target_account.currency
       OR existing_tx.fee_amount <> 0
       OR existing_tx.fee_currency <> source_account.currency THEN
      RAISE EXCEPTION 'Idempotency key already used for a different transfer' USING ERRCODE = '23505';
    END IF;
    IF existing_tx.status <> 'validated' THEN
      RAISE EXCEPTION 'Existing transfer is not validated' USING ERRCODE = '55000';
    END IF;

    SELECT count(*)::integer,
           count(*) FILTER (WHERE te.entry_role = 'transfer_out'
                              AND te.financial_account_id = source_account.id
                              AND te.amount = -p_amount
                              AND te.currency = source_account.currency)::integer,
           count(*) FILTER (WHERE te.entry_role = 'transfer_in'
                              AND te.financial_account_id = target_account.id
                              AND te.amount = p_amount
                              AND te.currency = target_account.currency)::integer,
           max(te.reference_code) FILTER (WHERE te.entry_role = 'transfer_out'),
           max(te.reference_code) FILTER (WHERE te.entry_role = 'transfer_in')
    INTO entry_count, debit_count, credit_count, debit_reference_code, credit_reference_code
    FROM public.transaction_entries AS te
    WHERE te.transaction_id = existing_tx.id;

    IF entry_count <> 2 OR debit_count <> 1 OR credit_count <> 1 THEN
      RAISE EXCEPTION 'Existing transfer has incomplete or inconsistent ledger entries' USING ERRCODE = '55000';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'transferGroupId', p_transfer_group_id,
      'entriesCount', 2,
      'transferReference', coalesce(existing_tx.reference, 'TRF-' || pg_catalog.upper(pg_catalog.replace(existing_tx.id::text, '-', ''))),
      'debitReferenceCode', debit_reference_code,
      'creditReferenceCode', credit_reference_code,
      'idempotentReplay', true
    );
  END IF;

  -- INSERT is intentionally a draft: the existing guard requires this.
  -- The private validator rechecks transactions.validate, validates account
  -- scope/status/currency, checks available balance, and creates both entries.
  INSERT INTO public.transactions (
    id, reference, workspace_id, workspace_type, activity_id, transaction_type, status,
    amount, currency, financial_account_id, destination_account_id,
    description, transaction_date, transfer_mode, transfer_status,
    amount_received, destination_currency, fee_amount, fee_currency,
    idempotency_key, category, channel
  )
  VALUES (
    transfer_id,
    'TRF-' || pg_catalog.upper(pg_catalog.replace(transfer_id::text, '-', '')),
    source_account.workspace_id, source_account.workspace_type, source_account.activity_id,
    'transfer', 'draft', p_amount, source_account.currency,
    source_account.id, target_account.id, clean_label, p_occurred_at,
    'manual', 'completed', p_amount, target_account.currency, 0,
    source_account.currency, p_transfer_group_id::text, 'Transfert interne', 'MANUAL'
  )
  RETURNING * INTO transfer_tx;

  PERFORM app_private.validate_transaction(transfer_tx.id);

  SELECT te.reference_code INTO debit_reference_code
  FROM public.transaction_entries AS te
  WHERE te.transaction_id = transfer_tx.id AND te.entry_role = 'transfer_out';

  SELECT te.reference_code INTO credit_reference_code
  FROM public.transaction_entries AS te
  WHERE te.transaction_id = transfer_tx.id AND te.entry_role = 'transfer_in';

  SELECT * INTO transfer_tx
  FROM public.transactions AS t
  WHERE t.id = transfer_tx.id;

  RETURN pg_catalog.jsonb_build_object(
    'transferGroupId', p_transfer_group_id,
    'entriesCount', 2,
    'transferReference', transfer_tx.reference,
    'debitReferenceCode', debit_reference_code,
    'creditReferenceCode', credit_reference_code,
    'idempotentReplay', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_internal_transfer(uuid, uuid, numeric, text, uuid, timestamptz)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_internal_transfer(uuid, uuid, numeric, text, uuid, timestamptz)
  TO authenticated;

NOTIFY pgrst, 'reload schema';

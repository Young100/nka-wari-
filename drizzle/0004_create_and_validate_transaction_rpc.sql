-- Create and validate a manual ledger transaction atomically.
-- The public RPC is SECURITY INVOKER: INSERT/RLS/permission triggers remain authoritative.
-- The existing private validation routine creates immutable ledger entries and validates the draft.

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'Opération courante',
  ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN IF NOT EXISTS attachment_reference text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.transactions'::regclass
      AND conname = 'transactions_category_length_check'
  ) THEN
    ALTER TABLE public.transactions
      ADD CONSTRAINT transactions_category_length_check
      CHECK (char_length(btrim(category)) BETWEEN 1 AND 100);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.transactions'::regclass
      AND conname = 'transactions_channel_check'
  ) THEN
    ALTER TABLE public.transactions
      ADD CONSTRAINT transactions_channel_check
      CHECK (channel IN ('CASH', 'BANK_TRANSFER', 'MOBILE_MONEY_MANUAL', 'CARD', 'MANUAL'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.transactions'::regclass
      AND conname = 'transactions_attachment_reference_length_check'
  ) THEN
    ALTER TABLE public.transactions
      ADD CONSTRAINT transactions_attachment_reference_length_check
      CHECK (attachment_reference IS NULL OR char_length(attachment_reference) <= 255);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_and_validate_transaction(
  p_account_id uuid,
  p_amount numeric(18,2),
  p_direction text,
  p_category text,
  p_label text,
  p_channel text,
  p_occurred_at timestamptz,
  p_attachment_reference text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  actor_id uuid := (SELECT auth.uid());
  account_row public.financial_accounts%ROWTYPE;
  tx_row public.transactions%ROWTYPE;
  expected_type text;
  existing_tx public.transactions%ROWTYPE;
BEGIN
  IF actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_direction IS NULL OR p_direction NOT IN ('CREDIT', 'DEBIT') THEN
    RAISE EXCEPTION 'Invalid transaction direction' USING ERRCODE = '22023';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Amount must be positive' USING ERRCODE = '22023';
  END IF;
  IF p_category IS NULL OR char_length(btrim(p_category)) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid transaction category' USING ERRCODE = '22023';
  END IF;
  IF p_label IS NULL OR char_length(btrim(p_label)) NOT BETWEEN 1 AND 180 THEN
    RAISE EXCEPTION 'Invalid transaction label' USING ERRCODE = '22023';
  END IF;
  IF p_channel IS NULL OR p_channel NOT IN ('CASH', 'BANK_TRANSFER', 'MOBILE_MONEY_MANUAL', 'CARD', 'MANUAL') THEN
    RAISE EXCEPTION 'Invalid transaction channel' USING ERRCODE = '22023';
  END IF;
  IF p_occurred_at IS NULL THEN
    RAISE EXCEPTION 'Transaction date is required' USING ERRCODE = '22023';
  END IF;
  IF p_attachment_reference IS NOT NULL AND char_length(p_attachment_reference) > 255 THEN
    RAISE EXCEPTION 'Attachment reference is too long' USING ERRCODE = '22023';
  END IF;
  IF p_idempotency_key IS NULL OR char_length(btrim(p_idempotency_key)) NOT BETWEEN 8 AND 200 THEN
    RAISE EXCEPTION 'Invalid idempotency key' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO account_row
  FROM public.financial_accounts
  WHERE id = p_account_id;

  IF NOT FOUND OR account_row.status <> 'active' THEN
    RAISE EXCEPTION 'Financial account not found or inactive' USING ERRCODE = 'P0002';
  END IF;

  IF account_row.currency = 'XOF' AND p_amount <> trunc(p_amount) THEN
    RAISE EXCEPTION 'XOF amounts must be whole francs' USING ERRCODE = '22023';
  END IF;

  expected_type := CASE WHEN p_direction = 'CREDIT' THEN 'income' ELSE 'expense' END;

  -- Serialize retries for this workspace/key before checking the existing record.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(account_row.workspace_id::text || ':' || btrim(p_idempotency_key), 0)
  );

  SELECT * INTO existing_tx
  FROM public.transactions
  WHERE workspace_id = account_row.workspace_id
    AND idempotency_key = btrim(p_idempotency_key);

  IF FOUND THEN
    IF existing_tx.transaction_type <> expected_type
      OR existing_tx.amount <> p_amount
      OR existing_tx.currency <> account_row.currency
      OR existing_tx.financial_account_id <> account_row.id
      OR existing_tx.description IS DISTINCT FROM btrim(p_label)
      OR existing_tx.transaction_date <> p_occurred_at
      OR existing_tx.category IS DISTINCT FROM btrim(p_category)
      OR existing_tx.channel IS DISTINCT FROM p_channel
      OR existing_tx.attachment_reference IS DISTINCT FROM NULLIF(btrim(p_attachment_reference), '')
    THEN
      RAISE EXCEPTION 'Idempotency key already used for a different operation' USING ERRCODE = '23505';
    END IF;

    IF existing_tx.status <> 'validated' THEN
      RAISE EXCEPTION 'Existing idempotent transaction is not validated' USING ERRCODE = '55000';
    END IF;

    tx_row := existing_tx;
  ELSE
    INSERT INTO public.transactions (
      workspace_id,
      workspace_type,
      activity_id,
      transaction_type,
      status,
      amount,
      currency,
      financial_account_id,
      description,
      transaction_date,
      idempotency_key,
      category,
      channel,
      attachment_reference
    )
    VALUES (
      account_row.workspace_id,
      account_row.workspace_type,
      account_row.activity_id,
      expected_type,
      'draft',
      p_amount,
      account_row.currency,
      account_row.id,
      btrim(p_label),
      p_occurred_at,
      btrim(p_idempotency_key),
      btrim(p_category),
      p_channel,
      NULLIF(btrim(p_attachment_reference), '')
    )
    RETURNING * INTO tx_row;

    -- This private SECURITY DEFINER routine rechecks transactions.validate,
    -- locks the account, creates the immutable entry and validates the draft.
    PERFORM app_private.validate_transaction(tx_row.id);

    SELECT * INTO tx_row
    FROM public.transactions
    WHERE id = tx_row.id;
  END IF;

  RETURN jsonb_build_object(
    'id', tx_row.id,
    'referenceCode', tx_row.reference,
    'accountId', account_row.id,
    'accountName', account_row.name,
    'spaceType', upper(account_row.workspace_type),
    'businessSpaceId', CASE WHEN account_row.workspace_type = 'business' THEN account_row.workspace_id ELSE NULL END,
    'activityId', account_row.activity_id,
    'direction', p_direction,
    'entryKind', CASE WHEN p_direction = 'CREDIT' THEN 'INCOME' ELSE 'EXPENSE' END,
    'amount', tx_row.amount,
    'currency', tx_row.currency,
    'category', tx_row.category,
    'label', tx_row.description,
    'channel', tx_row.channel,
    'status', upper(tx_row.status),
    'origin', 'Saisie manuelle',
    'reconciled', true,
    'attachmentName', tx_row.attachment_reference,
    'occurredAt', tx_row.transaction_date,
    'idempotentReplay', (existing_tx.id IS NOT NULL)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_and_validate_transaction(
  uuid, numeric, text, text, text, text, timestamptz, text, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_and_validate_transaction(
  uuid, numeric, text, text, text, text, timestamptz, text, text
) TO authenticated;

NOTIFY pgrst, 'reload schema';

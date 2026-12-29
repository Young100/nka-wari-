-- Atomic account creation and optional opening-balance posting.
-- Runs as the authenticated caller; table RLS and existing guard triggers remain active.
create or replace function public.create_financial_account(
  p_workspace_id uuid,
  p_workspace_type text,
  p_activity_id uuid,
  p_name text,
  p_account_kind text,
  p_provider_name text,
  p_currency text,
  p_opening_balance numeric
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  actor_id uuid := (select auth.uid());
  normalized_name text := btrim(coalesce(p_name, ''));
  normalized_currency text := upper(btrim(coalesce(p_currency, 'XOF')));
  normalized_provider text;
  resolved_account_type text;
  resolved_provider_code text;
  created_account public.financial_accounts%rowtype;
  opening_transaction_id uuid;
begin
  if actor_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_workspace_id is null
     or p_workspace_type is null
     or p_workspace_type not in ('personal', 'business')
     or (p_workspace_type = 'personal' and p_activity_id is not null)
     or (p_workspace_type = 'business' and p_activity_id is null) then
    raise exception 'Invalid workspace scope' using errcode = '22023';
  end if;

  if char_length(normalized_name) < 1 or char_length(normalized_name) > 120 then
    raise exception 'Account name must contain between 1 and 120 characters' using errcode = '22023';
  end if;

  if normalized_currency not in ('XOF', 'EUR', 'USD') then
    raise exception 'Unsupported account currency' using errcode = '22023';
  end if;

  if p_opening_balance is null or p_opening_balance < 0
     or p_opening_balance > 9999999999999999.99
     or scale(p_opening_balance) > 2 then
    raise exception 'Invalid opening balance' using errcode = '22023';
  end if;

  if normalized_currency = 'XOF' and p_opening_balance <> trunc(p_opening_balance) then
    raise exception 'XOF opening balances must be whole francs' using errcode = '22023';
  end if;

  case p_account_kind
    when 'CASH' then
      resolved_account_type := 'cash';
      resolved_provider_code := null;
    when 'BANK' then
      resolved_account_type := 'bank';
      resolved_provider_code := null;
    when 'SAVINGS' then
      resolved_account_type := 'savings';
      resolved_provider_code := null;
    when 'ORANGE_MONEY' then
      resolved_account_type := 'mobile_money';
      resolved_provider_code := 'orange_money';
    when 'MOOV_MONEY' then
      resolved_account_type := 'mobile_money';
      resolved_provider_code := 'moov_money';
    when 'TELECEL_MONEY' then
      resolved_account_type := 'mobile_money';
      resolved_provider_code := 'telecel_money';
    when 'WAVE' then
      resolved_account_type := 'mobile_money';
      resolved_provider_code := 'wave';
    when 'MOBILE_MONEY_MANUAL' then
      resolved_account_type := 'other';
      resolved_provider_code := null;
    else
      raise exception 'Unsupported account kind' using errcode = '22023';
  end case;

  if not app_private.has_permission('accounts.create', p_workspace_id, p_activity_id) then
    raise exception 'Missing accounts.create permission' using errcode = '42501';
  end if;

  if p_opening_balance > 0
     and not app_private.has_permission('transactions.validate', p_workspace_id, p_activity_id) then
    raise exception 'Missing transactions.validate permission for opening balance' using errcode = '42501';
  end if;

  normalized_provider := nullif(btrim(coalesce(p_provider_name, '')), '');

  insert into public.financial_accounts (
    workspace_id, workspace_type, activity_id, name, account_type,
    provider_code, currency, limit_owner_user_id, created_by
  ) values (
    p_workspace_id, p_workspace_type, p_activity_id, normalized_name,
    resolved_account_type, resolved_provider_code, normalized_currency,
    case when resolved_account_type = 'mobile_money' then actor_id else null end,
    actor_id
  )
  returning * into created_account;

  if p_opening_balance > 0 then
    insert into public.transactions (
      workspace_id, workspace_type, activity_id, transaction_type, status,
      amount, currency, financial_account_id, description, transaction_date, created_by
    ) values (
      p_workspace_id, p_workspace_type, p_activity_id, 'opening_balance', 'draft',
      p_opening_balance, normalized_currency, created_account.id,
      'Solde initial — ' || normalized_name, now(), actor_id
    )
    returning id into opening_transaction_id;

    perform app_private.validate_transaction(opening_transaction_id);
  end if;

  return jsonb_build_object(
    'id', created_account.id,
    'workspaceId', created_account.workspace_id,
    'workspaceType', created_account.workspace_type,
    'activityId', created_account.activity_id,
    'name', created_account.name,
    'accountKind', p_account_kind,
    'providerName', coalesce(normalized_provider, resolved_provider_code),
    'currency', created_account.currency,
    'computedBalance', p_opening_balance,
    'status', created_account.status,
    'openingTransactionId', opening_transaction_id
  );
end;
$function$;

revoke all on function public.create_financial_account(uuid, text, uuid, text, text, text, text, numeric) from public, anon;
grant execute on function public.create_financial_account(uuid, text, uuid, text, text, text, text, numeric) to authenticated;

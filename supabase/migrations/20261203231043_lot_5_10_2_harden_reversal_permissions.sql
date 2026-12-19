
create or replace function app_private.guard_transaction_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor_id uuid := (select auth.uid());
  internal_write boolean := current_setting('app_private.internal_transaction_write', true) = 'on';
  validating boolean := current_setting('app_private.validating_transaction', true) = 'on';
begin
  if tg_op = 'INSERT' then
    if actor_id is null then
      raise exception 'Authentication required' using errcode = '42501';
    end if;
    if new.status <> 'draft' then
      raise exception 'Transactions must be created as drafts' using errcode = '23514';
    end if;
    if not (
      app_private.has_permission('transactions.create', new.workspace_id, new.activity_id)
      or (internal_write and (
        app_private.has_permission('transactions.validate', new.workspace_id, new.activity_id)
        or app_private.has_permission('transactions.reverse', new.workspace_id, new.activity_id)
      ))
    ) then
      raise exception 'Missing transactions.create permission' using errcode = '42501';
    end if;
    new.created_by := actor_id;
    new.validated_by := null;
    new.validated_at := null;
    new.created_at := now();
    new.updated_at := now();
    if new.transaction_type not in ('transfer','reversal') and new.financial_account_id is null then
      raise exception 'A financial account is required' using errcode = '23514';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if old.status = 'validated' or old.status = 'cancelled' then
      raise exception 'Validated or cancelled transactions are immutable' using errcode = '55000';
    end if;
    if new.id <> old.id
       or new.workspace_id <> old.workspace_id
       or new.workspace_type <> old.workspace_type
       or new.activity_id is distinct from old.activity_id
       or new.created_by <> old.created_by
       or new.created_at <> old.created_at then
      raise exception 'Transaction identity and scope are immutable' using errcode = '55000';
    end if;
    if new.status = 'validated' then
      if not validating then
        raise exception 'Use the transaction validation function' using errcode = '42501';
      end if;
      if old.transaction_type = 'reversal' then
        if not app_private.has_permission('transactions.reverse', old.workspace_id, old.activity_id) then
          raise exception 'Missing transactions.reverse permission' using errcode = '42501';
        end if;
      elsif not app_private.has_permission('transactions.validate', old.workspace_id, old.activity_id) then
        raise exception 'Missing transactions.validate permission' using errcode = '42501';
      end if;
    elsif not app_private.has_permission('transactions.update_draft', old.workspace_id, old.activity_id) then
      raise exception 'Missing transactions.update_draft permission' using errcode = '42501';
    end if;
    new.updated_at := now();
    return new;
  end if;
  return new;
end;
$function$;

create or replace function app_private.reverse_transaction(
  target_transaction_id uuid,
  target_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor_id uuid := (select auth.uid());
  original_tx public.transactions%rowtype;
  reversal_id uuid;
  result jsonb;
begin
  if actor_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if target_reason is null or char_length(btrim(target_reason)) not between 3 and 1000 then
    raise exception 'A correction reason between 3 and 1000 characters is required' using errcode = '23514';
  end if;
  select * into original_tx from public.transactions
  where id = target_transaction_id for update;
  if not found or original_tx.status <> 'validated' then
    raise exception 'Only a validated transaction can be reversed' using errcode = '23514';
  end if;
  if not app_private.has_permission('transactions.reverse', original_tx.workspace_id, original_tx.activity_id) then
    raise exception 'Missing transactions.reverse permission' using errcode = '42501';
  end if;
  if exists (select 1 from public.transactions where reversal_of_transaction_id = original_tx.id) then
    raise exception 'This transaction has already been reversed' using errcode = '23505';
  end if;

  perform set_config('app_private.internal_transaction_write', 'on', true);
  insert into public.transactions (
    workspace_id, workspace_type, activity_id, transaction_type, status,
    amount, currency, financial_account_id, description, transaction_date,
    reversal_of_transaction_id, correction_reason, created_by
  ) values (
    original_tx.workspace_id, original_tx.workspace_type, original_tx.activity_id,
    'reversal', 'draft', original_tx.amount, original_tx.currency,
    original_tx.financial_account_id,
    'Contrepassation de la transaction ' || original_tx.id::text,
    now(), original_tx.id, btrim(target_reason), actor_id
  ) returning id into reversal_id;
  perform set_config('app_private.internal_transaction_write', 'off', true);

  result := app_private.validate_transaction(reversal_id);
  return result || jsonb_build_object('reversal_of_transaction_id', original_tx.id);
exception
  when others then
    perform set_config('app_private.internal_transaction_write', 'off', true);
    raise;
end;
$function$;
revoke all on function app_private.reverse_transaction(uuid,text) from public, anon;
grant execute on function app_private.reverse_transaction(uuid,text) to authenticated, service_role;

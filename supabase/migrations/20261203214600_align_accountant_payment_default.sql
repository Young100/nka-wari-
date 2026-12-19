
create or replace function app_private.role_has_permission(
  target_role text,
  target_permission text
)
returns boolean
language sql
immutable
security invoker
set search_path = ''
as $function$
  select case target_role
    when 'owner' then true
    when 'admin' then target_permission <> 'subscriptions.manage'
    when 'accountant' then target_permission = any (array[
      'dashboard.read',
      'accounts.read',
      'transactions.read',
      'transactions.create',
      'transactions.update_draft',
      'invoicing.read',
      'invoicing.create',
      'payments.read',
      'accounting.read',
      'accounting.manage',
      'accounting.export',
      'reports.read',
      'reports.export',
      'tax.read',
      'tax.prepare',
      'tax.export'
    ]::text[])
    when 'manager' then target_permission = any (array[
      'dashboard.read',
      'accounts.read',
      'accounts.create',
      'accounts.update',
      'transactions.read',
      'transactions.create',
      'transactions.update_draft',
      'budgets.read',
      'budgets.manage',
      'savings.read',
      'savings.manage',
      'invoicing.read',
      'invoicing.create',
      'payments.read',
      'reports.read',
      'activity.settings.read',
      'activity.settings.manage'
    ]::text[])
    else false
  end;
$function$;


create index financial_accounts_activity_workspace_fk_idx
  on public.financial_accounts (activity_id, workspace_id)
  where activity_id is not null;

create index financial_accounts_closed_by_fk_idx
  on public.financial_accounts (closed_by)
  where closed_by is not null;

create index financial_accounts_workspace_type_fk_idx
  on public.financial_accounts (workspace_id, workspace_type);


create unique index transactions_one_opening_balance_per_account_uidx
on public.transactions(financial_account_id)
where transaction_type = 'opening_balance' and status <> 'cancelled';

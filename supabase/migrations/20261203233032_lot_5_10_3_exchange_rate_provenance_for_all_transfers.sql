
alter table public.transactions
  add column exchange_rate_source text,
  add column exchange_rate_provider text,
  add column exchange_rate_at timestamptz;

alter table public.transactions
  add constraint transactions_exchange_rate_source_check check (
    (
      transaction_type='transfer'
      and currency<>destination_currency
      and exchange_rate_source in ('provider','manual')
      and exchange_rate_at is not null
      and (exchange_rate_source<>'provider' or nullif(btrim(exchange_rate_provider),'') is not null)
      and (exchange_rate_source<>'manual' or exchange_rate_provider is null)
    )
    or
    (
      transaction_type='transfer'
      and currency=destination_currency
      and exchange_rate_source is null
      and exchange_rate_provider is null
      and exchange_rate_at is null
    )
    or
    (
      transaction_type<>'transfer'
      and exchange_rate_source is null
      and exchange_rate_provider is null
      and exchange_rate_at is null
    )
  );

comment on column public.transactions.exchange_rate is
  'Destination-currency units received for one source-currency unit; immutable once validated.';
comment on column public.interspace_transfers.exchange_rate is
  'Destination-currency units received for one source-currency unit; immutable once accepted.';

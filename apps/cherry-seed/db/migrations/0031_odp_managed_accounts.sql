-- A Cherishly login may own one app-managed portable identity. The credential is encrypted
-- before it reaches this table. No browser role can read or write these rows.
create table public.odp_managed_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  did text unique check (did is null or did ~ '^did:[a-z0-9]+:.+$'),
  handle text not null unique,
  encrypted_secret text,
  created_at timestamptz not null default now(),
  check (encrypted_secret is not null)
);

alter table public.odp_managed_accounts enable row level security;
revoke all on public.odp_managed_accounts from anon, authenticated;

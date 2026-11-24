-- Where a member's profile is kept. Every managed account has a primary home and, unless the
-- member switched it off, a backup home. The ids name homes in the server-side configuration
-- (`ODP_HOMES`); a row never stores a URL. Existing accounts are on the public home with the backup switched on.
alter table public.odp_managed_accounts
  add column home text not null default 'open-dating' check (home ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  -- Null means no choice stored: the configured default applies, unless it is the home itself.
  add column backup_home text check (backup_home is null or backup_home ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  add column backup_enabled boolean not null default true,
  -- Set only once a backup copy really exists on the backup home (see the standby adapter).
  add column backup_enrolled_at timestamptz;

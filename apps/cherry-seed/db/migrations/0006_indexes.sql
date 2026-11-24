-- Indexes for two foreign keys the Supabase performance advisor named.
create index invites_household on public.invites (household_id);
create index standing_permissions_goes_with on public.standing_permissions (goes_with);

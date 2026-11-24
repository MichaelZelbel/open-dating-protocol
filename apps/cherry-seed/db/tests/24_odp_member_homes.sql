-- Existing managed accounts are on the public home with the backup on; a new row records its own
-- assignment; a bad home id is refused.
select t.user('00000000-0000-4000-8000-0000000000f1', 'homes@test.invalid', 'Homes');
insert into public.odp_managed_accounts(user_id, handle, encrypted_secret)
  values ('00000000-0000-4000-8000-0000000000f1', 'c-f1.pds.opendatingprotocol.com', 'sealed');
select t.ok((select home = 'open-dating' and backup_home is null and backup_enabled
  and backup_enrolled_at is null from public.odp_managed_accounts
  where user_id = '00000000-0000-4000-8000-0000000000f1'), 'an account without an assignment is on the public home, backup wanted, no stored choice, no copy yet');
select t.refused($$update public.odp_managed_accounts set home = 'https://x.example'
  where user_id = '00000000-0000-4000-8000-0000000000f1'$$, null, 'a home is an id, never a URL');
select t.ok(not has_table_privilege('authenticated', 'public.odp_managed_accounts', 'select'),
  'members cannot read or change the assignment directly');

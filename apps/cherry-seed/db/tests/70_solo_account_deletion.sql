create function t.invite_for(id uuid, headline text) returns text language plpgsql as $$
declare token text;
begin
  perform t.as_user(id);
  set local role authenticated;
  perform public.finish_wizard(
    '{"kind":"couple","me":{"genders":["Man"]},"partners":[{"name":"Alexia","genders":["Woman"]}]}',
    t.listing(array['women'], array['social', 'invite_single'], array['vrchat'], headline));
  token := public.my_invites() -> 0 ->> 'token';
  reset role;
  return token;
end
$$;

select t.user('00000000-0000-4000-8000-000000007001', 'owner70@test.invalid', 'Andreas', 29);
select t.user('00000000-0000-4000-8000-000000007002', 'partner70@test.invalid', 'Alexia', 30);
select t.user('00000000-0000-4000-8000-000000007003', 'another70@test.invalid', 'Aaron', 31);
select set_config('t.first_invite', t.invite_for('00000000-0000-4000-8000-000000007001', 'First couple 70'), false);
select set_config('t.next_invite', t.invite_for('00000000-0000-4000-8000-000000007003', 'Next couple 70'), false);
select set_config('t.first_household', private.household_of(t.person('00000000-0000-4000-8000-000000007001')), false);
select set_config('t.next_household', private.household_of(t.person('00000000-0000-4000-8000-000000007003')), false);

select t.as_anon();
set local role anon;
select t.refused('select public.begin_solo_account_deletion(current_setting(''t.first_household''))', 'permission denied', 'a reservation requires a signed-in member');
reset role;

select t.as_user('00000000-0000-4000-8000-000000007003');
set local role authenticated;
select t.refused('select public.begin_solo_account_deletion(current_setting(''t.first_household''))', 'profile_changed', 'a member cannot reserve another household');
select t.refused('select public.hold_my_chat_copies(current_setting(''t.first_household''))', 'profile_changed', 'the browser cannot hold chat copies for a stale household');
select t.refused('select * from private.solo_account_deletions', 'permission denied', 'reservations are private');
reset role;
select t.ok(not exists (select 1 from private.solo_account_deletions d where d.household_id in (current_setting('t.first_household'), current_setting('t.next_household'))), 'failed reservations leave neither household marked');

select t.as_user('00000000-0000-4000-8000-000000007001');
set local role authenticated;
select t.ok(public.hold_my_chat_copies(), 'the previous browser can reserve deletion before clearing an own home');
reset role;
update private.solo_account_deletions set started_at = now() - interval '1 day' where household_id = current_setting('t.first_household');

select t.as_user('00000000-0000-4000-8000-000000007002');
set local role authenticated;
select t.refused('select public.accept_invite(current_setting(''t.first_invite''))', 'invite_used', 'an invite stays closed during a long cleanup or retry');
reset role;
select t.ok(private.household_of(t.person('00000000-0000-4000-8000-000000007002')) is null, 'the refused invite leaves the account unattached');
select t.refused('update public.people set joined = true where household_id = current_setting(''t.first_household'') and not joined', 'invite_used', 'the joined membership write itself is guarded');

select t.as_user('00000000-0000-4000-8000-000000007001');
set local role authenticated;
select t.ok(public.hold_my_chat_copies(current_setting('t.first_household')), 'the current browser can resume an own-home cleanup');
select t.ok(public.begin_solo_account_deletion(current_setting('t.first_household')), 'the server can resume the same member''s reservation');
reset role;
select t.ok((select started_at = now() - interval '1 day' from private.solo_account_deletions where household_id = current_setting('t.first_household')), 'a retry keeps the original durable reservation');

select t.as_user('00000000-0000-4000-8000-000000007002');
set local role authenticated;
select public.accept_invite(current_setting('t.next_invite'));
reset role;
select t.ok(private.household_of(t.person('00000000-0000-4000-8000-000000007002')) = current_setting('t.next_household'), 'an open household accepts an invited partner');
select t.as_user('00000000-0000-4000-8000-000000007003');
set local role authenticated;
select t.refused('select public.begin_solo_account_deletion(current_setting(''t.next_household''))', 'profile_changed', 'a completed join prevents solo retirement');
select t.refused('select public.hold_my_chat_copies(current_setting(''t.next_household''))', 'profile_changed', 'a completed join also prevents own-home cleanup');
reset role;
select t.ok(not exists (select 1 from private.solo_account_deletions d where d.household_id = current_setting('t.next_household')), 'the shared profile remains open');

select t.as_user('00000000-0000-4000-8000-000000007001');
set local role authenticated;
select t.ok(public.delete_my_account() ->> 'ok' = 'true', 'the member can finish deleting the reserved household');
reset role;
select t.ok(not exists (select 1 from private.solo_account_deletions d where d.household_id = current_setting('t.first_household')), 'removing the household clears its reservation');

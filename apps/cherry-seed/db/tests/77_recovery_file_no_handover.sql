-- The account of a couple whose owner leaves (0117): it goes on with the partner only when nobody ever
-- downloaded its recovery file. Emptying the account at the home is tested in odp-managed/leave.test.ts.
-- And the operation through which an assistant changes the words of a profile.

create function t.owner() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-000000007701'::uuid $$;
create function t.partner() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-000000007702'::uuid $$;
create function t.home_of(id uuid) returns text language sql stable as $$ select private.household_of(t.person(id)) $$;
create function t.delete_account(id uuid) returns void language plpgsql as $$
begin perform t.as_user(id); set local role authenticated; perform public.delete_my_account(); reset role; end $$;
grant execute on all functions in schema t to anon, authenticated, service_role;

select t.user(t.owner(), 'owner77@test.invalid', 'Oliver', 35);
select t.user(t.partner(), 'partner77@test.invalid', 'Paulina', 33);
do $$
declare token text;
begin
  perform t.as_user(t.owner());
  set local role authenticated;
  perform public.finish_wizard(
    '{"kind":"couple","me":{"genders":["Man"]},"partners":[{"name":"Paulina","genders":["Woman"]}]}',
    t.listing(array['women'], array['social', 'invite_single'], array['vrchat'], 'Oliver and Paulina 77'));
  token := public.my_invites() -> 0 ->> 'token';
  perform t.as_user(t.partner());
  perform public.accept_invite(token);
  reset role;
end
$$;
insert into public.odp_managed_accounts (user_id, did, handle, encrypted_secret)
values (t.owner(), 'did:plc:oliveraaaaaaaaaaaaaaaaaa', 'oliver77.test.invalid', 'sealed');
insert into public.odp_profile_links (household_id, did, profile_uri, listing_uri, author_user_id)
select t.home_of(t.owner()), d, s || '.profile/self', s || '.listing/2222222222222', t.owner()
from (select d, 'at:space/' || d || '/com.opendatingprotocol.datingSpace/profile/' || d || '/com.opendatingprotocol' as s
      from (values ('did:plc:oliveraaaaaaaaaaaaaaaaaa')) v (d)) x;

create function t.goes_on() returns boolean language sql stable as $$
  select public.shared_account(t.owner()) = '{"did": "did:plc:oliveraaaaaaaaaaaaaaaaaa", "email": "partner77@test.invalid"}'
$$;
create function t.is_emptied() returns boolean language sql stable as $$
  select public.shared_account(t.owner()) = '{"did": "did:plc:oliveraaaaaaaaaaaaaaaaaa", "email": null}'
$$;

select t.ok(t.goes_on(), 'without a recovery file the partner goes on with the account');

-- Asks that gave nothing change nothing
insert into private.recovery_exports (user_id, outcome) values (t.owner(), 'failed'), (t.owner(), 'refused_limit'), (t.owner(), 'refused_sign_in_too_old');
insert into private.recovery_exports (user_id, outcome, asked_at) values (t.owner(), 'handing_out', now() - interval '6 minutes');
select t.ok(t.goes_on(), 'nor does an ask that gave no file');
-- The partner's own old file is of another account
insert into private.recovery_exports (user_id, outcome, asked_at) values (t.partner(), 'given', now() - interval '9 days');
select t.ok(t.goes_on(), 'nor a file the partner once had');

savepoint now_given;
select public.claim_recovery_export(t.owner());
select t.ok(t.is_emptied(), 'a file that is handed out at this moment counts already');
rollback to savepoint now_given;

-- Nobody wrote down who got the file of an account from before 2026-12-10
savepoint older;
update public.odp_managed_accounts set created_at = '2026-12-09 23:59+00' where user_id = t.owner();
select t.ok(t.is_emptied(), 'an account from before the list of given files counts as if it was given');
update public.odp_managed_accounts set created_at = '2026-12-10 00:00+00' where user_id = t.owner();
select t.ok(t.goes_on(), 'a newer one goes by the list');
rollback to savepoint older;

savepoint given;
insert into private.recovery_exports (user_id, outcome, asked_at) values (t.owner(), 'given', now() - interval '40 days');
select t.ok(t.is_emptied(), 'once the owner has the file, nobody goes on with the account');
select t.delete_account(t.owner());
select t.ok(not exists (select 1 from public.odp_managed_accounts m where m.user_id = t.partner()), 'its password is not kept for the partner');
select t.ok(not exists (select 1 from public.odp_profile_links l where l.household_id = t.home_of(t.partner())), 'the profile has no account and gets a new one');
select t.ok(t.home_of(t.partner()) is not null and exists (select 1 from public.listings l where l.household_id = t.home_of(t.partner())), 'and the profile itself stays with the partner');
rollback to savepoint given;

select t.delete_account(t.owner());
select t.ok(exists (select 1 from public.odp_managed_accounts m join public.odp_profile_links l on l.author_user_id = m.user_id and l.did = m.did
                    where m.user_id = t.partner() and l.household_id = t.home_of(t.partner())), 'without the file the account and the profile are the partner''s');
select t.ok(not has_function_privilege('authenticated', 'private.account_heir(text, text)', 'execute'), 'members cannot ask who would go on with it');

-- The assistant's changes reach the server under one name, with the same permission as before, and the server
-- may run each of the five with the assistant's key
select t.user('00000000-0000-4000-8000-000000007703', 'rosa77@test.invalid', 'Rosa', 31);
select t.as_user('00000000-0000-4000-8000-000000007703');
set local role authenticated;
select public.finish_wizard('{"kind":"couple","me":{"genders":["Woman"]},"partners":[{"name":"Tom","genders":["Man"]}]}',
  t.listing(array['women'], array['social'], array['vrchat'], 'Rosa and Tom 77'));
select public.set_mandate('{"browse":true,"post_listings":true}');
select set_config('t.key', public.rotate_assistant_key(), false);
reset role;
select set_config('t.li', id, false), set_config('t.hh', household_id, false) from public.listings where headline = 'Rosa and Tom 77';
select set_config('t.words', t.listing(array['women'], array['social'], array['vrchat'], 'New words 77')::text, false);
select set_config('t.tom', id, false) from public.people where household_id = current_setting('t.hh') and name = 'Tom';
set local role service_role;
select public.finish_assistant_home_operation((j ->> 'user_id')::uuid, j ->> 'person_id', 'change', 'succeeded')
  from public.prepare_assistant_home_operation(current_setting('t.key'), 'change') j;
select public.edit_listing(current_setting('t.li'), current_setting('t.words')::jsonb, current_setting('t.key'));
select public.remove_listing(current_setting('t.li'), current_setting('t.key'));
select public.update_profile(p_about => 'We dance', p_key => current_setting('t.key'));
select public.update_partner(p_person_id => current_setting('t.tom'), p_name => 'Tomas', p_key => current_setting('t.key'));
reset role;
select t.ok((select l.headline || ' ' || l.status || ' ' || l.posted_via || ' ' || h.about || ' ' || h.display_name
             from public.listings l join public.households h on h.id = l.household_id where l.id = current_setting('t.li'))
            = 'New words 77 off assistant We dance Rosa and Tomas', 'the server makes each change with the key');
set local role service_role;
select public.turn_back_on(current_setting('t.li'), current_setting('t.key'));
reset role;
select t.ok((select status from public.listings where id = current_setting('t.li')) = 'on', 'and shows the profile again');
select t.ok((select string_agg(operation || ' ' || outcome, ', ' order by id) from private.assistant_home_audit
             where user_id = '00000000-0000-4000-8000-000000007703') = 'change started, change succeeded', 'and it is written down');
select t.refused($q$select public.prepare_assistant_home_operation(current_setting('t.key'), 'anything')$q$, 'bad_input', 'no other name is taken');
select t.ok(not has_function_privilege('anon', 'public.prepare_assistant_home_operation(text, text)', 'execute')
            and not has_function_privilege('authenticated', 'public.prepare_assistant_home_operation(text, text)', 'execute'), 'only the server may ask');
update public.mandates set post_listings = false where person_id = (select person_id from public.accounts where user_id = '00000000-0000-4000-8000-000000007703');
select t.refused($q$select public.prepare_assistant_home_operation(current_setting('t.key'), 'change')$q$, 'not_permitted', 'without "create profiles" the assistant changes nothing');

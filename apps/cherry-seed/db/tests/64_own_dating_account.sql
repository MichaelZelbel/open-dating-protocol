-- 0106: a person uses the dating account they already have. One account per login and one login per
-- account, never a second one beside it, and what other people decided about a profile stays with it.
select set_config('t.mine', 'did:plc:mineaaaaaaaaaaaaaaaaaaaa', true);
select set_config('t.other', 'did:plc:otheraaaaaaaaaaaaaaaaaaa', true);
select set_config('t.kept', 'did:plc:keptaaaaaaaaaaaaaaaaaaaa', true);
select t.user('00000000-0000-4000-8000-000000006401', 'returning@test.invalid', 'Robin');
select t.user('00000000-0000-4000-8000-000000006402', 'somebody@test.invalid', 'Sam');
select t.user('00000000-0000-4000-8000-000000006403', 'kept@test.invalid', 'Kim');

-- only the server's functions write a connection; a member may ask what is true for themselves
select t.ok(not has_table_privilege('authenticated', 'public.odp_connected_accounts', 'select')
  and not has_table_privilege('anon', 'public.odp_connected_accounts', 'select'),
  'the browser cannot read who connected which account');
select t.ok(not has_function_privilege('authenticated', 'public.connect_odp_account(uuid,text)', 'execute')
  and not has_function_privilege('authenticated', 'public.link_odp_connected_profile(uuid,text,text,text)', 'execute')
  and not has_function_privilege('anon', 'public.my_odp_account()', 'execute'),
  'the browser cannot connect or link an account itself');
select t.as_user('00000000-0000-4000-8000-000000006401');
set local role authenticated;
select t.ok(public.my_odp_account() is null, 'a new member has no account yet');
reset role;

-- connecting
select t.ok(public.connect_odp_account('00000000-0000-4000-8000-000000006401', current_setting('t.mine')) = 'connected',
  'a member connects their account');
select t.ok(public.connect_odp_account('00000000-0000-4000-8000-000000006401', current_setting('t.mine')) = 'connected',
  'connecting the same account again is harmless');
update public.odp_connected_accounts set connected_at = now() - interval '3 days' where user_id = '00000000-0000-4000-8000-000000006401';
select public.connect_odp_account('00000000-0000-4000-8000-000000006401', current_setting('t.mine'));
select t.ok((select connected_at = now() - interval '3 days' from public.odp_connected_accounts where user_id = '00000000-0000-4000-8000-000000006401'),
  'allowing it again on another device is not a new connection');
select public.connect_odp_account('00000000-0000-4000-8000-000000006401', current_setting('t.other'));
select t.ok((select connected_at = now() and did = current_setting('t.other') from public.odp_connected_accounts where user_id = '00000000-0000-4000-8000-000000006401'),
  'another account is one, while there is no profile yet');
select public.connect_odp_account('00000000-0000-4000-8000-000000006401', current_setting('t.mine'));
select t.ok(public.connect_odp_account('00000000-0000-4000-8000-000000006402', current_setting('t.mine')) = 'other_person',
  'an account somebody else connected is refused');
select t.ok((select count(*) = 1 from public.odp_connected_accounts
  where user_id in ('00000000-0000-4000-8000-000000006401', '00000000-0000-4000-8000-000000006402', '00000000-0000-4000-8000-000000006403')), 'a refusal writes nothing');
select t.refused($$select public.connect_odp_account('00000000-0000-4000-8000-000000006402', 'https://10.0.0.8')$$,
  'A login and an account are needed', 'an address is not an account');
select t.as_user('00000000-0000-4000-8000-000000006401');
set local role authenticated;
select t.ok(public.my_odp_account() = jsonb_build_object('did', current_setting('t.mine'), 'state', 'own'),
  'the member is told the account is their own');
reset role;

-- never a second account
select t.refused($$insert into public.odp_managed_accounts(user_id, handle, encrypted_secret)
  values ('00000000-0000-4000-8000-000000006401', 'c-test.example.com', 'sealed')$$,
  'own_account', 'a member with a connected account never gets one from the app');

-- an account the app keeps
insert into public.odp_managed_accounts(user_id, did, handle, encrypted_secret)
  values ('00000000-0000-4000-8000-000000006403', current_setting('t.kept'), 'c-kept.example.com', 'sealed');
select t.as_user('00000000-0000-4000-8000-000000006403');
set local role authenticated;
select t.ok(public.my_odp_account()->>'state' = 'managed', 'an account the app keeps is as before');
reset role;
select t.ok(public.connect_odp_account('00000000-0000-4000-8000-000000006402', current_setting('t.kept')) = 'other_person',
  'an account the app keeps for somebody else is refused');
select t.ok(public.connect_odp_account('00000000-0000-4000-8000-000000006403', current_setting('t.other')) = 'other_account',
  'a member with an account does not swap it for another one');
select t.as_user('00000000-0000-4000-8000-000000006403');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['friendship'], array['vrchat'], 'Kim in VR'));
reset role;
select set_config('t.kim', private.household_of(t.person('00000000-0000-4000-8000-000000006403')), true);
insert into public.odp_profile_links(household_id, did, profile_uri, listing_uri, author_user_id, space_uri)
  select current_setting('t.kim'), current_setting('t.kept'), space || '/' || current_setting('t.kept') || '/com.opendatingprotocol.profile/self',
    space || '/' || current_setting('t.kept') || '/com.opendatingprotocol.listing/2222222222222',
    '00000000-0000-4000-8000-000000006403', space
  from (select 'at:space/' || current_setting('t.kept') || '/com.opendatingprotocol.datingSpace/profile' as space) s;
select t.as_user('00000000-0000-4000-8000-000000006403');
set local role authenticated;
select t.ok(public.my_chat_copies_waiting() is null, 'the server writes the chats of an account the app keeps');
reset role;
update public.odp_managed_accounts set own_password_at = now() where user_id = '00000000-0000-4000-8000-000000006403';
select t.as_user('00000000-0000-4000-8000-000000006403');
set local role authenticated;
select t.ok(public.my_odp_account()->>'state' = 'own_password', 'the owner chose a password: the member is told');
select t.ok(public.my_chat_copies_waiting() is not null, 'from then on their own browser writes the chats');
reset role;
select t.ok(not private.chat_copies_managed(current_setting('t.kim')), 'and the server does not try');
select t.ok(public.connect_odp_account('00000000-0000-4000-8000-000000006403', current_setting('t.kept')) = 'connected',
  'the member allows the app again');
select t.as_user('00000000-0000-4000-8000-000000006403');
set local role authenticated;
select t.ok(public.my_odp_account()->>'state' = 'own', 'from then on the account is the member''s own');
reset role;
select t.ok((select encrypted_secret = 'sealed' and own_password_at is not null from public.odp_managed_accounts
  where user_id = '00000000-0000-4000-8000-000000006403'), 'the stored row is kept');

-- another home's list had brought the returning person's profile here before they came
select set_config('t.home', 'https://accounts.home-c.example.com', true);
select set_config('t.pid', 'b24a6538-0fa8-4e4a-a398-c4a9adef03ad', true);
select set_config('t.run', public.claim_odp_home(current_setting('t.home'))->>'run', true);
select set_config('t.projection', '{
  "listingKey":"2222222222222", "coverRevision":"current", "coverKind":"photo",
  "household":{"kind":"single", "display_name":"Robin", "about":"Listed elsewhere", "example":false},
  "people":[{"memberKey":"robin","name":"Robin","age":30,"genders":["Woman"],"boundaries":[],"interests":[]}],
  "listing":{"meet":["Man"],"couple_mix":[],"open_to":["friendship"],"places":["vrchat"],"headline":"Robin in VR",
  "note":"", "boundaries":[], "timing":{"kind":"open"}}
}', true);
delete from public.odp_connected_accounts where user_id = '00000000-0000-4000-8000-000000006401';
select public.note_odp_home_event(current_setting('t.home'), current_setting('t.run')::uuid, 1,
  current_setting('t.pid')::uuid, current_setting('t.mine'));
select public.project_odp_home_profile(current_setting('t.home'), current_setting('t.run')::uuid,
  current_setting('t.pid')::uuid, current_setting('t.mine'), 'read', current_setting('t.projection')::jsonb);
select set_config('t.imported', (select household_id from public.odp_profile_links
  where did = current_setting('t.mine') and source_home is not null), true);
select t.ok(current_setting('t.imported') <> '', 'the other home''s list shows the profile');
select t.ok(public.connect_odp_account('00000000-0000-4000-8000-000000006401', current_setting('t.mine')) = 'connected',
  'being listed from elsewhere does not stop the owner from connecting');

-- Sam makes a profile and blocks the listed one; it was also reported, and it is held
select t.as_user('00000000-0000-4000-8000-000000006402');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Woman'], array['friendship'], array['vrchat'], 'Sam in VR'));
reset role;
select t.refused($$insert into public.likes(id, from_household_id, to_household_id, listing_id)
  select 'lk_own_account', private.household_of(t.person('00000000-0000-4000-8000-000000006402')), l.household_id, l.id
  from public.listings l where l.household_id = current_setting('t.imported')$$,
  'imported_profile', 'a listed profile has no likes that could get lost when its owner comes');
insert into public.blocks(household_id, blocked_household_id, blocked_by)
  select private.household_of(t.person('00000000-0000-4000-8000-000000006402')), current_setting('t.imported'),
    t.person('00000000-0000-4000-8000-000000006402');
insert into public.reports(id, reported_household_id, reported_name, reason)
  values ('rp_own_account', current_setting('t.imported'), 'Robin', 'A test report');
update public.households set held_at = now(), held_reason = 'A test hold', held_by = 'operator'
  where id = current_setting('t.imported');

select t.as_user('00000000-0000-4000-8000-000000006401');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['friendship'], array['vrchat'], 'Robin in VR'));
reset role;
select set_config('t.robin', private.household_of(t.person('00000000-0000-4000-8000-000000006401')), true);
select set_config('t.sam', private.household_of(t.person('00000000-0000-4000-8000-000000006402')), true);
select set_config('t.listing', 'at:space/' || current_setting('t.mine') ||
  '/com.opendatingprotocol.datingSpace/profile/' || current_setting('t.mine') ||
  '/com.opendatingprotocol.listing/2222222222222', true);

-- linking: only the member's own profile and only the account they connected
select t.ok(public.link_odp_connected_profile('00000000-0000-4000-8000-000000006402', current_setting('t.sam'),
  current_setting('t.mine'), current_setting('t.listing')) = 'not_connected', 'an account the member did not connect is not linked');
select t.ok(public.link_odp_connected_profile('00000000-0000-4000-8000-000000006401', current_setting('t.sam'),
  current_setting('t.mine'), current_setting('t.listing')) = 'not_connected', 'the profile of somebody else is not linked');
select t.ok((select source_home is not null from public.odp_profile_links where did = current_setting('t.mine')),
  'a refusal changes nothing');
select t.ok(public.link_odp_connected_profile('00000000-0000-4000-8000-000000006401', current_setting('t.robin'),
  current_setting('t.mine'), current_setting('t.listing')) = 'linked', 'the connected account becomes the member''s profile');
select t.ok((select household_id = current_setting('t.robin') and source_home is null
    and author_user_id = '00000000-0000-4000-8000-000000006401' and not active
    and space_uri = 'at:space/' || current_setting('t.mine') || '/com.opendatingprotocol.datingSpace/profile'
  from public.odp_profile_links where did = current_setting('t.mine')), 'the link names the member and the account''s own Space');
select t.ok(not exists (select 1 from public.households where id = current_setting('t.imported')),
  'the entry from the other home is gone: one person, one profile');
select t.ok(exists (select 1 from public.blocks where household_id = current_setting('t.sam')
  and blocked_household_id = current_setting('t.robin')), 'who blocked the person still does');
select t.ok((select reported_household_id = current_setting('t.robin') from public.reports where id = 'rp_own_account'),
  'a report stays with the person');
select t.ok((select held_at is not null and held_reason = 'A test hold' from public.households
  where id = current_setting('t.robin')), 'a held profile does not get free by connecting');
select t.ok(public.link_odp_connected_profile('00000000-0000-4000-8000-000000006401', current_setting('t.robin'),
  current_setting('t.mine'), current_setting('t.listing')) = 'linked', 'linking again is harmless');

-- the other home's list does not take the profile back, nor add it a second time
select public.project_odp_home_profile(current_setting('t.home'), current_setting('t.run')::uuid,
  current_setting('t.pid')::uuid, current_setting('t.mine'), 'read', current_setting('t.projection')::jsonb);
select t.ok((select count(*) = 1 and bool_and(source_home is null) from public.odp_profile_links
  where did = current_setting('t.mine')), 'the member''s own link stays the only one');
delete from public.odp_profile_links where did = current_setting('t.mine');
select public.project_odp_home_profile(current_setting('t.home'), current_setting('t.run')::uuid,
  current_setting('t.pid')::uuid, current_setting('t.mine'), 'read', current_setting('t.projection')::jsonb);
select t.ok(not exists (select 1 from public.odp_profile_links where did = current_setting('t.mine')),
  'a connected account that is not linked yet is not listed by another home either');

-- leaving frees the account
delete from auth.users where id = '00000000-0000-4000-8000-000000006401';
select t.ok(not exists (select 1 from public.odp_connected_accounts where did = current_setting('t.mine')),
  'a deleted login keeps no connection');

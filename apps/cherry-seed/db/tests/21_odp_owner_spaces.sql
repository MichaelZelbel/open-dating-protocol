select t.user('00000000-0000-4000-8000-0000000000c1', 'owner@test.invalid', 'Owner');
select t.user('00000000-0000-4000-8000-0000000000c2', 'viewer@test.invalid', 'Viewer');
select t.user('00000000-0000-4000-8000-0000000000c3', 'outside@test.invalid', 'Outside');
select t.as_user('00000000-0000-4000-8000-0000000000c1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Owner in VR'));
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000c2');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Woman'], array['dating'], array['vrchat'], 'Viewer in VR'));
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000c3');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Woman'], array['dating'], array['vrchat'], 'Outside in VR'));
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction

select set_config('t.owner_id', (select household_id from public.people
  where id = t.person('00000000-0000-4000-8000-0000000000c1')), true);
select set_config('t.owner_did', 'did:plc:abcdefghijklmnopqrstuvwx', true);
select set_config('t.owner_space', 'at:space/' || current_setting('t.owner_did') ||
  '/com.opendatingprotocol.datingSpace/profile', true);
select set_config('t.shared_profile', 'at:space/did:plc:d3dxmnets3bsqzyrkuja6alw/com.opendatingprotocol.datingSpace/main/'
  || current_setting('t.owner_did') || '/com.opendatingprotocol.profile/self', true);
select set_config('t.shared_listing', replace(current_setting('t.shared_profile'), 'profile/self', 'listing/2222222222222'), true);
insert into public.odp_managed_accounts(user_id, did, handle, encrypted_secret)
values ('00000000-0000-4000-8000-0000000000c1', current_setting('t.owner_did'), 'owner.test.invalid', 'encrypted-test-fixture');
select t.ok(
  (select sharing_mode = 'cherishly-only' and sharing_app_ids = '{cherishly}'
   from public.odp_managed_accounts where did = current_setting('t.owner_did')),
  'new managed owner settings default to Cherishly only'
);
insert into public.odp_profile_links(household_id, did, profile_uri, listing_uri, author_user_id, active)
values (current_setting('t.owner_id'), current_setting('t.owner_did'),
  current_setting('t.shared_profile'), current_setting('t.shared_listing'),
  '00000000-0000-4000-8000-0000000000c1', true);
delete from private.publish_guards; -- a profile with a gallery waits for its pictures: the 30-second guard cannot pass inside one transaction

select t.ok(public.relink_odp_owner_space(
  current_setting('t.owner_id'), '00000000-0000-4000-8000-0000000000c1', current_setting('t.owner_did'),
  current_setting('t.shared_profile'), current_setting('t.shared_listing'), current_setting('t.owner_space'),
  current_setting('t.owner_space') || '/' || current_setting('t.owner_did') || '/com.opendatingprotocol.listing/2222222222222'
), 'operator retains the same stable app IDs when relinking a verified owner Space');
select t.ok(
  (select space_uri = current_setting('t.owner_space') and legacy_profile_uri = current_setting('t.shared_profile')
    and active from public.odp_profile_links where household_id = current_setting('t.owner_id')),
  'old addresses remain resumable until remote retirement succeeds'
);
select public.inactivate_odp_profile_if_current(current_setting('t.owner_id'), current_setting('t.shared_listing'));
select t.ok((select active from public.odp_profile_links where household_id = current_setting('t.owner_id')),
  'a late removal from the shared feed cannot purge the new owner Space');
select set_config('t.claim', public.claim_odp_owner_migration('00000000-0000-4000-8000-0000000000c1')::text, true);
select t.ok(public.claim_odp_owner_migration('00000000-0000-4000-8000-0000000000c1') is null, 'parallel mutations cannot interleave');
select public.finish_odp_owner_migration('00000000-0000-4000-8000-0000000000c1', current_setting('t.claim')::uuid);

select t.as_user('00000000-0000-4000-8000-0000000000c2');
set local role authenticated;
select t.ok(
  public.my_visible_odp_owner_media(current_setting('t.owner_id'))->>'space_uri' = current_setting('t.owner_space'),
  'eligible viewer can fetch media by Cherishly household only'
);
select t.refused('select public.claim_odp_owner_migration(''00000000-0000-4000-8000-0000000000c1'')', 'permission denied',
  'browser cannot claim an operator mutation');
select t.refused('select sharing_client_ids from public.odp_managed_accounts', 'permission denied',
  'browser cannot access the private account and sharing rows');
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000c3');
set local role authenticated;
select t.ok(public.my_visible_odp_owner_media(current_setting('t.owner_id')) is null, 'ineligible viewer cannot open the gallery');
reset role;
select t.as_anon();
set local role anon;
select t.refused('select public.my_visible_odp_owner_media(current_setting(''t.owner_id''))', 'permission denied',
  'signed-out visitors cannot open real profile media');
reset role;
select public.inactivate_odp_profile(current_setting('t.owner_id'));
select t.as_user('00000000-0000-4000-8000-0000000000c2');
set local role authenticated;
select t.ok(public.my_visible_odp_owner_media(current_setting('t.owner_id')) is null, 'inactivated owner Space cannot open its gallery');
reset role;


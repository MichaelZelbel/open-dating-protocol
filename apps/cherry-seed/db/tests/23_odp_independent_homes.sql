select set_config('t.home_a','https://accounts.home-a.example.com',true);
select set_config('t.home_b','https://accounts.home-b.example.com',true);
select set_config('t.did','did:plc:abcdefghijklmnopqrstuvwx',true);
select set_config('t.id','a24a6538-0fa8-4e4a-a398-c4a9adef03ad',true);
select set_config('t.a_run',public.claim_odp_home(current_setting('t.home_a'))->>'run',true);
select set_config('t.b_run',public.claim_odp_home(current_setting('t.home_b'))->>'run',true);
select set_config('t.projection', '{
  "listingKey":"2222222222222", "coverRevision":"current", "coverKind":"photo",
  "household":{"kind":"single", "display_name":"Example owner from Open Meet", "about":"A public park fan", "example":true},
  "people":[{"memberKey":"owner","name":"Fictional member","age":30,"genders":["Woman"],"boundaries":[],"interests":[]}],
  "listing":{"meet":["Man"],"couple_mix":[],"open_to":["friendship"],"places":["vrchat"],"headline":"Fictional visit",
  "note":"Demo only", "boundaries":[], "timing":{"kind":"open"}}
}', true);

select public.note_odp_home_event(current_setting('t.home_a'),current_setting('t.a_run')::uuid,6,
  current_setting('t.id')::uuid,current_setting('t.did'));
select public.note_odp_home_event(current_setting('t.home_b'),current_setting('t.b_run')::uuid,2,
  current_setting('t.id')::uuid,current_setting('t.did'));
select public.project_odp_home_profile(current_setting('t.home_a'),current_setting('t.a_run')::uuid,
  current_setting('t.id')::uuid,current_setting('t.did'),'read',current_setting('t.projection')::jsonb);
select set_config('t.household',(select household_id from public.odp_profile_links
  where did = current_setting('t.did')),true);
select t.ok((select display_name = 'Example owner from Open Meet' and example from public.households
  where id = current_setting('t.household')), 'the remote profile and example flag are projected into Browse tables');
select t.ok((select status = 'on' and places = '{vrchat}' from public.listings
  where household_id = current_setting('t.household')), 'an authorized remote listing can be shown in Browse');
select t.user('00000000-0000-4000-8000-0000000000e1', 'remote-viewer@test.invalid', 'Viewer');
select t.as_user('00000000-0000-4000-8000-0000000000e1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Woman'],array['friendship'],array['vrchat'],'Viewer in VR'));
select t.ok(exists (select 1 from jsonb_array_elements(public.browse_view()->'state'->'households') h
  where h->>'id' = current_setting('t.household')), 'signed-in matching viewer sees the remote fictional profile in Browse');
select t.ok(public.my_visible_odp_owner_media(current_setting('t.household'))->>'source_home' = current_setting('t.home_a'),
  'a matching viewer can read media using the authorizing home');
select t.refused(format('select public.report_household(%L, %L)',
  current_setting('t.household'), 'This is a fictional sample.'), 'fictional_profile',
  'even a matching viewer cannot report an imported fictional profile');
reset role;
select t.as_anon();
set local role anon;
select t.ok(not exists (select 1 from jsonb_array_elements(public.browse_view()->'state'->'households') h
  where h->>'id' = current_setting('t.household')), 'the public Browse feed cannot expose a remote Space profile');
reset role;
select t.ok(not has_function_privilege('authenticated',
  'public.project_odp_home_profile(text,uuid,uuid,text,text,jsonb)','EXECUTE'),
  'browser visitors cannot write the discovery index');

select public.note_odp_home_event(current_setting('t.home_b'),current_setting('t.b_run')::uuid,3,
  current_setting('t.id')::uuid,null);
select t.ok(private.odp_profile_active(current_setting('t.household')),
  'a tombstone from another home cannot revoke an identical opaque profile ID');
select public.project_odp_home_profile(current_setting('t.home_a'),current_setting('t.a_run')::uuid,
  current_setting('t.id')::uuid,current_setting('t.did'),'retry');
select t.ok(private.odp_profile_active(current_setting('t.household')),
  'a transient PDS failure is not recorded as a revocation');

select public.note_odp_home_event(current_setting('t.home_a'),current_setting('t.a_run')::uuid,7,
  current_setting('t.id')::uuid,null);
select t.ok(not private.odp_profile_active(current_setting('t.household')),
  'a tombstone hides the matching source immediately');
select t.ok((select about = '' from public.households where id = current_setting('t.household')),
  'the tombstone purges copied profile text');
select t.ok((select cover_revision is null and cover_kind is null from public.odp_profile_links
  where household_id = current_setting('t.household')), 'the tombstone purges the cached media pointer');
select public.project_odp_home_profile(current_setting('t.home_a'),current_setting('t.a_run')::uuid,
  current_setting('t.id')::uuid,current_setting('t.did'),'read',current_setting('t.projection')::jsonb);
select t.ok(not private.odp_profile_active(current_setting('t.household')),
  'a late response cannot restore an earlier grant');

select public.note_odp_home_event(current_setting('t.home_a'),current_setting('t.a_run')::uuid,8,
  current_setting('t.id')::uuid,current_setting('t.did'));
select public.project_odp_home_profile(current_setting('t.home_a'),current_setting('t.a_run')::uuid,
  current_setting('t.id')::uuid,current_setting('t.did'),'read',current_setting('t.projection')::jsonb);
select t.ok(private.odp_profile_active(current_setting('t.household')), 'fresh authorization can re-share the same profile');
select t.ok((select cursor = 8 from private.odp_home_sync where origin = current_setting('t.home_a'))
  and (select cursor = 3 from private.odp_home_sync where origin = current_setting('t.home_b')),
  'independent homes retain their own cursors');

select public.note_odp_home_event(current_setting('t.home_b'),current_setting('t.b_run')::uuid,4,
  current_setting('t.id')::uuid,current_setting('t.did'));
select public.project_odp_home_profile(current_setting('t.home_a'),current_setting('t.a_run')::uuid,
  current_setting('t.id')::uuid,current_setting('t.did'),'unavailable');
select public.project_odp_home_profile(current_setting('t.home_b'),current_setting('t.b_run')::uuid,
  current_setting('t.id')::uuid,current_setting('t.did'),'read',current_setting('t.projection')::jsonb);
select t.ok((select source_home = current_setting('t.home_b') and active from public.odp_profile_links
  where household_id = current_setting('t.household')), 'a new authorized home can restore the same Browse address immediately');
select public.note_odp_home_event(current_setting('t.home_a'),current_setting('t.a_run')::uuid,9,
  current_setting('t.id')::uuid,null);
select t.ok(private.odp_profile_active(current_setting('t.household')),
  'the former home cannot revoke the moved profile');

select t.ok(jsonb_array_length(public.odp_home_refresh(current_setting('t.home_b'),
  current_setting('t.b_run')::uuid)) = 0, 'a refresh picks each discovered profile once per run');
select t.ok(not has_function_privilege('authenticated','public.reset_odp_home(text)','EXECUTE'),
  'ordinary users cannot reset a home index');
select t.ok(public.reset_odp_home(current_setting('t.home_a')), 'restore reset finds the configured origin');
select t.ok((select cursor = 0 and run_id is null from private.odp_home_sync
  where origin = current_setting('t.home_a')), 'restore reset cancels the old lease and rewinds this home');
select t.ok((select cursor = 4 and run_id is not null from private.odp_home_sync
  where origin = current_setting('t.home_b')) and private.odp_profile_active(current_setting('t.household')),
  'resetting the former home leaves the active destination and cursor in place');
select t.ok(public.reset_odp_home(current_setting('t.home_b')), 'the destination home can be cold restored');
select t.ok(not private.odp_profile_active(current_setting('t.household')), 'reset hides projections pending fresh authorization');
select t.refused(format('select public.project_odp_home_profile(%L,%L,%L,%L,%L,%L)',
  current_setting('t.home_b'), current_setting('t.b_run'), current_setting('t.id'),
  current_setting('t.did'), 'read', current_setting('t.projection')),
  'Open Dating home lease changed', 'a pre-restore worker cannot bring a card back');
select set_config('t.b_after_restore',public.claim_odp_home(current_setting('t.home_b'))->>'run',true);
select public.note_odp_home_event(current_setting('t.home_b'),current_setting('t.b_after_restore')::uuid,1,
  current_setting('t.id')::uuid,current_setting('t.did'));
select public.project_odp_home_profile(current_setting('t.home_b'),current_setting('t.b_after_restore')::uuid,
  current_setting('t.id')::uuid,current_setting('t.did'),'read',current_setting('t.projection')::jsonb);
select t.ok(private.odp_profile_active(current_setting('t.household')),
  'replay of the older backup sequence can publish the same Browse address with current permission');

select set_config('t.local_household',(select household_id from public.people
  where id = t.person('00000000-0000-4000-8000-0000000000e1')),true);
select set_config('t.local_did','did:plc:zyxwvutsrqponmlkjihgfedc',true);
select set_config('t.local_space','at:space/' || current_setting('t.local_did') ||
  '/com.opendatingprotocol.datingSpace/profile',true);
insert into public.odp_profile_links(household_id,did,space_uri,profile_uri,listing_uri)
values (current_setting('t.local_household'),current_setting('t.local_did'),current_setting('t.local_space'),
  current_setting('t.local_space') || '/' || current_setting('t.local_did') || '/com.opendatingprotocol.profile/self',
  current_setting('t.local_space') || '/' || current_setting('t.local_did') || '/com.opendatingprotocol.listing/2222222222222');
select public.note_odp_home_event(current_setting('t.home_b'),current_setting('t.b_after_restore')::uuid,2,
  '440aedec-ded6-4fb0-ad00-cf9e9faae7a8',current_setting('t.local_did'));
select public.project_odp_home_profile(current_setting('t.home_b'),current_setting('t.b_after_restore')::uuid,
  '440aedec-ded6-4fb0-ad00-cf9e9faae7a8',current_setting('t.local_did'),'read',current_setting('t.projection')::jsonb);
select public.note_odp_home_event(current_setting('t.home_b'),current_setting('t.b_after_restore')::uuid,3,
  '440aedec-ded6-4fb0-ad00-cf9e9faae7a8',null);
select t.ok((select source_home is null and active from public.odp_profile_links
  where household_id = current_setting('t.local_household')),
  'a remote feed cannot take over or purge an existing local profile');


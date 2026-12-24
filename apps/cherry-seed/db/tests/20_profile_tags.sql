-- Ordinary terms round-trip through the portable projection. Private choices cannot slip into
-- an ordinary portable edit.
create function t.tag_test_person(u uuid, email text, name text, gender text, meet text) returns text
language plpgsql as $$
declare
  hh text;
  did text := 'did:plc:' || lower(name) || 'fixture';
begin
  perform t.user(u, email, name);
  perform t.as_user(u);
  perform public.finish_wizard(jsonb_build_object('kind', 'single', 'partners', '[]'::jsonb,
    'me', jsonb_build_object('genders', array[gender])),
    t.listing(array[meet], array['dating'], array['vrchat'], name || ' in VR'));
  hh := public.my_account() ->> 'household_id';
  insert into public.odp_profile_links(household_id, did, profile_uri, listing_uri, author_user_id)
  values (hh, did, 'at:space/did:plc:authorityfixture/com.opendatingprotocol.datingSpace/main/' ||
    did || '/com.opendatingprotocol.profile/self',
    'at:space/did:plc:authorityfixture/com.opendatingprotocol.datingSpace/main/' ||
    did || '/com.opendatingprotocol.listing/2222222222222', u);
  insert into public.odp_member_links(person_id, household_id, member_key)
  values (t.person(u), hh, name || '-member');
  return hh;
end
$$;

select set_config('t.anna', t.tag_test_person('00000000-0000-4000-8000-000000000701',
  'anna@tag.test.invalid', 'Anna', 'Woman', 'Man'), true);
select set_config('t.dan', t.tag_test_person('00000000-0000-4000-8000-000000000702',
  'dan@tag.test.invalid', 'Dan', 'Man', 'Woman'), true);
select set_config('t.annapid', t.person('00000000-0000-4000-8000-000000000701'), true);
select set_config('t.danpid', t.person('00000000-0000-4000-8000-000000000702'), true);
select set_config('t.annalight', (select id from public.listings where household_id = current_setting('t.anna')), true);
update public.people set interests = array[' hIKing ', 'Chess', 'Model Railways', 'model railways', 'Dominant']
where id = current_setting('t.annapid');
select t.ok((select tags = array['hiking', 'chess'] and interests = array['Model Railways', 'Dominant']
  from public.people where id = current_setting('t.annapid')),
  'exact ordinary labels become IDs and legacy custom words keep their spelling');
select t.ok(not exists (select 1 from private.person_intimate_tags),
  'old public text never becomes an intimate selection');

select t.as_user('00000000-0000-4000-8000-000000000701');
set local role authenticated;
select set_config('t.akey', public.rotate_assistant_key(), true);
select public.set_mandate('{"browse":true,"post_listings":true}');
select t.refused($$ select public.prepare_assistant_tag_write(current_setting('t.akey'), null, '[]') $$,
  'permission denied', 'only the Edge service prepares a canonical edit');
reset role;


select t.refused($$ select public.prepare_assistant_tag_write(current_setting('t.akey'), null, '[]') $$,
  'portable_edit_required', 'an externally managed identity needs the app');
insert into public.odp_managed_accounts(user_id,did,handle,encrypted_secret)
  values ('00000000-0000-4000-8000-000000000701', 'did:plc:annafixture', 'anna.test.invalid', 'only-test');
select t.ok(public.prepare_assistant_tag_write(current_setting('t.akey'), current_setting('t.annalight'),
    jsonb_build_array(jsonb_build_object('person_id', current_setting('t.annapid'), 'tags', array['hiking'])))
    -> 'changes' -> 0 -> 'interests' = '["Hiking", "Model Railways", "Dominant"]',
  'a portable edit is prepared for this member with the label plus untouched own terms');
select t.refused($$ select public.prepare_assistant_tag_write(current_setting('t.akey'), null,
  jsonb_build_array(jsonb_build_object('person_id', current_setting('t.danpid'), 'tags', array['hiking']))) $$,
  'not_permitted', 'the key cannot edit another member’s record');
select t.refused($$ select public.prepare_assistant_tag_write(current_setting('t.akey'), null,
  jsonb_build_array(jsonb_build_object('person_id', current_setting('t.annapid'), 'tags', array['dominant']))) $$,
  'bad_tags', 'an intimate ID cannot be copied to the portable record');
select t.refused($$ select public.prepare_assistant_tag_write(current_setting('t.akey'), null,
  jsonb_build_array(jsonb_build_object('person_id', current_setting('t.annapid'), 'interests', array['SUBMISSIVE']))) $$,
  'bad_tags', 'new private labels cannot be inserted as a public custom tag');
select t.refused($$ select public.prepare_assistant_tag_write(current_setting('t.akey'), null,
  jsonb_build_array(jsonb_build_object('person_id', current_setting('t.annapid'), 'interests',
    array['a1','a2','a3','a4','a5','a6','a7','a8','a9','a10']))) $$,
  'bad_tags', 'own words count against the same interest cap as listed ordinary tags');


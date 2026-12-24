-- This file belongs to a migration (0078_video_gate_sync_throttle.sql). The picture gate takes a
-- video as an item of its own, and a member's rescan of the shared Space is taken once a minute per
-- household, for the service role only.

select t.user('00000000-0000-4000-8000-0000000078b1', 'sync78a@test.invalid', 'Synca', 30);
select t.as_user('00000000-0000-4000-8000-0000000078b1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Synca looks for men'));
select set_config('t.shh', public.my_account() ->> 'household_id', false);
reset role;

select t.user('00000000-0000-4000-8000-0000000078b2', 'sync78b@test.invalid', 'Syncb', 30);
select t.as_user('00000000-0000-4000-8000-0000000078b2');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Woman'], array['dating'], array['vrchat'], 'Syncb looks for women'));
select set_config('t.shh2', public.my_account() ->> 'household_id', false);
reset role;

-- only the service role asks either function
select t.ok(not has_function_privilege('authenticated', 'public.claim_member_odp_sync(text)', 'execute'),
  'a member cannot claim a rescan directly');
select t.ok(not has_function_privilege('anon', 'public.claim_member_odp_sync(text)', 'execute'),
  'a visitor cannot claim a rescan');
select t.ok(has_function_privilege('service_role', 'public.claim_member_odp_sync(text)', 'execute'),
  'the service role claims rescans');
select t.ok(not has_function_privilege('authenticated', 'public.gate_owner_pictures(text, jsonb, boolean, boolean)', 'execute'),
  'a member cannot ask the picture gate directly');

-- a video is an item of its own: accepted, and answered once, under its own cid, in the order asked
select set_config('t.answer', public.gate_owner_pictures(current_setting('t.shh'),
  '[{"cid":"bafkreivideo78","kind":"video","position":0},{"cid":"bafkreiposter78","kind":"poster","position":0}]'::jsonb,
  false, false)::text, false);
select t.ok(jsonb_array_length(current_setting('t.answer')::jsonb) = 2, 'the gate answers a video and its poster');
select t.ok(current_setting('t.answer')::jsonb -> 0 ->> 'cid' = 'bafkreivideo78'
            and current_setting('t.answer')::jsonb -> 1 ->> 'cid' = 'bafkreiposter78',
  'each answer names the item it answers, in the order asked');
select t.refused($q$select public.gate_owner_pictures(current_setting('t.shh'),
  '[{"cid":"bafkreiaudio78","kind":"audio","position":0}]'::jsonb, false, false)$q$,
  'bad_input', 'a kind the gate does not know is refused');

-- one rescan a minute per household, counted from every try
select t.ok(public.claim_member_odp_sync(current_setting('t.shh')), 'the first rescan is taken');
select t.ok(not public.claim_member_odp_sync(current_setting('t.shh')), 'a second within the minute is not');
select t.ok(public.claim_member_odp_sync(current_setting('t.shh2')), 'another household has its own minute');
update private.odp_member_syncs set asked_at = now() - interval '61 seconds'
where household_id = current_setting('t.shh');
select t.ok(public.claim_member_odp_sync(current_setting('t.shh')), 'after a minute the next rescan is taken');
select t.ok(not public.claim_member_odp_sync(current_setting('t.shh')), 'and the minute starts again');
select t.ok(not public.claim_member_odp_sync(null), 'no household, no rescan');
select t.ok(not public.claim_member_odp_sync('hh_not_a_household_78'), 'an unknown household gets no rescan');

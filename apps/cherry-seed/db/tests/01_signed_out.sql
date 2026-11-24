-- Signed-out visitors walk down the street but see only the example households. A real
-- household's light is for signed-in people only, and chats for the two households in them.

select t.user('00000000-0000-4000-8000-0000000000a1', 'anna@test.invalid', 'Anna');
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.finish_wizard(
  '{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.light(array['men'], array['dating'], array['vrchat'], 'Real person here'));
select public.update_profile(p_about => 'Anna writes about herself here.');
reset role;

select t.as_anon();
set local role anon;
select t.ok(not exists (select 1 from public.households where not example), 'visitors cannot read real households');
select t.ok(not exists (select 1 from public.households where not example), 'no real household');
select t.ok(not exists (select 1 from public.lights where headline = 'Real person here'),
            'a real light is not shown to visitors');
select t.ok(not exists (select 1 from public.lights where id = 'li_sa_vr'), 'the retired old example is not on the street');
select t.ok(not exists (select 1 from public.accounts), 'no accounts');
select t.ok(not exists (select 1 from public.people where name = 'Anna'), 'no real people');
select t.ok((public.street_view() -> 'me') = 'null'::jsonb, 'nobody is signed in');
select t.ok(public.street_view()::text not like '%Real person here%', 'street view: examples only');
select t.ok(public.street_view()::text not like '%Anna writes about%', 'street view: no real profile');
select t.refused('select * from public.messages', 'permission denied', 'messages are not for visitors');
select t.refused('select * from public.conversations', 'permission denied', 'nor are conversations');
select t.refused($$select public.send_message('cv_x', 'hello')$$, 'not_signed_in', 'writing needs a sign-in');
select t.refused($$select public.block_household('hh_kit')$$, 'permission denied', 'blocking needs a sign-in');
select t.refused('select * from public.assistant_keys', 'permission denied', 'assistant keys stay unread');
select t.refused('select public.my_account()', 'permission denied', 'my_account needs a sign-in');
select t.refused($$select public.finish_wizard('{}', '{}')$$, 'permission denied', 'writing needs a sign-in');
select t.refused($$select public.send_knock('li_kit', 'We would love to meet you in VRChat soon.')$$,
                 'not_signed_in', 'knocking needs a sign-in');
reset role;

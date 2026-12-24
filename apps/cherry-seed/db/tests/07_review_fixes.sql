-- Review fixes of 2026-11-13, as they stand in the alpha: no self-claimed verification, and
-- delete account removes what the person wrote (listings, likes) while the records stay, so the
-- others' history still makes sense. (The like race is about parallel calls, which
-- one transaction cannot show; it is tested against the live API.)

select t.user('00000000-0000-4000-8000-0000000000a1', 'anna@test.invalid', 'Anna');
select t.user('00000000-0000-4000-8000-0000000000b1', 'ben@test.invalid', 'Ben', 35);
select t.user('00000000-0000-4000-8000-0000000000b2', 'bea@test.invalid', 'Bea', 33);

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.listing(array['couples'], array['talk_flirt', 'meet_couple'], array['vrchat'], 'Anna in VR'));
select set_config('t.al', (select id from public.listings where headline = 'Anna in VR'
  and household_id = public.my_account() ->> 'household_id'), false);
select t.refused($q$select public.verify_person()$q$, 'not_available', 'nobody can verify themselves');
reset role;

-- Ben and Bea: a couple; Bea joins, rewrites their profile, likes and chats
select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select public.finish_wizard(
  '{"kind":"couple","me":{"gender":"man"},"partners":[{"name":"Bea","gender":"woman"}]}',
  t.listing(array['women'], array['social', 'invite_single'], array['vrchat'], 'A couple in VR'));
select set_config('t.token', public.my_invites() -> 0 ->> 'token', false);
select set_config('t.hh', public.my_account() ->> 'household_id', false);
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction

select t.as_user('00000000-0000-4000-8000-0000000000b2');
set local role authenticated;
select public.accept_invite(current_setting('t.token'));
select public.edit_listing((select id from public.listings where household_id = current_setting('t.hh')),
  jsonb_build_object('meet', array['women'], 'open_to', array['social', 'invite_single'],
  'where', array['vrchat'], 'headline', 'Bea words here', 'note', 'Something only Bea wrote.'));
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction
set local role authenticated;
select set_config('t.bk', public.send_like(current_setting('t.al'),
  'Bea here: we would love an evening in VRChat with you.') ->> 'id', false);
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.answer_like(current_setting('t.bk'), 'yes');
select set_config('t.c', public.list_conversations() -> 0 ->> 'id', false);
select public.send_message(current_setting('t.c'), 'Hello you two!');
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000b2');
set local role authenticated;
select public.send_message(current_setting('t.c'), 'Something only Bea said in the chat.');
select public.delete_my_account();
reset role;

select t.ok(not exists (select 1 from public.listings where note = 'Something only Bea wrote.' or headline = 'Bea words here'),
            'the words of her listing are gone');
select t.ok((select reason from public.likes where id = current_setting('t.bk')) not like 'Bea here%',
            'and the reason of her like');
-- 0108 (issue #333): the chat stays whole for the couple's account; the line says no longer who wrote it
select t.ok((select count(*) = 1 and bool_and(person_id is null and household_id = current_setting('t.hh'))
             from public.messages where body = 'Something only Bea said in the chat.'),
            'what she said in the chat stays with the couple, without her');
select t.ok(exists (select 1 from public.messages where body = 'Hello you two!'),
            'what Anna said stays');
select t.ok((select headline from public.listings where household_id = current_setting('t.hh'))
            = 'Written by someone who left', 'the profile stays, without her words');

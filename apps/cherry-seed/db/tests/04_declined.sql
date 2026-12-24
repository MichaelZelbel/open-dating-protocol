-- A no declines the like: no door, no chat, no more answers.

select t.user('00000000-0000-4000-8000-0000000000a1', 'anna@test.invalid', 'Anna');
select t.user('00000000-0000-4000-8000-0000000000d1', 'dan@test.invalid', 'Dan');

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.listing(array['men'], array['dating'], array['vrchat'], 'Anna in VR'));
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"man"},"partners":[]}',
  t.listing(array['women'], array['dating'], array['vrchat'], 'Dan in VR'));
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction
set local role authenticated;
select public.send_like((select id from public.listings where headline = 'Anna in VR'),
                         'Your listing made me smile, shall we meet in VRChat?');
select t.refused($q$select public.send_like((select id from public.listings where headline = 'Anna in VR'), 'Your listing made me smile, shall we meet in VRChat?')$q$,
                 'already_liked', 'one like per listing');
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.answer_like((select id from public.likes limit 1), 'no');
select t.ok((select status from public.likes limit 1) = 'declined', 'one no declines');
select t.ok(not exists (select 1 from public.conversations), 'a declined like opens no chat');
select t.ok(public.list_conversations() = '[]'::jsonb, 'nothing to list');
select t.refused($q$select public.answer_like((select id from public.likes limit 1), 'yes')$q$,
                 'not_waiting', 'a declined like takes no more answers');
reset role;

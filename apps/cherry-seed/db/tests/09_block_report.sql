-- Block and report. Blocking hides both households from each other and closes their chat;
-- unblocking opens it again. A report is kept and mailed to support.

select t.user('00000000-0000-4000-8000-0000000000a1', 'anna@test.invalid', 'Anna');
select t.user('00000000-0000-4000-8000-0000000000d1', 'dan@test.invalid', 'Dan');
select t.user('00000000-0000-4000-8000-0000000000e1', 'eve@test.invalid', 'Eve');

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.listing(array['men'], array['dating'], array['vrchat'], 'Anna in VR'));
select set_config('t.ahh', public.my_account() ->> 'household_id', false);
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"man"},"partners":[]}',
  t.listing(array['women'], array['dating'], array['vrchat'], 'Dan in VR'));
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction
set local role authenticated;
select set_config('t.dhh', public.my_account() ->> 'household_id', false);
select set_config('t.k', public.send_like((select id from public.listings where headline = 'Anna in VR'),
  'Your listing made me smile, shall we meet in VRChat?') ->> 'id', false);
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000e1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.listing(array['women'], array['dating'], array['vrchat'], 'Eve in VR'));
select t.refused($q$select public.block_household(current_setting('t.ahh'))$q$, 'not_found',
                 'nobody blocks a household they cannot see');
select t.refused($q$select public.report_household(current_setting('t.ahh'), 'x')$q$, 'not_found',
                 'nor reports one');
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.answer_like(current_setting('t.k'), 'yes');
select set_config('t.c', public.list_conversations() -> 0 ->> 'id', false);
select public.send_message(current_setting('t.c'), 'Hi Dan!');
select t.refused($q$select public.report_household(current_setting('t.dhh'), '   ')$q$, 'bad_input',
                 'a report says what happened');
select public.report_household(current_setting('t.dhh'), 'He sent me something rude.', current_setting('t.c'), true);
reset role;

select t.ok((select count(*) from public.reports where reported_household_id = current_setting('t.dhh')) = 1,
            'the report is kept');
select t.ok((select conversation_id from public.reports limit 1) = current_setting('t.c'),
            'with the conversation it is about');
select t.ok(exists (select 1 from private.email_log where kind = 'report'), 'and mailed to support');
select t.ok((select closed_at from public.conversations where id = current_setting('t.c')) is not null,
            'blocking closes the chat');

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select t.refused('select * from public.reports', 'permission denied', 'reports are not readable, not even by the reporter');
select t.ok(public.list_conversations() = '[]'::jsonb, 'the chat is gone from the list');
select t.ok(not exists (select 1 from public.households where id = current_setting('t.dhh')), 'Dan is hidden');
select t.ok(not exists (select 1 from public.likes), 'with his likes');
select t.ok((public.my_blocks() -> 0 ->> 'household_id') = current_setting('t.dhh'), 'Anna sees whom she blocked');
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select t.ok(not exists (select 1 from public.households where id = current_setting('t.ahh')), 'Anna is hidden from Dan too');
select t.ok(not exists (select 1 from public.listings where headline = 'Anna in VR'), 'with her listing');
select t.ok(not exists (select 1 from public.messages), 'and the messages');
select t.refused($q$select public.send_message(current_setting('t.c'), 'Hello?')$q$, 'not_found', 'Dan cannot write');
select t.refused($q$select public.send_like((select id from public.listings where headline = 'Anna in VR'), 'Hello again, may I like once more?')$q$,
                 null, 'nor like again');
select t.ok(public.browse_view()::text not like '%Anna in VR%', 'the browse view hides her');
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.unblock_household(current_setting('t.dhh'));
select t.ok(jsonb_array_length(public.list_conversations()) = 1, 'unblocking brings the chat back');
select t.ok(not (public.list_conversations() -> 0 ->> 'closed')::boolean, 'open again');
reset role;

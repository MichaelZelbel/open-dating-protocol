-- The whole walk between two real households, checked where it matters: in the database.
-- Anna (single) and Ben's couple with Bea (Ben runs the account; Bea may join with her own login
-- later). A listing is on the browse once written; a like waits for the household it was sent to;
-- its yes opens the door and one chat for both households. Eve is an outsider who must never read
-- any of it.

select t.user('00000000-0000-4000-8000-0000000000a1', 'anna@test.invalid', 'Anna');
select t.user('00000000-0000-4000-8000-0000000000b1', 'ben@test.invalid', 'Ben', 35);
select t.user('00000000-0000-4000-8000-0000000000b2', 'bea@test.invalid', 'Bea', 33);
select t.user('00000000-0000-4000-8000-0000000000e1', 'eve@test.invalid', 'Eve', 41);

-- Anna: a single woman who would like to meet a couple in VRChat
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.finish_wizard(
  '{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.listing(array['couples'], array['talk_flirt', 'meet_couple'], array['vrchat'], 'VR evenings'));
select set_config('t.ahh', public.my_account() ->> 'household_id', false);
reset role;

-- Ben: a couple with Bea, filled in by Ben; the listing is on the browse at once
select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select public.finish_wizard(
  '{"kind":"couple","me":{"gender":"man"},"partners":[{"name":"Bea","gender":"woman","age":33}]}',
  t.listing(array['women'], array['social', 'invite_single'], array['vrchat'], 'A couple in VR'));
select set_config('t.bhh', public.my_account() ->> 'household_id', false);
select set_config('t.bl', (select id from public.listings where headline = 'A couple in VR'
  and household_id = current_setting('t.bhh')), false);
select t.ok((select age from public.people where name = 'Bea' and household_id = current_setting('t.bhh')) = 33,
            'Ben fills in Bea''s age');
select t.ok((public.my_invites() -> 0 ->> 'name') = 'Bea', 'an optional login link for Bea');
select set_config('t.token', public.my_invites() -> 0 ->> 'token', false);
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select t.ok(exists (select 1 from public.listings where id = current_setting('t.bl')),
            'a couple''s listing is on the browse as soon as one of them writes it');
select public.send_like(current_setting('t.bl'), 'Your VR evenings sound lovely, may I join you two?');
select set_config('t.k', (select id from public.likes order by created_at desc limit 1), false);
select t.ok((select status from public.likes where id = current_setting('t.k')) = 'waiting',
            'a like waits for the other household');
select t.refused($q$select public.answer_like(current_setting('t.k'), 'yes')$q$, 'theirs_to_answer',
                 'the liking household cannot answer its own like');
select t.ok(public.list_conversations() = '[]'::jsonb, 'no chat before the door opens');
reset role;

select t.ok((select recipients from private.email_log where kind = 'like' and ref = current_setting('t.k')) = 1,
            'Ben gets one email about the like');

-- Eve, an outsider: nothing of theirs
select t.as_user('00000000-0000-4000-8000-0000000000e1');
set local role authenticated;
select t.ok(not exists (select 1 from public.likes), 'outsiders read no likes');
select t.ok(not exists (select 1 from public.activity), 'outsiders read no activity');
select t.ok(not exists (select 1 from public.households where not example),
            'outsiders without an account see examples only');
select t.refused($q$select public.answer_like(current_setting('t.k'), 'yes')$q$, null,
                 'an outsider cannot answer');
reset role;

-- nobody writes a table directly
select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select t.refused($q$update public.likes set status = 'matched' where id = current_setting('t.k')$q$,
                 'permission denied', 'a like cannot be opened by writing the table');
select t.refused($q$insert into public.messages (id, conversation_id, household_id, via, body) values ('m', 'c', 'h', 'person', 'x')$q$,
                 'permission denied', 'messages cannot be written directly');
select t.refused($q$insert into public.conversations (id, household_a, household_b) values ('c', 'a', 'b')$q$,
                 'permission denied', 'conversations cannot be made directly');
-- Ben answers for the household: one yes opens the door
select public.answer_like(current_setting('t.k'), 'yes');
select t.refused($q$select public.answer_like(current_setting('t.k'), 'no')$q$, 'not_waiting',
                 'a like is answered once');
reset role;

select t.ok((select status from public.likes where id = current_setting('t.k')) = 'matched',
            'the household''s yes opens the door');
select t.ok((select answered_by from public.likes where id = current_setting('t.k'))
            = t.person('00000000-0000-4000-8000-0000000000b1'), 'it records who answered');
select set_config('t.c', (select id from public.conversations
  where current_setting('t.ahh') in (household_a, household_b)), false);
select t.ok(current_setting('t.c') <> '', 'both households get one conversation');
select t.ok((select recipients from private.email_log where kind = 'matched' and ref = current_setting('t.k')) = 1,
            'Anna gets one email that the door is open');
select t.ok((select body from public.messages where conversation_id = current_setting('t.c') order by seq limit 1)
            = 'Your VR evenings sound lovely, may I join you two?',
            'the chat starts with the message the like carried');
select t.ok((select household_id = current_setting('t.ahh') and person_id = t.person('00000000-0000-4000-8000-0000000000a1')
                    and like_id = current_setting('t.k')
             from public.messages where conversation_id = current_setting('t.c') order by seq limit 1),
            'from Anna, who sent the like');

-- the chat
select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select t.ok((public.list_conversations() -> 0 -> 'other' ->> 'display_name') = 'Anna', 'Ben sees the chat with Anna');
select public.send_message(current_setting('t.c'), 'Hi Anna! Friday in VRChat? My Discord is ben#1234, or text +49 151 0000000.');
select t.refused($q$select public.send_message(current_setting('t.c'), '   ')$q$, 'empty', 'an empty message is refused');
select t.refused($q$select public.send_message(current_setting('t.c'), repeat('x', 2001))$q$, 'too_long',
                 'a message has at most 2000 characters');
reset role;

select t.ok(not exists (select 1 from private.email_log where kind = 'message'
              and household_id in (current_setting('t.ahh'), current_setting('t.bhh'))),
            'the open-door email also covers the first message');

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select t.ok((public.my_account() ->> 'unread')::integer = 1, 'Anna has one unread message');
select t.ok((public.read_messages(current_setting('t.c')) -> 'messages' -> 0 ->> 'like_id') = current_setting('t.k'),
            'Anna reads her like''s message first, marked as the like''s');
select t.ok((public.read_messages(current_setting('t.c')) -> 'messages' -> 1 ->> 'text') like '%+49 151%',
            'links and phone numbers come through as text');
select t.ok((public.read_messages(current_setting('t.c')) -> 'messages' -> 1 ->> 'via') = 'person',
            'a message says it came from a person');
select t.ok(exists (select 1 from public.messages where conversation_id = current_setting('t.c')),
            'the two households may read their messages');
select public.mark_conversation_read(current_setting('t.c'));
select t.ok((public.my_account() ->> 'unread')::integer = 0, 'read once opened');
reset role;

-- Ben was reading an hour ago; Anna writes twice: one email, not two
update public.conversation_members set last_read_at = now() - interval '1 hour', last_emailed_at = null
where conversation_id = current_setting('t.c') and household_id = current_setting('t.bhh');
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.send_message(current_setting('t.c'), 'Friday works! See you there.');
select public.send_message(current_setting('t.c'), 'And I will bring a friend avatar.');
reset role;
select t.ok((select count(*) from private.email_log where kind = 'message' and household_id = current_setting('t.bhh')) = 1,
            'at most one email per conversation an hour');

-- Bea joins with her own login and speaks for the household too
select t.as_user('00000000-0000-4000-8000-0000000000b2');
set local role authenticated;
select public.accept_invite(current_setting('t.token'));
select t.ok((public.my_account() ->> 'unread')::integer = 2, 'Bea sees the household''s unread messages');
select t.ok((public.send_message(current_setting('t.c'), 'Bea here, looking forward to it!') ->> 'author') = 'Bea',
            'and writes under her own name');
reset role;

-- Eve reads nothing of the chat
select t.as_user('00000000-0000-4000-8000-0000000000e1');
set local role authenticated;
select t.ok(not exists (select 1 from public.conversations), 'outsiders read no conversations');
select t.ok(not exists (select 1 from public.messages), 'outsiders read no messages');
select t.refused($q$select public.read_messages(current_setting('t.c'))$q$, null, 'nor through the function');
select public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.listing(array['men'], array['friendship'], array['vrchat'], 'Eve would like a friend'));
do $$
declare
  chat_id text;
  code text;
  words text;
begin
  foreach chat_id in array array[current_setting('t.c'), 'cv_test_missing'] loop
    begin
      perform public.read_messages(chat_id);
      raise exception 'An unavailable chat was opened';
    exception when sqlstate 'P0001' then
      get stacked diagnostics code = pg_exception_hint, words = message_text;
      perform t.ok(code = 'not_found' and words = 'This chat is no longer available.',
                   'the read refusal is the same for a private and an absent chat');
    end;
  end loop;
end
$$;
select t.refused($q$select public.send_message(current_setting('t.c'), 'hi')$q$, null, 'and cannot write');
reset role;

-- polling after a message gets the oldest ones after it first, so nothing in between is skipped
select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select set_config('t.first', public.read_messages(current_setting('t.c')) -> 'messages' -> 1 ->> 'id', false);
select t.ok((public.read_messages(current_setting('t.c'), p_after => current_setting('t.first'), p_limit => 1)
             -> 'messages' -> 0 ->> 'text') = 'Friday works! See you there.',
            'after a cursor, the next message comes first');
reset role;

-- the rate limit: 20 messages a minute per household
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.send_message(current_setting('t.c'), 'message ' || n) from generate_series(1, 18) n;
select t.refused($q$select public.send_message(current_setting('t.c'), 'one too many')$q$, 'slow_down',
                 'at most 20 messages a minute');
reset role;

-- emails off: no email
select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select public.set_email_notifications(false);
select t.ok(not (public.my_account() ->> 'email_notifications')::boolean, 'emails can be switched off');
reset role;

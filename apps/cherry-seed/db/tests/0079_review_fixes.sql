-- This file belongs to a migration (0079_review_fixes.sql). Closing a profile stops its owner: its
-- logins' assistant addresses stop working, its waiting likes are withdrawn both ways, it can no
-- longer like, answer or write, and nobody can answer its likes or write into its chats; publishing
-- it again lifts that. A held profile keeps its chats. Five private helpers are no longer
-- executable by every role, and accept_invite locks the account before its "already has a
-- profile" check.

select t.user('00000000-0000-4000-8000-000000790001', 'sam79@test.invalid', 'Sam', 31);
select t.user('00000000-0000-4000-8000-000000790002', 'bea79@test.invalid', 'Bea', 30);
select t.user('00000000-0000-4000-8000-000000790003', 'cal79@test.invalid', 'Cal', 30);
select t.user('00000000-0000-4000-8000-000000790004', 'dee79@test.invalid', 'Dee', 30);

select t.as_user('00000000-0000-4000-8000-000000790001');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Woman'], array['dating'], array['vrchat'], 'Sam79 looks for women'));
select set_config('t.sam', public.my_account() ->> 'household_id', false);
select set_config('t.key', public.rotate_assistant_key(), false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000790002');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Bea79 looks for men'));
select set_config('t.bea', public.my_account() ->> 'household_id', false);
select set_config('t.bkey', public.rotate_assistant_key(), false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000790003');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Cal79 looks for men'));
select set_config('t.cal', public.my_account() ->> 'household_id', false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000790004');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Dee79 looks for men'));
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction

select set_config('t.sl', (select id from public.listings where household_id = current_setting('t.sam')), false);
select set_config('t.bl', (select id from public.listings where headline = 'Bea79 looks for men'), false);
select set_config('t.cl', (select id from public.listings where headline = 'Cal79 looks for men'), false);

-- Sam likes Bea and Cal; Bea says yes, so they have a chat. Dee likes Sam.
select t.as_user('00000000-0000-4000-8000-000000790001');
set local role authenticated;
select set_config('t.sb', public.send_like(current_setting('t.bl'),
  'Your listing made me smile, shall we meet in VRChat?') ->> 'id', false);
select set_config('t.sc', public.send_like(current_setting('t.cl'),
  'Your listing made me smile, shall we meet in VRChat?') ->> 'id', false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000790004');
set local role authenticated;
select set_config('t.ds', public.send_like(current_setting('t.sl'),
  'Hello Sam, I would love to explore a world with you.') ->> 'id', false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000790002');
set local role authenticated;
select public.answer_like(current_setting('t.sb'), 'yes');
reset role;
select set_config('t.c', (select id from public.conversations where like_id = current_setting('t.sb')), false);
select t.ok(current_setting('t.c') <> '', 'Bea''s yes opened a chat with Sam');

-- ---------------------------------------------------------------------------------------------
-- held: nothing of the chats or the likes changes (SPEC section 16)

update public.households set held_at = now(), held_by = 'operator', held_rule = 'ai_check',
  held_reason = 'Held for the test.' where id = current_setting('t.sam');

select t.as_user('00000000-0000-4000-8000-000000790001');
set local role authenticated;
select t.ok(jsonb_array_length(public.read_messages(current_setting('t.c')) -> 'messages') >= 1,
            'a held profile still reads its chat');
select t.ok((public.list_conversations() -> 0 ->> 'id') = current_setting('t.c'), 'and still lists it');
select public.send_message(current_setting('t.c'), 'Still here while they look at my profile.');
reset role;
select t.as_user('00000000-0000-4000-8000-000000790002');
set local role authenticated;
select public.send_message(current_setting('t.c'), 'Good to hear from you.');
reset role;
select t.ok((select count(*) from public.messages where conversation_id = current_setting('t.c') and like_id is null) = 2,
            'a held profile still writes in its chat, and is written to');
select t.ok(public.assistant_key_ok(current_setting('t.key')), 'a held profile keeps its assistant address');
select t.ok((select status from public.likes where id = current_setting('t.ds')) = 'waiting',
            'and the likes it received keep waiting');

-- ---------------------------------------------------------------------------------------------
-- closed

select public.review_held_profile(current_setting('t.sam'), 'close');

select t.ok(not exists (select 1 from public.assistant_keys where user_id = '00000000-0000-4000-8000-000000790001'),
            'closing deletes the assistant address of the profile''s login');
select t.ok(not public.assistant_key_ok(current_setting('t.key')), 'so the address no longer works on the door');
select t.ok((select status from public.likes where id = current_setting('t.sc')) = 'withdrawn',
            'a waiting like the closed profile sent is withdrawn');
select t.ok((select status from public.likes where id = current_setting('t.ds')) = 'withdrawn',
            'and so is a waiting like it received');
select t.ok((select status from public.likes where id = current_setting('t.sb')) = 'matched',
            'a like that was already answered stays as it was');
select t.ok(public.assistant_key_ok(current_setting('t.bkey')), 'another profile''s assistant address keeps working');

-- the owner, still signed in or back again, can no longer like, answer or write
select t.as_user('00000000-0000-4000-8000-000000790001');
set local role authenticated;
select t.refused($q$select public.send_message(current_setting('t.c'), 'Hello again, are you still there?')$q$,
                 'profile_closed', 'a closed profile cannot write in its chats');
select t.refused($q$select public.send_message(current_setting('t.c'), 'Hello again, are you still there?')$q$,
                 'Your profile is closed. It can no longer send or answer likes or write messages.', 'in plain words');
select t.refused($q$select public.send_like(current_setting('t.cl'), 'Please give me one more chance, I mean it kindly.')$q$,
                 'profile_closed', 'nor send a like');
select t.ok(jsonb_array_length(public.read_messages(current_setting('t.c')) -> 'messages') >= 3,
            'it still reads its own chat');
reset role;

-- the other side can no longer write into the chat, nor like the closed profile
select t.as_user('00000000-0000-4000-8000-000000790002');
set local role authenticated;
select t.refused($q$select public.send_message(current_setting('t.c'), 'Are you there?')$q$,
                 'profile_closed', 'nobody writes into a closed profile''s chat');
select t.refused($q$select public.send_message(current_setting('t.c'), 'Are you there?')$q$,
                 'This profile is closed. It no longer receives likes or messages.', 'in plain words');
select t.ok(jsonb_array_length(public.read_messages(current_setting('t.c')) -> 'messages') >= 3,
            'the chat still reads for the other side');
reset role;
select t.as_user('00000000-0000-4000-8000-000000790003');
set local role authenticated;
select t.refused($q$select public.send_like(current_setting('t.sl'), 'Your listing made me smile, shall we meet?')$q$,
                 'listing_not_live', 'a like to a closed profile is refused like any listing that is not live');
reset role;
select t.ok((select count(*) from public.messages where conversation_id = current_setting('t.c') and like_id is null) = 2,
            'nothing more was written');

-- a waiting like that slipped past the close (sent at the same moment) opens no chat
update public.likes set status = 'waiting' where id in (current_setting('t.sc'), current_setting('t.ds'));
select t.as_user('00000000-0000-4000-8000-000000790003');
set local role authenticated;
select t.refused($q$select public.answer_like(current_setting('t.sc'), 'yes')$q$,
                 'This profile is closed. It no longer receives likes or messages.', 'a yes to a closed profile''s like is refused');
reset role;
select t.as_user('00000000-0000-4000-8000-000000790001');
set local role authenticated;
select t.refused($q$select public.answer_like(current_setting('t.ds'), 'yes')$q$,
                 'profile_closed', 'a closed profile cannot answer the likes it received');
reset role;
select t.ok(not exists (select 1 from public.conversations where like_id in (current_setting('t.sc'), current_setting('t.ds'))),
            'no chat was opened');

-- an operator who publishes the profile again lifts the refusals
select public.review_held_profile(current_setting('t.sam'), 'publish');
select t.as_user('00000000-0000-4000-8000-000000790002');
set local role authenticated;
select public.send_message(current_setting('t.c'), 'Welcome back!');
reset role;
select t.ok((select count(*) from public.messages where conversation_id = current_setting('t.c') and like_id is null) = 3,
            'once published again, the chat takes messages again');

-- ---------------------------------------------------------------------------------------------
-- private helpers are not everyone's

select t.ok(not has_function_privilege('anon', 'private.add_like_message(public.likes, text)', 'EXECUTE')
            and not has_function_privilege('authenticated', 'private.add_like_message(public.likes, text)', 'EXECUTE'),
            'add_like_message is not executable by visitors or members');
select t.ok(not has_function_privilege('anon', 'private.like_kinds(public.listings, text)', 'EXECUTE')
            and not has_function_privilege('authenticated', 'private.like_kinds(public.listings, text)', 'EXECUTE'),
            'nor like_kinds');
select t.ok(not has_function_privilege('anon', 'private.like_kinds_for(public.listings, text, public.listings, text)', 'EXECUTE')
            and not has_function_privilege('authenticated', 'private.like_kinds_for(public.listings, text, public.listings, text)', 'EXECUTE'),
            'nor like_kinds_for');
select t.ok(not has_function_privilege('anon', 'private.open_to_friends(public.listings, text)', 'EXECUTE')
            and not has_function_privilege('authenticated', 'private.open_to_friends(public.listings, text)', 'EXECUTE'),
            'nor open_to_friends');
select t.ok(not has_function_privilege('anon', 'private.validate_listing(jsonb, public.households, text[])', 'EXECUTE')
            and not has_function_privilege('authenticated', 'private.validate_listing(jsonb, public.households, text[])', 'EXECUTE'),
            'nor validate_listing');
-- (the profiles, likes and the chat above went through all five, as the owner)

-- ---------------------------------------------------------------------------------------------
-- one account joins one profile

select t.user('00000000-0000-4000-8000-000000790005', 'kai79@test.invalid', 'Kai', 34);
select t.user('00000000-0000-4000-8000-000000790006', 'max79@test.invalid', 'Max', 34);
select t.user('00000000-0000-4000-8000-000000790007', 'lu79@test.invalid', 'Lu', 33);

select t.as_user('00000000-0000-4000-8000-000000790005');
set local role authenticated;
select public.finish_wizard(
  '{"kind":"couple","me":{"genders":["Man"]},"partners":[{"name":"Lu","genders":["Woman"],"age":33}]}',
  t.listing(array['Woman'], array['social', 'invite_single'], array['vrchat'], 'Kai79 and Lu'));
select set_config('t.kai', public.my_account() ->> 'household_id', false);
select set_config('t.tok1', public.my_invites() -> 0 ->> 'token', false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000790006');
set local role authenticated;
select public.finish_wizard(
  '{"kind":"couple","me":{"genders":["Man"]},"partners":[{"name":"Lu","genders":["Woman"],"age":33}]}',
  t.listing(array['Woman'], array['social', 'invite_single'], array['vrchat'], 'Max79 and Lu'));
select set_config('t.max', public.my_account() ->> 'household_id', false);
select set_config('t.tok2', public.my_invites() -> 0 ->> 'token', false);
reset role;

select t.as_user('00000000-0000-4000-8000-000000790007');
set local role authenticated;
select public.accept_invite(current_setting('t.tok1'));
select t.refused($q$select public.accept_invite(current_setting('t.tok2'))$q$, 'has_household',
                 'an account that joined one profile cannot join a second');
reset role;
select t.ok(exists (select 1 from public.people where household_id = current_setting('t.kai') and name = 'Lu' and joined),
            'Lu joined the first profile');
select t.ok(exists (select 1 from public.people where household_id = current_setting('t.max') and name = 'Lu' and not joined),
            'and the second keeps its partner waiting, not joined');
-- Two invites accepted at the same moment, or an invite and a first profile, cannot be raced
-- inside one transaction; what makes the second wait is the lock on the account's row and
-- finish_wizard's own first-profile lock, both taken before the check.
select t.ok((select position('from public.accounts where user_id = a.user_id for update' in d) between 1 and position('has_household' in d)
             from pg_get_functiondef('public.accept_invite(text, text)'::regprocedure) d),
            'accept_invite locks the account''s row before it checks for a profile');
select t.ok((select position($k$pg_advisory_xact_lock(hashtext('cherishly:first-profile:' || acc.person_id))$k$ in d)
                      between 1 and position('has_household' in d)
             from pg_get_functiondef('public.accept_invite(text, text)'::regprocedure) d),
            'and takes finish_wizard''s first-profile lock before the check');
select t.ok(position($k$pg_advisory_xact_lock(hashtext('cherishly:first-profile:' || a.person_id))$k$
                     in pg_get_functiondef('public.finish_wizard(jsonb, jsonb, text, text)'::regprocedure)) > 0,
            'the same lock key finish_wizard takes');

-- The close skips a like whose row another transaction holds (an answer under way) instead of
-- waiting for it, which could deadlock; that cannot be raced inside one transaction either.
select t.ok(position('for update skip locked' in pg_get_functiondef('private.on_profile_closed()'::regprocedure)) > 0,
            'the close withdraws likes without waiting for a locked one');

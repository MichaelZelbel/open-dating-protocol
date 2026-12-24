-- The assistant door: a personal key acts for one person's household, within what that person
-- allowed, through the same functions as the app. Only a person changes what it may do, and a new
-- key stops the old one. Only the key's hash is kept. Everything it writes says it came from an
-- assistant, chat messages included.
-- The MCP server calls these as a signed-out client (anon) with the key, so that is how they run here.

select t.user('00000000-0000-4000-8000-0000000000c1', 'cleo@test.invalid', 'Cleo', 27);

select t.as_user('00000000-0000-4000-8000-0000000000c1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.listing(array['nonbinary'], array['talk_flirt'], array['vrchat'], 'Cleo in VRChat'));
select set_config('t.cl', (select id from public.listings where headline = 'Cleo in VRChat'), false);
select set_config('t.key', public.rotate_assistant_key(), false);
select t.ok((public.my_account() ->> 'has_assistant_key')::boolean, 'the account knows it has a key');
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction

select t.ok(not exists (select 1 from public.assistant_keys where key_hash = current_setting('t.key')),
            'the key itself is never stored');
select t.ok(exists (select 1 from public.assistant_keys
                    where key_hash = encode(extensions.digest(current_setting('t.key'), 'sha256'), 'hex')),
            'only its hash');

-- A second real account supplies a visible match; retired scripted examples stay off Browse.
select t.user('00000000-0000-4000-8000-0000000000d1', 'dan@test.invalid', 'Dan', 30);
select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"man"},"partners":[]}',
  t.listing(array['women'], array['dating'], array['vrchat'], 'Dan in VR'));
select set_config('t.dl', (select id from public.listings where headline = 'Dan in VR'), false);
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction

select t.as_anon();
set local role anon;
select t.ok(public.assistant_key_ok(current_setting('t.key')), 'the key works');
select t.ok(not public.assistant_key_ok('plk_not_a_real_key'), 'a made-up key does not');
select t.ok((public.assistant_view(current_setting('t.key')) ->> 'person_id')
            = t.person('00000000-0000-4000-8000-0000000000c1'), 'the key acts for its person');
select t.ok(not exists (select 1 from jsonb_array_elements(public.assistant_view(current_setting('t.key')) -> 'state' -> 'listings') l
                        where l ->> 'id' = current_setting('t.dl')), 'without "browse" the assistant sees only its own account');
select t.refused($q$select public.create_listing(t.listing(array['men'], array['dating'], array['vrchat'], 'Assistant listing'), current_setting('t.key'))$q$,
                 'not_permitted', 'without "post listings" the assistant cannot turn on a listing');
select t.refused($q$select public.send_like(current_setting('t.dl'), 'Your VR profile sounds like a lovely evening, hello!', current_setting('t.key'))$q$,
                 'not_permitted', 'without "send likes" the assistant cannot like');
select t.refused($q$select public.list_conversations(current_setting('t.key'))$q$,
                 'not_permitted', 'without "chat" the assistant cannot read chats');
-- the things only a person can do have no key at all
select t.refused($q$select public.set_mandate('{"browse":true}', 10, current_setting('t.key'))$q$, null,
                 'the assistant cannot change its own mandate');
select t.refused($q$select public.verify_person()$q$, 'permission denied', 'the assistant cannot verify');
select t.refused($q$select public.block_household('hh_kit')$q$, 'permission denied', 'the assistant cannot block');
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000c1');
set local role authenticated;
select public.set_mandate('{"browse":true,"post_listings":true,"send_likes":true,"answer_likes":true,"chat":true,"say_yes":true}', 10);
select t.ok((public.browse_view() -> 'state' -> 'mandates' -> 0 -> 'may' ->> 'chat')::boolean,
            'the person allowed chat');
reset role;

select t.as_anon();
set local role anon;
select t.refused($q$select public.create_listing(t.listing(array['men'], array['dating'], array['vrchat'], 'Assistant listing'), current_setting('t.key'))$q$,
                 'has_profile', 'an account has one profile, so the assistant changes it instead');
select t.ok((public.edit_listing(current_setting('t.cl'),
               t.listing(array['nonbinary', 'men'], array['talk_flirt', 'dating'], array['vrchat'], 'Assistant listing'),
               current_setting('t.key')) ->> 'posted_via') = 'assistant', 'a listing the assistant changed says so');
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction
set local role anon;
select t.ok(exists (select 1 from jsonb_array_elements(public.assistant_view(current_setting('t.key')) -> 'state' -> 'listings') l
                    where l ->> 'id' = current_setting('t.dl')), 'with "browse" it sees a real profile that fits');
select set_config('t.k', public.send_like(current_setting('t.dl'), 'Your VR profile sounds like a lovely evening, hello!',
                                           p_key => current_setting('t.key')) ->> 'id', false);
reset role;

select t.ok((select sent_via from public.likes where id = current_setting('t.k')) = 'assistant',
            'a like from the assistant says so');

select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select public.answer_like(current_setting('t.k'), 'yes');
reset role;
select t.as_anon();
set local role anon;
select t.ok(jsonb_array_length(public.list_conversations(current_setting('t.key'))) = 1,
            'a real member accepting the like opens a chat');
select set_config('t.c', public.list_conversations(current_setting('t.key')) -> 0 ->> 'id', false);
select t.ok((public.read_messages(current_setting('t.c'), p_key => current_setting('t.key')) -> 'messages' -> 0 ->> 'text')
            = 'Your VR profile sounds like a lovely evening, hello!', 'the chat starts with the like''s message');
select t.ok((public.read_messages(current_setting('t.c'), p_key => current_setting('t.key')) -> 'messages' -> 0 ->> 'via')
            = 'assistant', 'marked as sent through the assistant, like the like');
select t.ok((public.send_message(current_setting('t.c'), 'Cleo says hi, see you in VRChat!', current_setting('t.key'))
             ->> 'via') = 'assistant', 'a message from the assistant says so');
reset role;
select t.ok((select via from public.messages where conversation_id = current_setting('t.c') order by seq desc limit 1) = 'assistant',
            'the database records it');

-- A third real member likes on Cleo's listing; her assistant may answer for the household.
select t.user('00000000-0000-4000-8000-0000000000e1', 'evan@test.invalid', 'Evan', 30);
select t.as_user('00000000-0000-4000-8000-0000000000e1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"man"},"partners":[]}',
  t.listing(array['women'], array['dating'], array['vrchat'], 'Evan in VR'));
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction
set local role authenticated;
select set_config('t.dk', public.send_like((select id from public.listings where headline = 'Assistant listing'),
  'Your listing sounds like my kind of evening, hello from Evan!') ->> 'id', false);
reset role;
select t.as_anon();
set local role anon;
select t.ok((public.answer_like(current_setting('t.dk'), 'yes', current_setting('t.key')) ->> 'answered_via') = 'assistant',
            'the assistant answers for the household, and it says so');
select t.ok(jsonb_array_length(public.list_conversations(current_setting('t.key'))) = 2, 'and the chat opens');
reset role;

-- a new address stops the old one
select t.as_user('00000000-0000-4000-8000-0000000000c1');
set local role authenticated;
select set_config('t.key2', public.rotate_assistant_key(), false);
reset role;

select t.as_anon();
set local role anon;
select t.ok(not public.assistant_key_ok(current_setting('t.key')), 'the old key stops working');
select t.refused($q$select public.assistant_view(current_setting('t.key'))$q$, 'bad_key', 'and is refused');
select t.ok(public.assistant_key_ok(current_setting('t.key2')), 'the new one works');
reset role;

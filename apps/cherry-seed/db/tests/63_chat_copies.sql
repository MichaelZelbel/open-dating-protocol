-- Every chat is also kept in both people's own accounts (0105): what goes on the waiting list, who
-- may take entries from it, and what happens to them. The writer itself is tested in
-- supabase/functions/odp-managed/chat-copies.test.ts.

grant usage on schema t to service_role;
-- only what this file makes is on the list
delete from private.chat_copies where household_id not in (select hh from t.before);

-- the protocol's test vector
select t.ok(private.chat_commitment('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa')
            = 'Nk51iyR6l0vGIT3RCErgNW4z5145I5UnBmSBIwr4KKM', 'the commitment matches the protocol''s vector');
select t.ok(private.tid(0) = '2222222222222' and private.tid(9223372036854775807) = 'bzzzzzzzzzzzz', 'a number as a TID');

-- An account: the profile's link, and for a managed one the credential the server holds.
create function t.account(hh text, id uuid, did text, managed boolean) returns void language plpgsql as $$
begin
  if managed then
    insert into public.odp_managed_accounts (user_id, did, handle, encrypted_secret)
    values (id, did, substr(did, 9, 12) || '.test.invalid', 'sealed');
  end if;
  insert into public.odp_profile_links (household_id, did, profile_uri, listing_uri, author_user_id)
  values (hh, did,
    'at:space/' || did || '/com.opendatingprotocol.datingSpace/profile/' || did || '/com.opendatingprotocol.profile/self',
    'at:space/' || did || '/com.opendatingprotocol.datingSpace/profile/' || did || '/com.opendatingprotocol.listing/2222222222222', id);
end
$$;
-- The half of a chat, and the record of a waiting entry as a writer would get it.
create function t.half(hh text, cid text) returns private.chat_halves language sql stable as $$
  select * from private.chat_halves where household_id = hh and conversation_id = cid
$$;
create function t.waiting(hh text, cid text) returns setof jsonb language sql stable as $$
  select private.chat_copy_json(e) from private.chat_copies e
  where e.household_id = hh and e.chat_key = (t.half(hh, cid)).chat_key order by e.urgent desc, e.seq
$$;
create function t.chat_entry(hh text, cid text) returns jsonb language sql stable as $$
  select w from t.waiting(hh, cid) w where w ->> 'collection' = 'com.opendatingprotocol.chat'
$$;
-- Everything the writers would send for one side, in one text.
create function t.all_words(hh text) returns text language sql stable as $$
  select coalesce(string_agg(private.chat_copy_json(e)::text, ' '), '') from private.chat_copies e where e.household_id = hh
$$;
create function t.ids(claim jsonb) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', e -> 'id', 'rev', e -> 'rev')), '[]') from jsonb_array_elements(claim -> 'entries') e
$$;

-- Anna, a couple (Carl and Cleo), and Dan, whose profile has no account yet ------------------------

select t.user('00000000-0000-4000-8000-0000000000a1', 'anna@test.invalid', 'Annabella', 31);
select t.user('00000000-0000-4000-8000-0000000000c1', 'carl@test.invalid', 'Carlton', 35);
select t.user('00000000-0000-4000-8000-0000000000c2', 'cleo@test.invalid', 'Cleopatra', 33);
select t.user('00000000-0000-4000-8000-0000000000d1', 'dan@test.invalid', 'Daniel', 30);

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.listing(array['couples', 'men'], array['dating', 'meet_couple'], array['vrchat'], 'Anna in VR'));
select set_config('t.a', public.my_account() ->> 'household_id', false);
select set_config('t.key', public.rotate_assistant_key(), false);
select public.set_mandate('{"browse":true,"chat":true}', 10);
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000c1');
set local role authenticated;
select public.finish_wizard('{"kind":"couple","me":{"genders":["Man"]},"partners":[{"name":"Cleopatra","genders":["Woman"]}]}',
  t.listing(array['women'], array['social', 'invite_single'], array['vrchat'], 'The two of us'));
select set_config('t.c', public.my_account() ->> 'household_id', false);
select set_config('t.token', public.my_invites() -> 0 ->> 'token', false);
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000c2');
set local role authenticated;
select public.accept_invite(current_setting('t.token'));
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"man"},"partners":[]}',
  t.listing(array['women'], array['dating'], array['vrchat'], 'Dan in VR'));
select set_config('t.d', public.my_account() ->> 'household_id', false);
reset role;

select t.account(current_setting('t.a'), '00000000-0000-4000-8000-0000000000a1', 'did:plc:annaaaaaaaaaaaaaaaaaaaaa', true);
select t.account(current_setting('t.c'), '00000000-0000-4000-8000-0000000000c1', 'did:plc:coupleaaaaaaaaaaaaaaaaaa', true);
insert into public.odp_member_links (person_id, household_id, member_key) values
  (t.person('00000000-0000-4000-8000-0000000000a1'), current_setting('t.a'), 'key-anna'),
  (t.person('00000000-0000-4000-8000-0000000000c1'), current_setting('t.c'), 'key-carl'),
  (t.person('00000000-0000-4000-8000-0000000000c2'), current_setting('t.c'), 'key-cleo');
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction
do $$ begin -- the same for a profile that just got its account, where that check exists
  if to_regclass('private.publish_guards') is not null then execute 'delete from private.publish_guards'; end if;
end $$;
select t.ok(not exists (select 1 from private.chat_copies where household_id not in (select hh from t.before)), 'an account without chats has nothing to copy');

-- A chat opens ------------------------------------------------------------------------------------

select t.as_user('00000000-0000-4000-8000-0000000000c2');
set local role authenticated;
select set_config('t.like', public.send_like((select id from public.listings where headline = 'Anna in VR'),
  'You sound like good company, shall we meet?') ->> 'id', false);
reset role;
select t.ok(not exists (select 1 from private.chat_halves h where h.household_id = current_setting('t.a')), 'a like alone is no chat');
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.answer_like(current_setting('t.like'), 'yes');
select set_config('t.cid', public.list_conversations() -> 0 ->> 'id', false);
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000c2');
set local role authenticated;
select public.send_message(current_setting('t.cid'), 'Cleo writes first.');
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000c1');
set local role authenticated;
select public.send_message(current_setting('t.cid'), 'And now Carl.');
reset role;
select t.as_anon();
set local role anon;
select public.send_message(current_setting('t.cid'), 'My assistant says hello.', current_setting('t.key'));
reset role;

select t.ok((select count(*) from private.chat_halves h where h.conversation_id = current_setting('t.cid')) = 2, 'a chat has two halves');
select t.ok((select count(distinct h.chat_key) = 2 and count(distinct h.secret) = 2 and bool_and(length(h.secret) = 43)
             from private.chat_halves h where h.conversation_id = current_setting('t.cid')), 'each with its own key and its own secret');
select t.ok((t.half(current_setting('t.a'), current_setting('t.cid'))).peer
            = private.chat_commitment((t.half(current_setting('t.c'), current_setting('t.cid'))).secret, 'did:plc:coupleaaaaaaaaaaaaaaaaaa')
        and (t.half(current_setting('t.c'), current_setting('t.cid'))).peer
            = private.chat_commitment((t.half(current_setting('t.a'), current_setting('t.cid'))).secret, 'did:plc:annaaaaaaaaaaaaaaaaaaaaa'),
            'each commits to the other''s secret and account');
select t.ok((select array_agg(w -> 'record' ->> 'text') from t.waiting(current_setting('t.a'), current_setting('t.cid')) w)
            = array[null, 'You sound like good company, shall we meet?', 'Cleo writes first.', 'And now Carl.', 'My assistant says hello.'],
            'the chat, the like''s words and every message wait in their order');
select t.ok((select array_agg(w ->> 'key' order by w ->> 'key') from t.waiting(current_setting('t.a'), current_setting('t.cid')) w
             where w -> 'record' ? 'text')
          = (select array_agg(w ->> 'key' order by w ->> 'key') from t.waiting(current_setting('t.c'), current_setting('t.cid')) w
             where w -> 'record' ? 'text'), 'a message has the same key in both copies');
select t.ok((select bool_and(w -> 'record' ->> 'chat' = (t.half(current_setting('t.a'), current_setting('t.cid'))).chat_key)
             from t.waiting(current_setting('t.a'), current_setting('t.cid')) w where w -> 'record' ? 'text'), 'and names the chat of its own account');

select t.ok((t.chat_entry(current_setting('t.a'), current_setting('t.cid')) -> 'record') - 'createdAt' - 'updatedAt'
            = jsonb_build_object('$type', 'com.opendatingprotocol.chat', 'app', private.brand('Cherishly'),
                'kind', (select kind from public.conversations where id = current_setting('t.cid')),
                'mine', (t.half(current_setting('t.a'), current_setting('t.cid'))).secret,
                'peer', (t.half(current_setting('t.a'), current_setting('t.cid'))).peer), 'the chat record holds exactly this');
select t.ok((select array_agg(coalesce(w -> 'record' ->> 'person', '-') || ' ' || coalesce(w -> 'record' ->> 'speaker', '-') || ' ' || (w -> 'record' ->> 'via'))
             from t.waiting(current_setting('t.a'), current_setting('t.cid')) w where w -> 'record' ? 'text')
            = array['- 1 person', '- 1 person', '- 2 person', 'key-anna - assistant'],
            'Anna''s copy names her by her own key and the couple by numbers');
select t.ok((select array_agg(coalesce(w -> 'record' ->> 'person', '-') || ' ' || coalesce(w -> 'record' ->> 'speaker', '-') || ' ' || (w -> 'record' ->> 'mine'))
             from t.waiting(current_setting('t.c'), current_setting('t.cid')) w where w -> 'record' ? 'text')
            = array['key-cleo - true', 'key-cleo - true', 'key-carl - true', '- - false'],
            'the couple''s copy says which of the two wrote; a single other side needs no number');
select t.ok(not t.all_words(current_setting('t.a')) ~* ('coupleaaa|carlton|cleopatra|key-c|@test|' || current_setting('t.c') || '|' || current_setting('t.cid')
              || '|' || t.person('00000000-0000-4000-8000-0000000000c1') || '|' || t.person('00000000-0000-4000-8000-0000000000c2')
              || '|' || (t.half(current_setting('t.c'), current_setting('t.cid'))).chat_key), 'nothing in Anna''s copy names the couple');
select t.ok(position((t.half(current_setting('t.c'), current_setting('t.cid'))).secret in t.all_words(current_setting('t.a'))) = 0
        and position((t.half(current_setting('t.a'), current_setting('t.cid'))).secret in t.all_words(current_setting('t.c'))) = 0,
            'and no secret reaches the other side');
select t.ok(not t.all_words(current_setting('t.c')) ~* ('annaaaaa|annabella|key-anna|' || current_setting('t.a') || '|' || t.person('00000000-0000-4000-8000-0000000000a1')),
            'nor does the couple''s copy name Anna');

-- Nobody but the writers ----------------------------------------------------------------------------

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select t.refused('select * from private.chat_halves', 'permission denied', 'members cannot read the halves');
select t.refused('select * from private.chat_copies', 'permission denied', 'nor the list');
select t.refused('select public.claim_chat_copies()', 'permission denied', 'nor take entries as the server');
select t.refused($q$select public.finish_chat_copies(gen_random_uuid(), '[]', '{}', 'ok')$q$, 'permission denied', 'nor answer as the server');
select t.refused('select private.run_chat_copies()', 'permission denied', 'nor start the job');
select t.ok(public.my_chat_copies_waiting() is null and public.claim_my_chat_copies() is null,
            'Cherishly writes for Anna''s account, so her browser gets nothing');
reset role;
select t.as_anon();
set local role anon;
select t.refused('select public.claim_chat_copies()', 'permission denied', 'a visitor cannot take entries');
select t.refused('select public.my_chat_copies_waiting()', 'permission denied', 'nor ask');
select t.refused('select public.claim_my_chat_copies()', 'permission denied', 'nor take their own');
select t.refused($q$select public.finish_my_chat_copies(gen_random_uuid(), '[]', '{}', 'ok')$q$, 'permission denied', 'nor answer');
reset role;
set local role service_role;
select t.refused('select * from private.chat_halves', 'permission denied', 'the server''s own role reads no secrets either');
reset role;

-- One writer at a time, and nothing leaves the list unconfirmed -------------------------------------

create temp table claims (n integer primary key, c jsonb);
grant all on claims to service_role, authenticated;
set local role service_role;
insert into claims values (1, public.claim_chat_copies('00000000-0000-4000-8000-0000000000a1'));
insert into claims values (2, public.claim_chat_copies('00000000-0000-4000-8000-0000000000a1'));
insert into claims values (3, public.claim_chat_copies('00000000-0000-4000-8000-0000000000a1'));
insert into claims values (4, public.claim_chat_copies());
reset role;
select t.ok((select count(distinct c ->> 'did') = 2 and bool_and(jsonb_array_length(c -> 'entries') = 5) from claims where n < 3),
            'the member who wrote has both sides of the chat copied');
select t.ok((select bool_and(c is null or not exists (select 1 from claims first where first.n < 3 and first.c ->> 'did' = claims.c ->> 'did'))
             from claims where n > 2), 'a second taker gets nothing the first one has');
select t.ok((select c ->> 'user_id' from claims where c ->> 'did' = 'did:plc:annaaaaaaaaaaaaaaaaaaaaa') = '00000000-0000-4000-8000-0000000000a1',
            'the server learns whose credential to use');
create function t.claim_of(did text) returns jsonb language sql stable as $$ select c from claims where c ->> 'did' = did order by n desc limit 1 $$;

-- a message while the first writer is at work, and a change of the chat record it is writing
select t.as_user('00000000-0000-4000-8000-0000000000c1');
set local role authenticated;
select public.send_message(current_setting('t.cid'), 'One more thing.');
reset role;
select private.queue_chat(current_setting('t.a'), (t.half(current_setting('t.a'), current_setting('t.cid'))).chat_key);
set local role service_role;
select t.ok((select c.c is null or not exists (select 1 from claims f where f.c ->> 'did' = c.c ->> 'did')
             from (select public.claim_chat_copies() as c) c), 'what comes in meanwhile waits for the writer that is there');
select t.ok(not public.finish_chat_copies(gen_random_uuid(), '[]', '{}', 'ok'), 'an answer to no claim counts for nothing');
select t.ok(public.finish_chat_copies((t.claim_of('did:plc:annaaaaaaaaaaaaaaaaaaaaa') ->> 'claim')::uuid,
              t.ids(t.claim_of('did:plc:annaaaaaaaaaaaaaaaaaaaaa')), '{}', 'ok', 'here|'), 'the writer reports');
select t.ok(not public.finish_chat_copies((t.claim_of('did:plc:annaaaaaaaaaaaaaaaaaaaaa') ->> 'claim')::uuid, '[]', '{}', 'away'), 'once');
reset role;
select t.ok((select array_agg(coalesce(w -> 'record' ->> 'text', 'chat') order by w -> 'record' ->> 'text' nulls first)
             from t.waiting(current_setting('t.a'), current_setting('t.cid')) w) = array['chat', 'One more thing.'],
            'what was confirmed is gone; what changed or came meanwhile stays');

-- a home that is away: the account waits, and longer each time
set local role service_role;
select public.finish_chat_copies((t.claim_of('did:plc:coupleaaaaaaaaaaaaaaaaaa') ->> 'claim')::uuid, '[]', '{}', 'away');
insert into claims values (5, public.claim_chat_copies());
insert into claims values (6, public.claim_chat_copies());
reset role;
select t.ok((select c ->> 'did' = 'did:plc:annaaaaaaaaaaaaaaaaaaaaa' and c ->> 'space' = 'here|' from claims where n = 5)
        and (select c is null from claims where n = 6), 'the account whose home is away waits, the other goes on');
select t.ok((select count(*) from t.waiting(current_setting('t.c'), current_setting('t.cid'))) = 6, 'and loses nothing');
select t.ok((select next_try_at = now() + interval '1 minute' from private.chat_copy_accounts where household_id = current_setting('t.c')), 'a minute first');
select t.ok(private.chat_copy_pause(2, false) = interval '2 minutes' and private.chat_copy_pause(5, false) = interval '16 minutes'
        and private.chat_copy_pause(50, false) = interval '1 hour' and private.chat_copy_pause(50, true) = interval '5 minutes',
            'then longer, up to an hour, or five minutes while a block waits');

-- a record that the home refuses, and a writer that never came back
set local role service_role;
select public.finish_chat_copies((t.claim_of('did:plc:annaaaaaaaaaaaaaaaaaaaaa') ->> 'claim')::uuid,
  jsonb_build_array(jsonb_build_object('id', t.claim_of('did:plc:annaaaaaaaaaaaaaaaaaaaaa') -> 'entries' -> 0 ->> 'id', 'rev', 2)),
  array[(t.claim_of('did:plc:annaaaaaaaaaaaaaaaaaaaaa') -> 'entries' -> 1 ->> 'id')::uuid], 'ok');
select t.ok(public.claim_chat_copies() is null, 'a refused record waits by itself');
reset role;
select t.ok((select count(*) = 1 and bool_and(attempts = 1 and next_try_at > now()) from private.chat_copies where household_id = current_setting('t.a')),
            'and stays on the list');
update private.chat_copies set next_try_at = now() where household_id = current_setting('t.a');
set local role service_role;
insert into claims values (7, public.claim_chat_copies());
select t.ok(public.claim_chat_copies() is null, 'taken again when its pause is over');
reset role;
update private.chat_copy_accounts set lease_until = now() - interval '1 second' where household_id = current_setting('t.a');
set local role service_role;
insert into claims values (8, public.claim_chat_copies());
select t.ok(public.finish_chat_copies((select (c ->> 'claim')::uuid from claims where n = 7), t.ids((select c from claims where n = 7)), '{}', 'ok') is false,
            'a writer that took too long can no longer report');
select t.ok(public.finish_chat_copies((select (c ->> 'claim')::uuid from claims where n = 8), t.ids((select c from claims where n = 8)), '{}', 'ok'),
            'the next one does the work');
reset role;
select t.ok(not exists (select 1 from private.chat_copies where household_id = current_setting('t.a')), 'Anna''s copy is complete');

-- Anna chose her own password at her home: the server no longer gets in, so her browser writes -------

select private.queue_chat(current_setting('t.a'), (t.half(current_setting('t.a'), current_setting('t.cid'))).chat_key);
set local role service_role;
insert into claims values (30, public.claim_chat_copies('00000000-0000-4000-8000-0000000000a1'));
select t.ok(public.finish_chat_copies((select (c ->> 'claim')::uuid from claims where n = 30), '[]', '{}', 'signed_out'), 'the home refuses the credential');
select t.ok(public.claim_chat_copies() is null, 'the server does not try again at once');
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select t.ok(public.my_chat_copies_waiting(), 'her browser is asked without a pause');
insert into claims values (31, public.claim_my_chat_copies());
select t.ok(public.finish_my_chat_copies((select (c ->> 'claim')::uuid from claims where n = 31), t.ids((select c from claims where n = 31)), '{}', 'ok'), 'and writes');
select t.ok(public.my_chat_copies_waiting() is false, 'it stays her browser''s work');
reset role;
select private.queue_chat(current_setting('t.a'), (t.half(current_setting('t.a'), current_setting('t.cid'))).chat_key);
update private.chat_copy_accounts set server_from = now() where household_id = current_setting('t.a');
set local role service_role;
insert into claims values (32, public.claim_chat_copies());
select t.ok(public.finish_chat_copies((select (c ->> 'claim')::uuid from claims where n = 32), t.ids((select c from claims where n = 32)), '{}', 'ok'),
            'the server looks again later, and gets in');
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select t.ok(public.my_chat_copies_waiting() is null, 'then it is the server''s work again');
reset role;
delete from claims where n in (30, 31, 32);

-- Block ---------------------------------------------------------------------------------------------

select set_config('t.a_secret', (t.half(current_setting('t.a'), current_setting('t.cid'))).secret, false);
select set_config('t.c_secret', (t.half(current_setting('t.c'), current_setting('t.cid'))).secret, false);
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.send_message(current_setting('t.cid'), 'My last words here.');
select public.block_household(current_setting('t.c'));
reset role;
select t.ok((t.half(current_setting('t.a'), current_setting('t.cid'))).secret is null
        and (t.half(current_setting('t.a'), current_setting('t.cid'))).blocked, 'the one who blocks loses their secret at once');
select t.ok((t.chat_entry(current_setting('t.a'), current_setting('t.cid')) -> 'record') - 'createdAt' - 'updatedAt' - 'peer' - 'app' - 'kind'
            = jsonb_build_object('$type', 'com.opendatingprotocol.chat', 'ended', true, 'blocked', true,
                'own', private.chat_commitment(current_setting('t.a_secret'), 'did:plc:annaaaaaaaaaaaaaaaaaaaaa'))
        and t.chat_entry(current_setting('t.a'), current_setting('t.cid')) -> 'record' ->> 'own' = (t.half(current_setting('t.c'), current_setting('t.cid'))).peer,
            'and their record says blocked, without a secret, and keeps what the other side holds of it');
select t.ok((t.half(current_setting('t.c'), current_setting('t.cid'))).secret = current_setting('t.c_secret')
        and not (t.half(current_setting('t.c'), current_setting('t.cid'))).blocked, 'the other side learns nothing of it');
set local role service_role;
insert into claims values (9, public.claim_chat_copies());
reset role;
select t.ok((select c ->> 'did' = 'did:plc:annaaaaaaaaaaaaaaaaaaaaa' and (c -> 'entries' -> 0 ->> 'urgent')::boolean
                and c -> 'entries' -> 0 -> 'record' ->> 'blocked' = 'true' and c -> 'entries' -> 1 -> 'record' ->> 'text' = 'My last words here.'
             from claims where n = 9), 'the block is written before what waited longer');
set local role service_role;
select public.finish_chat_copies((select (c ->> 'claim')::uuid from claims where n = 9), '[]', '{}', 'away');
reset role;

-- both block, then both unblock
select t.as_user('00000000-0000-4000-8000-0000000000c1');
set local role authenticated;
select public.block_household(current_setting('t.a'));
reset role;
select t.ok((t.chat_entry(current_setting('t.c'), current_setting('t.cid')) -> 'record') ? 'blocked'
        and not (t.chat_entry(current_setting('t.c'), current_setting('t.cid')) -> 'record') ? 'mine', 'when both block, both lose their secret');
select t.ok((select next_try_at <= now() from private.chat_copy_accounts where household_id = current_setting('t.c')), 'a block does not wait for a pause to end');
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.unblock_household(current_setting('t.c'));
reset role;
select t.ok((t.half(current_setting('t.a'), current_setting('t.cid'))).blocked
        and (t.half(current_setting('t.a'), current_setting('t.cid'))).secret is null, 'unblocking brings nothing back while the other side still blocks');
select t.as_user('00000000-0000-4000-8000-0000000000c1');
set local role authenticated;
select public.unblock_household(current_setting('t.a'));
reset role;
select t.ok((select closed_at is null from public.conversations where id = current_setting('t.cid')), 'the chat is open again');
select t.ok((select count(distinct h.secret) = 2 and bool_and(not h.blocked and h.secret not in (current_setting('t.a_secret'), current_setting('t.c_secret')))
             from private.chat_halves h where h.conversation_id = current_setting('t.cid')), 'with a new pair of secrets');
select t.ok((t.half(current_setting('t.a'), current_setting('t.cid'))).peer
            = private.chat_commitment((t.half(current_setting('t.c'), current_setting('t.cid'))).secret, 'did:plc:coupleaaaaaaaaaaaaaaaaaa'), 'that belong to each other');
select t.ok((select bool_and((e ->> 'renewed')::boolean and e -> 'record' ? 'mine' and not e -> 'record' ?| array['blocked', 'own']) and count(*) = 2
             from (select t.chat_entry(hh, current_setting('t.cid')) e from unnest(array[current_setting('t.a'), current_setting('t.c')]) hh) x),
            'and both records are written again');

-- A profile without an account ------------------------------------------------------------------------

select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select set_config('t.like2', public.send_like((select id from public.listings where headline = 'Anna in VR'),
  'Your listing made me smile, shall we meet in VRChat?') ->> 'id', false);
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.answer_like(current_setting('t.like2'), 'yes');
reset role;
select set_config('t.cid2', (select id from public.conversations where household_a = least(current_setting('t.a'), current_setting('t.d'))
  and household_b = greatest(current_setting('t.a'), current_setting('t.d'))), false);
select t.ok(not (t.chat_entry(current_setting('t.a'), current_setting('t.cid2')) -> 'record') ? 'peer'
        and (t.chat_entry(current_setting('t.d'), current_setting('t.cid2')) -> 'record') ? 'peer', 'Anna''s copy does not wait for Dan''s account');
select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select t.ok(public.my_chat_copies_waiting() is null and public.claim_my_chat_copies() is null, 'without an account there is nowhere to write');
reset role;
set local role service_role;
select t.ok(not exists (select 1 from generate_series(1, 5) g, lateral (select public.claim_chat_copies() c) x
                        where g > 0 and x.c ->> 'user_id' = '00000000-0000-4000-8000-0000000000d1'), 'nor for the server');
reset role;
select t.ok((select count(*) from t.waiting(current_setting('t.d'), current_setting('t.cid2'))) = 2, 'Dan''s entries wait');

-- Dan connects an account of his own, which Cherishly does not manage
select t.account(current_setting('t.d'), '00000000-0000-4000-8000-0000000000d1', 'did:plc:danielaaaaaaaaaaaaaaaaaa', false);
select t.ok(t.chat_entry(current_setting('t.a'), current_setting('t.cid2')) -> 'record' ->> 'peer'
            = private.chat_commitment((t.half(current_setting('t.d'), current_setting('t.cid2'))).secret, 'did:plc:danielaaaaaaaaaaaaaaaaaa'),
            'now Anna''s copy commits to it');
select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select t.ok(public.my_chat_copies_waiting(), 'his browser has something to write');
insert into claims values (20, public.claim_my_chat_copies());
select t.ok(not public.my_chat_copies_waiting() and public.claim_my_chat_copies() is null, 'one browser at a time');
reset role;
select t.ok((select c ->> 'did' = 'did:plc:danielaaaaaaaaaaaaaaaaaa' and not c ? 'user_id' and jsonb_array_length(c -> 'entries') = 2
                and position((t.half(current_setting('t.a'), current_setting('t.cid2'))).secret in c::text) = 0
             from claims where n = 20), 'only what belongs to his own account');
update private.chat_copy_accounts set lease_id = null, lease_until = null, next_try_at = now() where household_id <> current_setting('t.d') and household_id not in (select hh from t.before);
set local role service_role;
do $$
declare n integer := 21; x jsonb;
begin -- strangers' accounts may be due too: they are claimed as well and left as they are
  loop
    x := public.claim_chat_copies();
    exit when x is null;
    insert into claims values (n, x);
    n := n + 1;
  end loop;
end $$;
reset role;
select t.ok((select count(c) = 2 and bool_and(c ->> 'did' <> 'did:plc:danielaaaaaaaaaaaaaaaaaa') from claims
             where n > 20 and c is not null and c ->> 'did' in (select l.did from public.odp_profile_links l where l.household_id not in (select hh from t.before))),
            'the server leaves his account to him');
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select t.ok(not public.finish_my_chat_copies((select (c ->> 'claim')::uuid from claims where n = 20), t.ids((select c from claims where n = 20)), '{}', 'ok')
        and not public.finish_my_chat_copies((select (c ->> 'claim')::uuid from claims where n = 21), '[]', '{}', 'ok'),
            'nobody answers for another account, or for the server');
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select t.ok(public.finish_my_chat_copies((select (c ->> 'claim')::uuid from claims where n = 20), t.ids((select c from claims where n = 20)), '{}', 'ok'), 'he does');
select t.ok(public.my_chat_copies_waiting() is false, 'then nothing waits');
reset role;
select t.ok(not exists (select 1 from private.chat_copies where household_id = current_setting('t.d')), 'his copy is complete');

-- Someone leaves: what they wrote is still written into the other person's account
select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select public.delete_my_account();
reset role;
select t.ok(not exists (select 1 from public.conversations where id = current_setting('t.cid2')), 'the chat is gone here');
select t.ok(not exists (select 1 from private.chat_halves where household_id = current_setting('t.d')), 'with everything of the one who left');
select t.ok((select count(*) from private.chat_halves h where h.household_id = current_setting('t.a') and h.conversation_id is null) = 1
        and position('Your listing made me smile' in t.all_words(current_setting('t.a'))) > 0, 'and Anna still gets her copy');

-- Example profiles, and chats that were open before ---------------------------------------------------

insert into public.households (id, kind, display_name, about, picture, picture_kind, verified, example)
values ('hh_t_example', 'single', 'Example', '', '', 'none', false, true);
insert into public.conversations (id, household_a, household_b, kind)
select 'c_t_example', least(current_setting('t.a'), 'hh_t_example'), greatest(current_setting('t.a'), 'hh_t_example'), kind
from public.conversations where id = current_setting('t.cid');
insert into public.messages (id, conversation_id, household_id, via, body) values ('m_t_example', 'c_t_example', 'hh_t_example', 'person', 'Hello there');
select t.ok(not exists (select 1 from private.chat_halves h where h.conversation_id = 'c_t_example' or h.household_id = 'hh_t_example')
        and not exists (select 1 from private.message_keys where message_id = 'm_t_example'), 'a chat with an example profile is not copied');

delete from private.chat_halves where conversation_id = current_setting('t.cid');
delete from private.message_keys where message_id in (select id from public.messages where conversation_id in (select id from public.conversations where household_a not in (select hh from t.before) or household_b not in (select hh from t.before)));
select private.start_chat_copies(c) from public.conversations c where c.id = current_setting('t.cid');
select t.ok((select count(*) from t.waiting(current_setting('t.a'), current_setting('t.cid')) w where w -> 'record' ? 'text')
            = (select count(*) from public.messages where conversation_id = current_setting('t.cid'))
        and (t.half(current_setting('t.a'), current_setting('t.cid'))).peer is not null, 'a chat from before is copied with all its messages');

-- The job ---------------------------------------------------------------------------------------------
-- The request is made only where pg_net is a stand-in that never sends.

update private.chat_copy_accounts set lease_id = null, lease_until = null, next_try_at = now();
do $$
begin
  if to_regclass('net._http_response') is not null then return; end if;
  delete from vault.secrets where name in ('chat_copies_key', 'chat_copies_url');
  perform t.ok(private.run_chat_copies() is null, 'without the key and the address nothing is called');
  perform vault.create_secret('a-key-of-this-test', 'chat_copies_key');
  perform vault.create_secret('https://test.invalid/odp-managed', 'chat_copies_url');
  perform t.ok(private.run_chat_copies() is not null, 'something waits, so the writer is called');
  perform t.ok((select q.headers ->> 'Authorization' = 'Bearer a-key-of-this-test' and q.body::jsonb = '{"operation": "copy-chats"}'
                from net.http_request_queue q where q.url = 'https://test.invalid/odp-managed'), 'with the key');
end
$$;
-- the job looks at every account, so for "nothing waits" the list must be empty of strangers' entries too
delete from private.chat_copies;
select t.ok(private.run_chat_copies() is null, 'an empty list calls nobody');

-- The member's address for the backup home -------------------------------------------------------------

set local role service_role;
select t.ok(public.backup_email('00000000-0000-4000-8000-0000000000a1', 'backup-1') = 'anna@test.invalid', 'a home that has no address yet gets it');
select public.note_backup_email('00000000-0000-4000-8000-0000000000a1', 'backup-1', 'anna@test.invalid', false);
select t.ok(public.backup_email('00000000-0000-4000-8000-0000000000a1', 'backup-1') is null, 'one that did not keep it is not asked again today');
select t.ok(public.backup_email('00000000-0000-4000-8000-0000000000a1', 'backup-2') is not null
        and public.backup_email('00000000-0000-4000-8000-0000000000a1') is not null, 'another home, or a new copy, gets it');
select public.note_backup_email('00000000-0000-4000-8000-0000000000a1', 'backup-1', 'anna@test.invalid', true);
select t.ok(public.backup_email('00000000-0000-4000-8000-0000000000a1', 'backup-1') is null, 'sent once');
reset role;
update auth.users set email = 'anna.new@test.invalid' where id = '00000000-0000-4000-8000-0000000000a1';
set local role service_role;
select t.ok(public.backup_email('00000000-0000-4000-8000-0000000000a1', 'backup-1') = 'anna.new@test.invalid', 'and again when it changed');
reset role;
update auth.users set email_confirmed_at = null where id = '00000000-0000-4000-8000-0000000000a1';
set local role service_role;
select t.ok(public.backup_email('00000000-0000-4000-8000-0000000000a1') is null, 'an address that is not confirmed is never sent');
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select t.refused($q$select public.backup_email('00000000-0000-4000-8000-0000000000c1')$q$, 'permission denied', 'members cannot ask for an address');
reset role;

-- Earlier chats (0107): what a member brings in from their own account, the chat that is only to be
-- read, two halves that fit (and all those that do not), whose words are shown to whom, blocks from
-- another app, and a chat whose other side left. The app's own part is tested in
-- src/lib/open-dating/chat-import.test.ts.

grant usage on schema t to service_role;
delete from private.chat_copies where household_id not in (select hh from t.before);

-- Helpers --------------------------------------------------------------------------------------------

create function t.account(hh text, id uuid, did text) returns void language sql as $$
  insert into public.odp_profile_links (household_id, did, profile_uri, listing_uri, author_user_id)
  values (hh, did,
    'at:space/' || did || '/com.opendatingprotocol.datingSpace/profile/' || did || '/com.opendatingprotocol.profile/self',
    'at:space/' || did || '/com.opendatingprotocol.datingSpace/profile/' || did || '/com.opendatingprotocol.listing/2222222222222', id)
$$;
-- A record's name, and a secret, made from a word.
create function t.k(n integer) returns text language sql immutable as $$
  select '3k' || translate(lpad(n::text, 11, '0'), '0123456789', '234567abcd')
$$;
create function t.secret(word text) returns text language sql immutable as $$
  select private.base64url(sha256(convert_to(word, 'UTF8')))
$$;
create function t.fits(word text, did text) returns text language sql immutable as $$
  select private.chat_commitment(t.secret(word), did)
$$;
create function t.ago(n integer) returns text language sql stable as $$ select private.iso(now() - make_interval(hours => n)) $$;
create function t.chat(n integer, app text, mine text, peer text, extra jsonb default '{}') returns jsonb language sql stable as $$
  select jsonb_strip_nulls(jsonb_build_object('key', t.k(n), 'createdAt', t.ago(1000), 'app', app, 'kind', 'date', 'mine', mine, 'peer', peer)) || extra
$$;
create function t.line(n integer, chat integer, mine boolean, words text, hours integer, extra jsonb default '{}') returns jsonb language sql stable as $$
  select jsonb_build_object('key', t.k(n), 'chat', t.k(chat), 'mine', mine, 'text', words, 'createdAt', t.ago(hours), 'via', 'person') || extra
$$;
-- What the app does when it is opened: the chats, then the messages, each time looking for what fits.
create function t.bring(id uuid, did text, chats jsonb, lines jsonb default '[]', finished boolean default true) returns jsonb language plpgsql as $$
declare
  r jsonb;
begin
  perform t.as_user(id);
  set local role authenticated;
  r := public.bring_chats(did, chats);
  perform public.connect_my_chats(did, true);
  r := r || jsonb_build_object('lines', public.bring_chat_messages(did, lines,
    case when finished then jsonb_build_object('newest', coalesce((select max(e ->> 'key') from jsonb_array_elements(lines) e), t.k(1)), 'rest', null, 'whole', true) end));
  perform public.connect_my_chats(did);
  reset role;
  return r;
end
$$;
create function t.earlier(id uuid) returns jsonb language plpgsql as $$
declare r jsonb; begin
  perform t.as_user(id); set local role authenticated; r := public.list_earlier_chats(); reset role; return r;
end $$;
create function t.open_chats(id uuid) returns jsonb language plpgsql as $$
declare r jsonb; begin
  perform t.as_user(id); set local role authenticated; r := public.list_conversations(); reset role; return r;
end $$;
create function t.old(id uuid, n integer) returns jsonb language plpgsql as $$
declare r jsonb; begin
  perform t.as_user(id); set local role authenticated; r := public.read_earlier_chat('old_' || t.k(n)); reset role; return r;
end $$;
create function t.read(id uuid, cid text) returns jsonb language plpgsql as $$
declare r jsonb; begin
  perform t.as_user(id); set local role authenticated; r := public.read_messages(cid, null, null, 200); reset role; return r;
end $$;
create function t.say(id uuid, cid text, words text) returns void language plpgsql as $$
begin perform t.as_user(id); set local role authenticated; perform public.send_message(cid, words); reset role; end $$;
create function t.words(chat jsonb) returns text[] language sql immutable as $$
  select coalesce(array_agg(m ->> 'text' order by n), '{}') from jsonb_array_elements(chat -> 'messages') with ordinality x (m, n)
$$;
-- Every field name anywhere in an answer.
create function t.fields(j jsonb) returns text[] language sql immutable as $$
  with recursive all_of (k, v) as (
    select null::text, j
    union all
    select x.k, x.v from all_of a cross join lateral (
      select e.key as k, e.value as v from jsonb_each(case when jsonb_typeof(a.v) = 'object' then a.v else '{}' end) e
      union all
      select null, i.value from jsonb_array_elements(case when jsonb_typeof(a.v) = 'array' then a.v else '[]' end) i) x)
  select coalesce(array_agg(distinct k order by k), '{}') from all_of where k is not null
$$;
-- Everything the import must leave alone, as one text.
create function t.quiet() returns text language sql stable as $$
  select concat_ws('|', (select count(*) from public.messages), (select count(*) from private.email_log), (select count(*) from public.likes),
    (select count(*) from public.activity), (select count(*) from private.profile_checks), (select string_agg(h.last_active::text, ',' order by h.id) from public.households h))
$$;
create function t.hh(id uuid) returns text language sql stable as $$ select private.household_of(t.person(id)) $$;
create function t.sees(id uuid, other uuid) returns boolean language sql stable as $$ select private.sees_household(t.person(id), t.hh(other)) $$;
create function t.a() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000065a1'::uuid $$;
create function t.b() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000065b1'::uuid $$;
create function t.c() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000065c1'::uuid $$;
create function t.c2() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000065c2'::uuid $$;
create function t.d() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000065d1'::uuid $$;
create function t.e() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000065e1'::uuid $$;
create function t.checked() returns void language plpgsql as $$
begin -- published profiles count as checked: the 30-second window cannot pass inside one transaction
  delete from private.profile_checks;
  if to_regclass('private.publish_guards') is not null then execute 'delete from private.publish_guards'; end if;
end $$;
create function t.single(id uuid, words text) returns void language plpgsql as $$
begin
  perform t.as_user(id);
  set local role authenticated;
  perform public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
    t.listing(array['women', 'men', 'couples'], array['dating', 'meet_couple'], array['vrchat'], words));
  reset role;
end $$;
grant execute on all functions in schema t to anon, authenticated, service_role;

-- Anna, Ben, a couple (Carl and Cleo), Dora and Eve, each with an account ---------------------------

select t.user(t.a(), 'anna65@test.invalid', 'Annabella', 31);
select t.user(t.b(), 'ben65@test.invalid', 'Benedict', 35);
select t.user(t.c(), 'carl65@test.invalid', 'Carlton', 35);
select t.user(t.c2(), 'cleo65@test.invalid', 'Cleopatra', 33);
select t.user(t.d(), 'dora65@test.invalid', 'Dorothea', 30);
select t.user(t.e(), 'eve65@test.invalid', 'Evangeline', 30);
select t.single(t.a(), 'Anna65 in VR');
select t.single(t.b(), 'Ben65 in VR');
select t.single(t.d(), 'Dora65 in VR');
select t.single(t.e(), 'Eve65 in VR');
select t.as_user(t.a());
set local role authenticated;
select set_config('t.key', public.rotate_assistant_key(), false);
select public.set_mandate('{"browse":true,"chat":true}', 10);
reset role;
select t.as_user(t.c());
set local role authenticated;
select public.finish_wizard('{"kind":"couple","me":{"genders":["Man"]},"partners":[{"name":"Cleopatra","genders":["Woman"]}]}',
  t.listing(array['women'], array['social', 'invite_single'], array['vrchat'], 'The two of us 65'));
select set_config('t.token', public.my_invites() -> 0 ->> 'token', false);
reset role;
select t.as_user(t.c2());
set local role authenticated;
select public.accept_invite(current_setting('t.token'));
reset role;
select t.account(t.hh(t.a()), t.a(), 'did:plc:annaaaaaaaaaaaaaaaaaaaaa');
select t.account(t.hh(t.b()), t.b(), 'did:plc:benaaaaaaaaaaaaaaaaaaaaa');
select t.account(t.hh(t.c()), t.c(), 'did:plc:coupleaaaaaaaaaaaaaaaaaa');
select t.account(t.hh(t.d()), t.d(), 'did:plc:doraaaaaaaaaaaaaaaaaaaaa');
insert into public.odp_member_links (person_id, household_id, member_key) values
  (t.person(t.a()), t.hh(t.a()), 'key-anna'), (t.person(t.b()), t.hh(t.b()), 'key-ben'),
  (t.person(t.c()), t.hh(t.c()), 'key-carl'), (t.person(t.c2()), t.hh(t.c()), 'key-cleo');
select t.checked();
select set_config('t.quiet', t.quiet(), false);
select t.ok(t.sees(t.a(), t.b()) and t.sees(t.b(), t.a()) and t.sees(t.a(), t.c()) and t.sees(t.a(), t.d()), 'they all see each other');

-- Who may bring in what -------------------------------------------------------------------------------

select t.as_user(t.a());
set local role authenticated;
select t.ok(public.my_chat_reading() = '{"did": "did:plc:annaaaaaaaaaaaaaaaaaaaaa", "newest": null, "rest": null, "whole": true}', 'nothing was read yet');
select t.refused($q$select public.bring_chats('did:plc:benaaaaaaaaaaaaaaaaaaaaa', '[]')$q$, 'not_yours', 'nobody brings in another account''s chats');
select t.refused($q$select public.bring_chat_messages('did:plc:benaaaaaaaaaaaaaaaaaaaaa', '[]')$q$, 'not_yours', 'nor its messages');
select t.refused($q$select public.connect_my_chats('did:plc:benaaaaaaaaaaaaaaaaaaaaa')$q$, 'not_yours', 'nor connects them');
select t.refused($q$select public.bring_chats('did:plc:annaaaaaaaaaaaaaaaaaaaaa', (select jsonb_agg('{}'::jsonb) from generate_series(1, 101)))$q$, 'bad_input', 'at most 100 chats at once');
select t.refused($q$select public.bring_chat_messages('did:plc:annaaaaaaaaaaaaaaaaaaaaa', (select jsonb_agg('{}'::jsonb) from generate_series(1, 101)))$q$, 'bad_input', 'and 100 messages');
select t.refused($q$select public.bring_chats('did:plc:annaaaaaaaaaaaaaaaaaaaaa', '{}')$q$, 'bad_input', 'in a list');
select t.refused('select * from private.kept_messages', 'permission denied', 'members cannot read what was brought in');
select t.refused('select * from private.chat_readings', 'permission denied', 'nor how far it was read');
select t.refused('select * from private.chat_joins', 'permission denied', 'nor what was connected');
select t.refused($q$select private.settle_halves('x')$q$, 'permission denied', 'nor connect for someone else');
select t.refused($q$select private.leave_chats_behind('x')$q$, 'permission denied', 'nor make someone leave');
reset role;
select t.as_user(t.c2());
set local role authenticated;
select t.ok(public.my_chat_reading() is null, 'the account of a couple belongs to the one who connected it');
select t.refused($q$select public.bring_chats('did:plc:coupleaaaaaaaaaaaaaaaaaa', '[]')$q$, 'not_yours', 'the other one brings in nothing for it');
reset role;
select t.as_user(t.e());
set local role authenticated;
select t.ok(public.my_chat_reading() is null, 'without an account there is nothing to read');
reset role;
select t.as_anon();
set local role anon;
select t.refused('select public.my_chat_reading()', 'permission denied', 'a visitor has nothing to do here');
select t.refused($q$select public.bring_chats('x', '[]')$q$, 'permission denied', 'nor to bring');
select t.refused($q$select public.connect_my_chats('x')$q$, 'permission denied', 'nor to connect');
select t.refused($q$select public.note_earlier_chat('old_x', 'x')$q$, null, 'nor to note');
select t.refused('select public.list_earlier_chats()', null, 'nor to see');
reset role;
set local role service_role;
select t.refused('select * from private.kept_messages', 'permission denied', 'the server''s own role reads no words either');
reset role;

-- Only to be read ---------------------------------------------------------------------------------------

-- 1: with Ben, from Harbor. 2: with someone who never came. 3: nothing was written. 4 to 6: broken.
create temp table brought (name text primary key, chats jsonb, lines jsonb);
grant select on brought to authenticated;
insert into brought values ('anna',
  jsonb_build_array(
    t.chat(1, 'Harbor', t.secret('anna-ben'), t.fits('ben-anna', 'did:plc:benaaaaaaaaaaaaaaaaaaaaa')),
    t.chat(2, E'  Night\u202E\nOwl <b> ', t.secret('anna-x'), t.fits('x-anna', 'did:plc:nobodyaaaaaaaaaaaaaaaaaa'), '{"ended": true, "note": "The one with the owl."}'),
    t.chat(3, 'Harbor', t.secret('anna-y'), t.fits('y-anna', 'did:plc:nobodyaaaaaaaaaaaaaaaaaa')),
    t.chat(4, 'Harbor', null, null) - 'app', t.chat(5, 'Harbor', null, null, '{"createdAt": "yesterday"}'), '{"key": "not a key", "app": "Harbor"}'),
  jsonb_build_array(
    t.line(101, 1, true, 'Hello from Anna.', 900, '{"person": "key-anna"}'),
    t.line(102, 1, false, 'Hello from Ben.', 899),
    t.line(103, 1, true, 'I wrote this one way.', 898, '{"person": "key-anna"}'),
    t.line(104, 1, false, 'Ben never wrote this.', 897),
    t.line(105, 1, false, 'Ben, as Anna has it.', 896),
    t.line(201, 2, false, 'Hoo hoo.', 800, '{"speaker": 2}'),
    t.line(202, 2, true, E'And you?\u0001', 799, '{"via": "assistant"}'),
    t.line(203, 2, true, '   ', 798), t.line(204, 2, true, repeat('x', 2001), 798), t.line(205, 9, true, 'No such chat.', 798),
    t.line(206, 2, true, 'No side.', 798) - 'mine', '7', '{}'));
select t.ok((select t.bring(t.a(), 'did:plc:annaaaaaaaaaaaaaaaaaaaaa', b.chats, b.lines) from brought b where name = 'anna')
            = '{"skipped": 3, "lines": {"new": 7, "room": true}}', 'broken records are left out, the rest comes in');
select t.ok((select skipped = 9 and messages = 7 and finished_at is not null and newest = t.k(206) and rest is null from private.chat_readings where household_id = t.hh(t.a())), 'and are counted');
select t.ok((select t.bring(t.a(), 'did:plc:annaaaaaaaaaaaaaaaaaaaaa', b.chats, b.lines) from brought b where name = 'anna')
            = '{"skipped": 3, "lines": {"new": 0, "room": true}}', 'the same again brings nothing new');
select t.as_user(t.a());
set local role authenticated;
select t.ok(public.my_chat_reading() ->> 'whole' = 'false', 'after that only what is new has to be read');
reset role;
update private.chat_readings set whole_at = now() - interval '8 days' where household_id not in (select hh from t.before);
select t.as_user(t.a());
set local role authenticated;
select t.ok(public.my_chat_reading() ->> 'whole' = 'true', 'and everything once a week');
reset role;

select t.ok(t.open_chats(t.a()) = '[]', 'nothing opens');
select t.ok(t.quiet() = current_setting('t.quiet'), 'no message, mail, like, activity or check comes of it, and nobody counts as active');
create function t.expect_list() returns jsonb language sql stable as $$ select jsonb_build_array(
  jsonb_build_object('id', 'old_' || t.k(2), 'read_only', true, 'app', 'Night Owl <b>', 'created_at', t.ago(1000), 'note', 'The one with the owl.',
    'last_message', jsonb_build_object('id', 'old_' || t.k(202), 'mine', true, 'person', 'Annabella', 'person_id', t.person(t.a()), 'via', 'assistant', 'text', 'And you?', 'at', t.ago(799))),
  jsonb_build_object('id', 'old_' || t.k(1), 'read_only', true, 'app', 'Harbor', 'created_at', t.ago(1000),
    'last_message', jsonb_build_object('id', 'old_' || t.k(105), 'mine', false, 'via', 'person', 'text', 'Ben, as Anna has it.', 'at', t.ago(896)))) $$;
select t.ok(t.earlier(t.a()) = t.expect_list(), 'the list holds exactly this, the latest first and without the empty chat');
select set_config('t.list', t.earlier(t.a())::text, false), set_config('t.chat1', t.old(t.a(), 1)::text, false);
select t.ok(t.words(current_setting('t.chat1')::jsonb) = array['Hello from Anna.', 'Hello from Ben.', 'I wrote this one way.', 'Ben never wrote this.', 'Ben, as Anna has it.'], 'Anna reads her own copy, oldest first');
select t.ok(t.fields(current_setting('t.list')::jsonb || (current_setting('t.chat1')::jsonb) || t.old(t.a(), 2))
            = array['app', 'at', 'conversation', 'created_at', 'id', 'last_message', 'messages', 'mine', 'note', 'person', 'person_id', 'read_only', 'speaker', 'text', 'via'],
            'and no answer has another field than these');
select t.ok((select array_agg(m ->> 'person') from jsonb_array_elements(current_setting('t.chat1')::jsonb -> 'messages') m where (m ->> 'mine')::boolean) = array['Annabella', 'Annabella']
        and not exists (select 1 from jsonb_array_elements(current_setting('t.chat1')::jsonb -> 'messages') m where not (m ->> 'mine')::boolean and m ? 'person'), 'only her own side has a name');
select t.ok(t.old(t.a(), 2) -> 'messages' -> 0 ->> 'speaker' = '2', 'the other side of a couple has a number');
create function t.names_no_one(answers text) returns boolean language sql stable as $$
  select not answers ~* ('benedict|benaaa|key-ben|coupleaaa|' || t.hh(t.b()) || '|' || t.person(t.b()) || '|' || t.b()::text || '|' || t.secret('anna-ben') || '|' || t.secret('ben-anna')
    || '|' || t.fits('ben-anna', 'did:plc:benaaaaaaaaaaaaaaaaaaaaa') || '|"(peer|mine_secret|secret|pair|blocked|ended|block_from|household_id|other|did|reason|picture|closed)"')
$$;
grant execute on all functions in schema t to authenticated;
select t.ok(t.names_no_one(current_setting('t.list') || current_setting('t.chat1')), 'nothing in them says who the other side is, or why it is only to be read');
select t.as_user(t.a());
set local role authenticated;
select t.ok(t.words(public.read_earlier_chat('old_' || t.k(1), 'old_' || t.k(103), 1)) = array['Hello from Ben.'], 'older lines, page by page');
select t.refused('select public.read_earlier_chat(''old_'' || t.k(9))', 'not_found', 'a chat that is not there');
select t.refused('select public.read_messages(''old_'' || t.k(1))', 'not_found', 'it is no conversation');
select t.refused('select public.send_message(''old_'' || t.k(1), ''Hello?'')', 'read_only', 'nobody writes in it');
select t.refused('select public.send_message(''old_'' || t.k(9), ''Hello?'')', 'read_only', 'and the refusal is the same for a chat that is not there');
reset role;
select t.as_user(t.b());
set local role authenticated;
select t.refused('select public.read_earlier_chat(''old_'' || t.k(1))', 'not_found', 'and nobody else reads it');
reset role;
select t.as_anon();
set local role anon;
select t.ok((select public.list_earlier_chats(current_setting('t.key'))) = current_setting('t.list')::jsonb, 'her assistant sees them as she does, marked');
select t.ok(public.read_earlier_chat('old_' || t.k(1), null, 50, current_setting('t.key')) = current_setting('t.chat1')::jsonb, 'and reads them');
select t.refused('select public.send_message(''old_'' || t.k(1), ''Hello?'', current_setting(''t.key''))', 'You can only read this chat', 'her assistant is told in plain words');
reset role;

-- The private note
delete from private.chat_copies where household_id not in (select hh from t.before);
select t.as_user(t.a());
set local role authenticated;
select t.ok(public.note_earlier_chat('old_' || t.k(1), '  Met at the lighthouse. ') = '{"ok": true, "note": "Met at the lighthouse."}', 'a note is saved');
select t.refused('select public.note_earlier_chat(''old_'' || t.k(1), repeat(''x'', 1001))', 'too_long', 'up to 1000 characters');
select t.refused('select public.note_earlier_chat(''old_'' || t.k(9), ''x'')', 'not_found', 'for a chat that is there');
reset role;
select t.ok((select count(*) = 1 and bool_and(j ->> 'part' = 'true' and j ->> 'noted' = 'true' and j -> 'record' ->> 'note' = 'Met at the lighthouse.' and j -> 'record' ->> 'app' = 'Harbor')
             from (select private.chat_copy_json(e) as j from private.chat_copies e where e.household_id = t.hh(t.a())) x), 'and written into her record, which stays what it was');
select t.bring(t.a(), 'did:plc:annaaaaaaaaaaaaaaaaaaaaa', b.chats) from brought b where name = 'anna';
select t.ok(t.earlier(t.a()) -> 1 ->> 'note' = 'Met at the lighthouse.', 'a record that was read before the note arrived there does not take it away');
select t.as_user(t.a());
set local role authenticated;
select public.set_mandate('{"browse":true,"chat":false}', 10);
reset role;
select t.as_anon();
set local role anon;
select t.refused('select public.note_earlier_chat(''old_'' || t.k(1), ''x'', current_setting(''t.key''))', 'not_permitted', 'an assistant that may not chat writes no note');
select t.refused('select public.list_earlier_chats(current_setting(''t.key''))', 'not_permitted', 'nor sees these chats');
reset role;
select t.as_user(t.a());
set local role authenticated;
select public.set_mandate('{"browse":true,"chat":true}', 10);
reset role;
select t.as_anon();
set local role anon;
select t.ok(public.note_earlier_chat('old_' || t.k(1), ' ', current_setting('t.key')) = '{"ok": true}', 'an empty note takes it away, for an assistant as well');
reset role;
select t.ok((select not j -> 'record' ? 'note' and j ->> 'noted' = 'true' from (select private.chat_copy_json(e) as j from private.chat_copies e where e.household_id = t.hh(t.a())) x), 'there too');
delete from private.chat_copies where household_id not in (select hh from t.before);
select set_config('t.quiet', t.quiet(), false); -- the assistant's switches were changed

-- Halves that do not fit ----------------------------------------------------------------------------------
-- Anna's account holds "anna-ben" and commits to ("ben-anna", Ben's account). None of these is that.

create temp table wrong (n integer primary key, what text, chats jsonb);
insert into wrong values
  (1, 'Ben''s half, copied word for word', jsonb_build_array(t.chat(41, 'Harbor', t.secret('ben-anna'), t.fits('anna-ben', 'did:plc:annaaaaaaaaaaaaaaaaaaaaa')))),
  (2, 'a half of one''s own that commits to Anna''s', jsonb_build_array(t.chat(42, 'Harbor', t.secret('dora'), t.fits('anna-ben', 'did:plc:annaaaaaaaaaaaaaaaaaaaaa')))),
  (3, 'Anna''s own half', jsonb_build_array(t.chat(43, 'Harbor', t.secret('anna-ben'), t.fits('ben-anna', 'did:plc:benaaaaaaaaaaaaaaaaaaaaa')))),
  (4, 'the two swapped', jsonb_build_array(t.chat(44, 'Harbor', t.fits('ben-anna', 'did:plc:benaaaaaaaaaaaaaaaaaaaaa'), t.secret('anna-ben')))),
  (5, 'only one side of it', jsonb_build_array(t.chat(45, 'Harbor', null, t.fits('anna-ben', 'did:plc:annaaaaaaaaaaaaaaaaaaaaa')))),
  (6, 'a made-up one', jsonb_build_array(t.chat(46, 'Harbor', t.secret('made up'), t.secret('nonsense')))),
  (7, 'and both halves in one account', jsonb_build_array(t.chat(47, 'Harbor', t.secret('p'), t.fits('q', 'did:plc:doraaaaaaaaaaaaaaaaaaaaa')),
      t.chat(48, 'Harbor', t.secret('q'), t.fits('p', 'did:plc:doraaaaaaaaaaaaaaaaaaaaa'))));
do $$
declare
  w record;
begin
  for w in select * from wrong order by n loop
    perform t.bring(t.d(), 'did:plc:doraaaaaaaaaaaaaaaaaaaaa', w.chats,
      jsonb_build_array(t.line(4000 + w.n, 40 + w.n, true, 'Let me in.', 10)));
    perform t.ok(t.open_chats(t.d()) = '[]' and t.open_chats(t.a()) = '[]', 'opens nothing: ' || w.what);
    -- the other order
    perform t.bring(t.a(), 'did:plc:annaaaaaaaaaaaaaaaaaaaaa', (select chats from brought where name = 'anna'));
    perform t.ok(t.open_chats(t.d()) = '[]' and t.open_chats(t.a()) = '[]', 'nor when Anna comes second: ' || w.what);
    perform t.ok(t.earlier(t.a())::text = current_setting('t.list') and t.old(t.a(), 1)::text = current_setting('t.chat1'), 'and Anna''s answers stay the same, letter for letter: ' || w.what);
  end loop;
end $$;
select t.ok(t.sees(t.a(), t.d()) and t.sees(t.d(), t.a()) and not exists (select 1 from public.blocks where household_id not in (select hh from t.before)), 'nor is anyone kept apart by them');
select t.ok(not exists (select 1 from private.chat_halves where (conversation_id is not null or pair is not null) and household_id not in (select hh from t.before)), 'no half is tied to another');

-- Alive again ----------------------------------------------------------------------------------------------

insert into brought values ('ben',
  jsonb_build_array(t.chat(11, 'Harbor', t.secret('ben-anna'), t.fits('anna-ben', 'did:plc:annaaaaaaaaaaaaaaaaaaaaa'))),
  jsonb_build_array(
    t.line(101, 11, false, 'Hello from Anna.', 900),
    t.line(102, 11, true, 'Hello from Ben.', 899, '{"person": "key-ben"}'),
    t.line(103, 11, false, 'Anna, as Ben would like it.', 898),
    t.line(105, 11, true, 'Ben, as he wrote it.', 896),
    t.line(106, 11, true, 'Anna was away when Ben wrote this.', 895),
    t.line(107, 11, false, 'Anna never wrote this.', 894)));
select t.bring(t.b(), 'did:plc:benaaaaaaaaaaaaaaaaaaaaa', b.chats, '[]', false) from brought b where name = 'ben';
select t.ok(t.open_chats(t.a()) = '[]' and t.open_chats(t.b()) = '[]', 'while Ben''s account is still being read the chat waits');
select t.ok(t.earlier(t.a())::text = current_setting('t.list'), 'and Anna sees no sign of him');
delete from private.chat_copies where household_id not in (select hh from t.before);
select t.bring(t.b(), 'did:plc:benaaaaaaaaaaaaaaaaaaaaa', b.chats, b.lines) from brought b where name = 'ben';
select set_config('t.cid', t.open_chats(t.a()) -> 0 ->> 'id', false);
select t.ok(jsonb_array_length(t.open_chats(t.a())) = 1 and t.open_chats(t.b()) -> 0 ->> 'id' = current_setting('t.cid'), 'the same chat opens for both');
select t.ok(t.open_chats(t.a()) -> 0 -> 'other' ->> 'display_name' = 'Benedict' and t.open_chats(t.b()) -> 0 -> 'other' ->> 'display_name' = 'Annabella', 'with their names');
select t.ok((t.open_chats(t.a()) -> 0) ? 'joined_at' and (t.open_chats(t.a()) -> 0 ->> 'closed') = 'false', 'and since when it is open');
select t.ok(jsonb_array_length(t.earlier(t.a())) = 1 and t.earlier(t.b()) = '[]', 'it is no longer among the chats to read');
select t.ok(t.old(t.a(), 1) = jsonb_build_object('opened_as', current_setting('t.cid')), 'and its old address says where it is now');
select t.ok(t.words(t.read(t.a(), current_setting('t.cid'))) = array['Hello from Anna.', 'Hello from Ben.', 'I wrote this one way.',
  'Ben never wrote this.', 'Ben, as he wrote it.', 'Anna was away when Ben wrote this.'], 'Anna reads Ben''s words as his own account has them, and her own copy''s line that he does not have');
select t.ok(t.words(t.read(t.b(), current_setting('t.cid'))) = array['Hello from Anna.', 'Hello from Ben.', 'I wrote this one way.',
  'Ben, as he wrote it.', 'Anna was away when Ben wrote this.', 'Anna never wrote this.'], 'Ben reads Anna''s words as her account has them, and never what she only claims he wrote');
select t.ok((select bool_and(m ->> 'from' = 'Harbor') and array_agg(m ->> 'author') = array['Annabella', 'Benedict', 'Annabella', 'Benedict', 'Benedict', 'Benedict']
             from jsonb_array_elements(t.read(t.a(), current_setting('t.cid')) -> 'messages') m), 'each line says who and from which app');
select t.ok((select count(*) = count(distinct m ->> 'id') from jsonb_array_elements(t.read(t.a(), current_setting('t.cid')) -> 'messages') m), 'every line has a name of its own');
select t.ok(t.quiet() = current_setting('t.quiet'), 'no mail, no check, no like and no statistics come of it');
select t.ok((t.open_chats(t.a()) -> 0 ->> 'unread')::integer = 1 and (t.open_chats(t.b()) -> 0 ->> 'unread')::integer = 0, 'one line was news to Anna, none to Ben');
select t.as_user(t.a());
set local role authenticated;
select t.ok((public.my_account() ->> 'unread')::integer = 1, 'counted like any new message');
select public.mark_conversation_read(current_setting('t.cid'));
reset role;
update private.kept_messages set shared_at = now() - interval '1 second' where shared_at is not null and household_id not in (select hh from t.before);
select t.ok((t.open_chats(t.a()) -> 0 ->> 'unread')::integer = 0, 'and read like one');
select t.ok((select array_agg(e.household_id || ' ' || e.body) = array[t.hh(t.a()) || ' Anna was away when Ben wrote this.'] and bool_and(e.chat_key = t.k(1) and not e.mine and e.message_key = t.k(106)) from private.chat_copies e where e.household_id not in (select hh from t.before)),
            'it goes into Anna''s account under its own key, and nothing goes back to where it came from');

select t.say(t.a(), current_setting('t.cid'), 'You are here!');
select t.say(t.b(), current_setting('t.cid'), 'I am.');
select t.ok((t.words(t.read(t.a(), current_setting('t.cid'))))[7:8] = array['You are here!', 'I am.']
        and (t.words(t.read(t.b(), current_setting('t.cid'))))[7:8] = array['You are here!', 'I am.'], 'both write on, below the older lines');
select t.ok((select count(*) = 4 and count(distinct e.message_key) = 2 and bool_and(e.chat_key = case when e.household_id = t.hh(t.a()) then t.k(1) else t.k(11) end)
             from private.chat_copies e where e.body in ('You are here!', 'I am.')), 'and it goes on in the same chat of both accounts');
update public.conversation_members set last_read_at = now() - interval '0.5 seconds'; -- the clock stands still in a test
select t.ok((t.open_chats(t.a()) -> 0 ->> 'unread')::integer = 1 and t.open_chats(t.a()) -> 0 -> 'last_message' ->> 'text' = 'I am.', 'as in any chat');
-- page by page, back and forth, nothing twice and nothing left out
create function t.pages(id uuid, cid text, forth boolean) returns text[] language plpgsql as $$
declare
  got text[] := '{}';
  page jsonb;
  mark text;
begin
  perform t.as_user(id);
  set local role authenticated;
  if forth then mark := public.read_messages(cid, null, null, 200) -> 'messages' -> 0 ->> 'id'; end if;
  loop
    page := public.read_messages(cid, case when not forth then mark end, case when forth then mark end, 3) -> 'messages';
    exit when jsonb_array_length(page) = 0;
    got := case when forth then got || t.words(jsonb_build_object('messages', page)) else t.words(jsonb_build_object('messages', page)) || got end;
    mark := page -> (case when forth then -1 else 0 end) ->> 'id';
  end loop;
  reset role;
  return got;
end $$;
select t.ok(t.pages(t.a(), current_setting('t.cid'), false) = t.words(t.read(t.a(), current_setting('t.cid'))), 'reading back');
select t.ok(t.pages(t.a(), current_setting('t.cid'), true) = (t.words(t.read(t.a(), current_setting('t.cid'))))[2:], 'and forth');

-- the same again, and Cherishly's own lines when they come back from the account
create function t.state() returns text language plpgsql as $$ begin
  return concat_ws('|', t.read(t.a(), current_setting('t.cid')), t.read(t.b(), current_setting('t.cid')), t.earlier(t.a()), t.earlier(t.b()),
    (select count(*) from private.kept_messages where household_id not in (select hh from t.before)), (select count(*) from private.chat_copies where household_id not in (select hh from t.before)));
end $$;
select set_config('t.state', t.state(), false);
select t.bring(t.b(), 'did:plc:benaaaaaaaaaaaaaaaaaaaaa', b.chats, b.lines || (
    select jsonb_agg(jsonb_build_object('key', k.key, 'chat', t.k(11), 'mine', m.household_id = t.hh(t.b()), 'text', m.body, 'createdAt', private.iso(m.created_at), 'via', 'person'))
    from public.messages m join private.message_keys k on k.message_id = m.id where m.conversation_id = current_setting('t.cid'))) from brought b where name = 'ben';
select t.bring(t.a(), 'did:plc:annaaaaaaaaaaaaaaaaaaaaa', b.chats, b.lines) from brought b where name = 'anna';
select t.ok(t.state() = current_setting('t.state'), 'bringing everything in again changes nothing: no line is there twice');

-- They also met in a second app: one chat, all of it ---------------------------------------------------------

select t.bring(t.a(), 'did:plc:annaaaaaaaaaaaaaaaaaaaaa', jsonb_build_array(t.chat(51, 'Meadow', t.secret('anna-ben-2'), t.fits('ben-anna-2', 'did:plc:benaaaaaaaaaaaaaaaaaaaaa'))),
  jsonb_build_array(t.line(501, 51, true, 'From the meadow.', 950)));
select t.ok(jsonb_array_length(t.earlier(t.a())) = 2, 'one half of the second chat alone is only to be read');
-- Ben's account was read weeks ago. Now this chat is in it: first its record, and nothing opens
-- before his own copy of the lines was read, or he would get as news what he knows
create function t.stop_at(id uuid) returns text language plpgsql as $$
declare r text; begin
  perform t.as_user(id); set local role authenticated; r := public.my_chat_reading() ->> 'newest'; reset role; return r;
end $$;
create function t.news() returns text language sql stable as $$
  select concat_ws('|', t.open_chats(t.b()) -> 0 ->> 'unread', private.sent_today(t.hh(t.a())), (select count(*) from private.kept_messages where fresh))
$$;
select set_config('t.news', t.news(), false), set_config('t.stop', t.stop_at(t.b()), false);
select t.bring(t.b(), 'did:plc:benaaaaaaaaaaaaaaaaaaaaa', jsonb_build_array(t.chat(52, 'Meadow', t.secret('ben-anna-2'), t.fits('anna-ben-2', 'did:plc:annaaaaaaaaaaaaaaaaaaaaa'))), '[]', false);
select t.ok(jsonb_array_length(t.earlier(t.a())) = 2 and t.earlier(t.b()) = '[]' and not exists (select 1 from private.kept_messages where chat_key = t.k(51) and shared_at is not null), 'a chat that came in later waits for its own lines');
select t.ok(t.stop_at(t.b()) < current_setting('t.stop') and t.stop_at(t.b()) = private.tid((extract(epoch from t.ago(1024)::timestamptz) * 1000000)::bigint << 10), 'which are looked for from the day before it began');
select t.bring(t.b(), 'did:plc:benaaaaaaaaaaaaaaaaaaaaa', jsonb_build_array(t.chat(52, 'Meadow', t.secret('ben-anna-2'), t.fits('anna-ben-2', 'did:plc:annaaaaaaaaaaaaaaaaaaaaa'))),
  jsonb_build_array(t.line(501, 52, false, 'From the meadow.', 950)));
select t.ok(jsonb_array_length(t.open_chats(t.a())) = 1 and jsonb_array_length(t.earlier(t.a())) = 1 and t.earlier(t.b()) = '[]', 'both together join the chat that is there');
select t.ok(t.news() = current_setting('t.news'), 'and what stands in both copies is news to nobody');
select t.ok((t.words(t.read(t.a(), current_setting('t.cid'))))[1] = 'From the meadow.' and t.read(t.a(), current_setting('t.cid')) -> 'messages' -> 0 ->> 'from' = 'Meadow'
        and (t.words(t.read(t.b(), current_setting('t.cid'))))[1] = 'From the meadow.', 'with its lines in their place');
delete from private.chat_copies where household_id not in (select hh from t.before);
select t.say(t.a(), current_setting('t.cid'), 'Which copy gets this?');
select t.ok((select array_agg(e.chat_key order by e.chat_key) = array[t.k(1), t.k(11)] from private.chat_copies e where e.household_id not in (select hh from t.before)), 'later messages go to one chat per account, always the same');
select t.ok((select count(*) = 2 from private.chat_halves h where h.conversation_id = current_setting('t.cid') and h.is_current), 'one current half each');

-- Someone blocks here -----------------------------------------------------------------------------------------

select t.as_user(t.a());
set local role authenticated;
select public.block_household(t.hh(t.b()));
reset role;
select t.ok(t.open_chats(t.a()) = '[]' and t.open_chats(t.b()) = '[]', 'the chat closes for both');
select t.ok(jsonb_array_length(t.earlier(t.a())) = 1 and t.earlier(t.a()) -> 0 ->> 'app' = 'Night Owl <b>', 'the one who blocked has it nowhere');
select t.ok(jsonb_array_length(t.earlier(t.b())) = 2, 'the other keeps their own copies, to read');
select set_config('t.blocked', t.earlier(t.b())::text || t.old(t.b(), 11)::text || t.old(t.b(), 52)::text, false);
select t.ok(not current_setting('t.blocked') ~* ('annabella|annaaa|key-anna|' || t.hh(t.a()) || '|' || t.person(t.a()) || '|' || current_setting('t.cid') || '|block|closed|joined'), 'without her name, and without a word about why');
select t.ok(t.fields(t.earlier(t.b()) || t.old(t.b(), 11) || t.old(t.b(), 52))
            = array['app', 'at', 'conversation', 'created_at', 'id', 'last_message', 'messages', 'mine', 'person', 'person_id', 'read_only', 'text', 'via'], 'in the same fields as any chat to read');
select t.ok((t.words(t.old(t.b(), 11)))[6:9] = array['Anna never wrote this.', 'You are here!', 'I am.', 'Which copy gets this?'], 'with all he read until then');
select t.as_user(t.b());
set local role authenticated;
select t.refused('select public.read_messages(current_setting(''t.cid''))', 'not_found', 'the open chat is gone');
select t.refused('select public.send_message(current_setting(''t.cid''), ''Why?'')', 'not_found', 'and takes no message');
reset role;
-- Anna's record from before the block, brought in once more, and Ben's
delete from private.chat_copies where household_id not in (select hh from t.before); -- the block has long been written into her account
update private.chat_halves set secret_at = now() - interval '1 hour' where household_id not in (select hh from t.before);
select t.bring(t.a(), 'did:plc:annaaaaaaaaaaaaaaaaaaaaa', b.chats) from brought b where name = 'anna';
select t.bring(t.b(), 'did:plc:benaaaaaaaaaaaaaaaaaaaaa', b.chats) from brought b where name = 'ben';
select t.ok(t.open_chats(t.a()) = '[]' and t.open_chats(t.b()) = '[]' and (select b.via = 'person' from public.blocks b where b.blocked_household_id = t.hh(t.b())) and jsonb_array_length(t.earlier(t.a())) = 1, 'no record lifts a block made here');
select t.ok(not t.sees(t.d(), t.a()) and (select count(*) = 1 from public.blocks b where b.household_id = t.hh(t.a()) and b.via = 'account'), 'and it holds for the account with a copy of his half too');
-- a third app, where nobody blocked anybody: both halves fit, and the block made here still stands
select t.bring(t.a(), 'did:plc:annaaaaaaaaaaaaaaaaaaaaa', jsonb_build_array(t.chat(55, 'Pier', t.secret('anna-ben-3'), t.fits('ben-anna-3', 'did:plc:benaaaaaaaaaaaaaaaaaaaaa'))), jsonb_build_array(t.line(551, 55, true, 'From the pier.', 960)));
select t.bring(t.b(), 'did:plc:benaaaaaaaaaaaaaaaaaaaaa', jsonb_build_array(t.chat(56, 'Pier', t.secret('ben-anna-3'), t.fits('anna-ben-3', 'did:plc:annaaaaaaaaaaaaaaaaaaaaa'))), jsonb_build_array(t.line(551, 56, false, 'From the pier.', 960)));
select t.ok(t.open_chats(t.a()) = '[]' and t.open_chats(t.b()) = '[]' and not t.sees(t.b(), t.a()), 'nor does a pair from yet another app that fits');
select t.ok(jsonb_array_length(t.earlier(t.b())) = 3 and not t.old(t.b(), 56)::text ~* ('annabella|annaaa|' || t.hh(t.a())), 'which is only to be read');
delete from private.kept_messages where chat_key in (t.k(55), t.k(56));
delete from private.chat_halves where chat_key in (t.k(55), t.k(56));
select t.as_user(t.a());
set local role authenticated;
select public.unblock_household(t.hh(t.b()));
reset role;
select t.ok(t.open_chats(t.a()) -> 0 ->> 'id' = current_setting('t.cid') and t.open_chats(t.b()) -> 0 ->> 'id' = current_setting('t.cid') and t.earlier(t.b()) = '[]', 'unblocking here opens it again');
select t.ok(not exists (select 1 from private.chat_halves h where h.conversation_id = current_setting('t.cid') and (h.blocked or h.secret is null or h.peer is null)), 'with new secrets for every copy');
select t.ok((select count(distinct h.pair) = 2 and count(*) = 4 from private.chat_halves h where h.conversation_id = current_setting('t.cid')), 'each still with its own counterpart');
delete from private.chat_copies where household_id not in (select hh from t.before); -- the new secrets have been written into her account
select t.bring(t.a(), 'did:plc:annaaaaaaaaaaaaaaaaaaaaa', jsonb_build_array(t.chat(1, 'Harbor', null, t.fits('ben-anna', 'did:plc:benaaaaaaaaaaaaaaaaaaaaa'), '{"blocked": true}')));
select t.ok(t.open_chats(t.a()) -> 0 ->> 'id' = current_setting('t.cid') and not exists (select 1 from public.blocks where household_id not in (select hh from t.before)), 'a list that was read just before she unblocked him blocks nobody again');

-- Blocked in another app ----------------------------------------------------------------------------------------
-- Carl and Cleo blocked Dora there: their record says so and has no secret. In both orders.

create function t.pair_rec(n integer, blocked boolean) returns jsonb language sql stable as $$
  select case when blocked then t.chat(n, 'Harbor', null, t.fits('dora-couple', 'did:plc:doraaaaaaaaaaaaaaaaaaaaa'), '{"blocked": true, "ended": true}')
              else t.chat(n, 'Harbor', t.secret('couple-dora'), t.fits('dora-couple', 'did:plc:doraaaaaaaaaaaaaaaaaaaaa')) end
$$;
create function t.dora_rec(n integer) returns jsonb language sql stable as $$
  select t.chat(n, 'Harbor', t.secret('dora-couple'), t.fits('couple-dora', 'did:plc:coupleaaaaaaaaaaaaaaaaaa'))
$$;
create function t.nothing_of(answers text) returns boolean language sql stable as $$
  select not answers ~* ('carlton|cleopatra|coupleaaa|key-c|' || t.hh(t.c()) || '|' || t.person(t.c()) || '|' || t.person(t.c2()) || '|"(peer|secret|pair|blocked|ended|block_from|household_id|other|did|reason|picture|closed)"')
$$;
do $$
declare
  dora jsonb := jsonb_build_array(t.dora_rec(61));
  couple jsonb := jsonb_build_array(t.pair_rec(62, true));
  dora_lines jsonb := jsonb_build_array(t.line(601, 61, true, 'Are you two free?', 700), t.line(602, 61, false, 'We are not.', 699, '{"speaker": 1}'));
  couple_lines jsonb := jsonb_build_array(t.line(601, 62, false, 'Are you two free?', 700), t.line(602, 62, true, 'We are not.', 699, '{"person": "key-cleo"}'));
  alone jsonb;
  first text;
begin
  foreach first in array array['blocked', 'blocker'] loop
    delete from public.blocks where household_id not in (select hh from t.before);
    delete from private.chat_halves where household_id in (t.hh(t.c()), t.hh(t.d()));
    delete from private.chat_readings where household_id in (t.hh(t.c()), t.hh(t.d()));
    perform t.ok(t.sees(t.d(), t.c()) and t.sees(t.c(), t.d()), first || ' first: before, they see each other');
    if first = 'blocked' then
      perform t.bring(t.d(), 'did:plc:doraaaaaaaaaaaaaaaaaaaaa', dora, dora_lines);
      alone := t.earlier(t.d()) || t.old(t.d(), 61);
      perform t.ok(t.sees(t.d(), t.c()), 'one side alone keeps nobody apart');
      -- the block counts before the rest of the account was read
      perform t.bring(t.c(), 'did:plc:coupleaaaaaaaaaaaaaaaaaa', couple, '[]', false);
    else
      perform t.bring(t.c(), 'did:plc:coupleaaaaaaaaaaaaaaaaaa', couple, couple_lines);
      perform t.ok(t.sees(t.d(), t.c()), 'the one who blocked alone keeps nobody apart');
      perform t.bring(t.d(), 'did:plc:doraaaaaaaaaaaaaaaaaaaaa', dora, dora_lines);
    end if;
    perform t.ok(not t.sees(t.d(), t.c()) and not t.sees(t.c(), t.d()), first || ' first: then neither sees the other');
    perform t.ok(t.open_chats(t.d()) = '[]' and t.open_chats(t.c()) = '[]', first || ' first: no chat opens');
    perform t.ok(t.earlier(t.d()) || t.old(t.d(), 61) = alone, first || ' first: Dora''s answers are what they are when nobody is here');
    perform t.ok(t.nothing_of((t.earlier(t.d()) || t.old(t.d(), 61))::text), first || ' first: and name nobody');
    perform t.as_user(t.d());
    set local role authenticated;
    perform t.ok(public.my_blocks() = '[]' and not exists (select 1 from public.blocks where household_id not in (select hh from t.before)), 'Dora sees no block');
    perform t.refused($q$select public.send_like((select l.id from public.listings l where l.headline = 'The two of us 65'), 'Shall we meet in VRChat soon?')$q$, null, 'and can send no like');
    reset role;
    perform t.as_user(t.c());
    set local role authenticated;
    perform t.ok(public.my_blocks() = '[]' and not exists (select 1 from public.blocks where household_id not in (select hh from t.before)), 'the one who blocked is not told either that she is here');
    perform t.refused(format('select public.unblock_household(%L)', t.hh(t.d())), 'not_found', 'and can lift nothing here');
    reset role;
  end loop;
end $$;
select t.ok((select array_agg(m ->> 'mine') = array['false', 'true'] and array_agg(coalesce(m ->> 'person', '')) = array['', 'Cleopatra'] and array_agg(m ->> 'person_id') = array[null, t.person(t.c2())] from jsonb_array_elements(t.old(t.c(), 62) -> 'messages') m), 'the couple reads its own copy, and which of the two wrote');
select t.ok(not exists (select 1 from private.kept_messages where shared_at is not null and household_id in (t.hh(t.c()), t.hh(t.d()))), 'and no line was shared');

-- they made up in the other app: a new pair of secrets on both sides
create function t.new_pair(n integer) returns jsonb language sql stable as $$
  select case n when 62 then t.chat(62, 'Harbor', t.secret('couple-dora-2'), t.fits('dora-couple-2', 'did:plc:doraaaaaaaaaaaaaaaaaaaaa'))
                else t.chat(61, 'Harbor', t.secret('dora-couple-2'), t.fits('couple-dora-2', 'did:plc:coupleaaaaaaaaaaaaaaaaaa')) end
$$;
update private.chat_halves set secret_at = now() - interval '1 hour' where household_id not in (select hh from t.before);
select t.bring(t.c(), 'did:plc:coupleaaaaaaaaaaaaaaaaaa', jsonb_build_array(t.new_pair(62)));
select t.ok(t.open_chats(t.c()) = '[]' and t.open_chats(t.d()) = '[]' and t.sees(t.c(), t.d()), 'the block is gone when their own account no longer says so, but one side of the new pair opens nothing');
select t.bring(t.d(), 'did:plc:doraaaaaaaaaaaaaaaaaaaaa', jsonb_build_array(t.new_pair(61)));
select set_config('t.cid3', t.open_chats(t.d()) -> 0 ->> 'id', false);
select t.ok(jsonb_array_length(t.open_chats(t.c())) = 1 and t.sees(t.c(), t.d()) and not exists (select 1 from public.blocks where household_id not in (select hh from t.before)), 'both sides of it do');
select t.ok(t.words(t.read(t.d(), current_setting('t.cid3'))) = array['Are you two free?', 'We are not.'] and t.read(t.d(), current_setting('t.cid3')) -> 'messages' -> 1 ->> 'author' = 'Cleopatra', 'and the chat is there again');
delete from private.chat_copies where household_id not in (select hh from t.before);
select t.say(t.c2(), current_setting('t.cid3'), 'Now we are.');
select t.say(t.c(), current_setting('t.cid3'), 'Both of us.');
select t.ok((select array_agg(e.speaker order by e.body desc) = array[1, 2]::smallint[] from private.chat_copies e where e.household_id = t.hh(t.d()) and not e.mine), 'whoever was Person 1 there stays Person 1');

-- an open chat closes when the block of another app arrives, also a minute after it opened
delete from private.chat_copies where household_id not in (select hh from t.before);
select t.bring(t.c(), 'did:plc:coupleaaaaaaaaaaaaaaaaaa', jsonb_build_array(t.chat(62, 'Harbor', null, t.fits('dora-couple-2', 'did:plc:doraaaaaaaaaaaaaaaaaaaaa'), '{"blocked": true}')));
select t.ok(t.open_chats(t.c()) = '[]' and t.open_chats(t.d()) = '[]' and not t.sees(t.d(), t.c()), 'an open chat closes when such a block arrives');
select t.ok(t.words(t.old(t.d(), 61)) = array['Are you two free?', 'We are not.', 'Now we are.', 'Both of us.'] and t.nothing_of((t.earlier(t.d()) || t.old(t.d(), 61))::text)
        and (select array_agg(m ->> 'speaker') = array['1', '1', '2'] from jsonb_array_elements(t.old(t.d(), 61) -> 'messages') m where not (m ->> 'mine')::boolean), 'and is hers to read, with Person 1 and Person 2');
select t.ok(not exists (select 1 from private.chat_copies where household_id not in (select hh from t.before)), 'nothing is written into any account because of it');

-- a block from an account, and then one here
select t.as_user(t.c());
set local role authenticated;
select public.block_household(t.hh(t.d()));
select t.ok(jsonb_array_length(public.my_blocks()) = 1, 'a block made here is on the list as always');
reset role;
select t.ok(jsonb_array_length(t.earlier(t.d())) = 1, 'Dora notices nothing');

-- A chat that began here, and one from another app ----------------------------------------------------------------

select t.as_user(t.e());
set local role authenticated;
select set_config('t.like', public.send_like((select id from public.listings where headline = 'Dora65 in VR'), 'You sound like good company, shall we meet?') ->> 'id', false);
reset role;
select t.as_user(t.d());
set local role authenticated;
select public.answer_like(current_setting('t.like'), 'yes');
reset role;
select set_config('t.cid4', t.open_chats(t.e()) -> 0 ->> 'id', false);
select t.account(t.hh(t.e()), t.e(), 'did:plc:eveaaaaaaaaaaaaaaaaaaaaaa');
select t.ok((select count(*) = 2 and bool_and(h.peer = (select o.own from private.chat_halves o where o.pair = h.pair and o.household_id <> h.household_id)) from private.chat_halves h where h.conversation_id = current_setting('t.cid4')),
            'a chat that began here has two halves that fit');
select t.bring(t.d(), 'did:plc:doraaaaaaaaaaaaaaaaaaaaa', jsonb_build_array(t.chat(71, 'Meadow', t.secret('dora-eve'), t.fits('eve-dora', 'did:plc:eveaaaaaaaaaaaaaaaaaaaaaa'))),
  jsonb_build_array(t.line(701, 71, true, 'Is that you, Eve?', 2000)));
-- Eve's browser also finds the record Cherishly wrote into her account, and the message in it
select t.bring(t.e(), 'did:plc:eveaaaaaaaaaaaaaaaaaaaaaa', jsonb_build_array(t.chat(72, 'Meadow', t.secret('eve-dora'), t.fits('dora-eve', 'did:plc:doraaaaaaaaaaaaaaaaaaaaa'))) ||
    (select jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('key', h.chat_key, 'createdAt', private.iso(h.created_at), 'app', private.brand('Cherishly'), 'kind', h.kind, 'mine', h.secret, 'peer', h.peer)))
     from private.chat_halves h where h.household_id = t.hh(t.e()) and h.conversation_id = current_setting('t.cid4')),
  jsonb_build_array(t.line(701, 72, false, 'Is that you, Eve?', 2000)) ||
    (select jsonb_agg(jsonb_build_object('key', k.key, 'chat', h.chat_key, 'mine', m.household_id = h.household_id, 'text', m.body, 'createdAt', private.iso(m.created_at), 'via', 'person'))
     from public.messages m join private.message_keys k on k.message_id = m.id join private.chat_halves h on h.conversation_id = m.conversation_id and h.household_id = t.hh(t.e()) where m.conversation_id = current_setting('t.cid4')));
select t.ok(jsonb_array_length(t.open_chats(t.e())) = 1 and t.earlier(t.e()) = '[]', 'the older history joins the chat that is there');
select t.ok(t.words(t.read(t.e(), current_setting('t.cid4'))) = array['Is that you, Eve?', 'You sound like good company, shall we meet?'], 'once, and in order');
select t.ok(not (t.open_chats(t.e()) -> 0) ? 'joined_at', 'and as it was open already, nothing says it opened again');
select t.ok((select h.app is null and h.is_current from private.chat_halves h where h.household_id = t.hh(t.e()) and h.conversation_id = current_setting('t.cid4') and h.chat_key <> t.k(72)), 'the chat that began here stays the current one');

-- At most as many new lines a day as someone can send ---------------------------------------------------------------

do $$
begin
  for i in 0 .. 5 loop
    perform t.bring(t.d(), 'did:plc:doraaaaaaaaaaaaaaaaaaaaa', jsonb_build_array(t.chat(71, 'Meadow', t.secret('dora-eve'), t.fits('eve-dora', 'did:plc:eveaaaaaaaaaaaaaaaaaaaaaa'))),
      (select jsonb_agg(t.line(8000 + i * 100 + g, 71, true, 'Line ' || (i * 100 + g), 1900 - i * 100 - g)) from generate_series(1, 100) g));
  end loop;
end $$;
select t.ok((t.open_chats(t.e()) -> 0 ->> 'unread')::integer = 500, 'Eve gets 500 of Dora''s 600 lines today');
select t.ok((select jsonb_array_length(private.joined_lines(c, t.hh(t.e()), 2000)) from public.conversations c where c.id = current_setting('t.cid4')) = 502, 'and sees no line of the other hundred');
select t.as_user(t.d());
set local role authenticated;
select t.refused('select public.send_message(current_setting(''t.cid4''), ''One more?'')', 'daily_limit', 'which are Dora''s messages for the day');
reset role;
update private.kept_messages set shared_at = shared_at - interval '25 hours' where shared_at is not null and household_id not in (select hh from t.before);
select t.bring(t.d(), 'did:plc:doraaaaaaaaaaaaaaaaaaaaa', '[]');
select t.ok((select count(*) from jsonb_array_elements(t.read(t.e(), current_setting('t.cid4')) -> 'messages')) = 200
        and not exists (select 1 from private.kept_messages where chat_key = t.k(71) and shared_at is null), 'the rest the next day');

-- Bounds of an account
update private.chat_readings set messages = 200000 where household_id = t.hh(t.d());
select t.ok(t.bring(t.d(), 'did:plc:doraaaaaaaaaaaaaaaaaaaaa', '[]', jsonb_build_array(t.line(9001, 71, true, 'Too many.', 5))) -> 'lines' = '{"new": 0, "room": false}', 'an account that is full takes no more lines');
insert into private.chat_halves (household_id, chat_key, kind, created_at)
select t.hh(t.d()), t.k(20000 + g), 'date', now() from generate_series(1, 2000 - (select count(*)::integer from private.chat_halves where household_id = t.hh(t.d()))) g;
select t.ok(t.bring(t.d(), 'did:plc:doraaaaaaaaaaaaaaaaaaaaa', jsonb_build_array(t.chat(99, 'Harbor', null, null))) ->> 'skipped' = '1', 'nor more than 2,000 chats');
select set_config('t.dora_next_chat', jsonb_build_array(t.chat(99, 'Harbor', t.secret('dora-another'), null))::text, false);
select t.as_user(t.d());
set local role authenticated;
select t.ok(public.bring_chats('did:plc:doraaaaaaaaaaaaaaaaaaaaa', current_setting('t.dora_next_chat')::jsonb)
  = '{"skipped": 1, "safetyPending": true}',
  'an unreadable half that could match a block leaves the safety check pending');
reset role;
select t.ok((select chats_at is null from private.chat_readings where household_id = t.hh(t.d())), 'the previous completed check no longer counts');

-- Someone leaves (issue #333 builds on this) ------------------------------------------------------------------------

select set_config('t.ben_secret', (select h.secret from private.chat_halves h where h.household_id = t.hh(t.b()) and h.chat_key = t.k(11)), false);
select set_config('t.before', t.words(t.read(t.a(), current_setting('t.cid')))::text, false);
select private.leave_chats_behind(t.hh(t.b()));
select private.leave_chats_behind(t.hh(t.b()));
select t.as_user(t.b());
set local role authenticated;
select public.delete_my_account();
reset role;
select t.ok(t.open_chats(t.a()) = '[]' and jsonb_array_length(t.earlier(t.a())) = 3, 'the chats of someone who left are only to be read');
select t.ok((select array_agg(w) from (select unnest(t.words(t.old(t.a(), 51)) || t.words(t.old(t.a(), 1))) w) x)::text
            = replace(current_setting('t.before'), 'Ben, as he wrote it.', 'Ben, as Anna has it.'), 'with every word in Anna''s own copy');
select t.ok(not (t.earlier(t.a()) || t.old(t.a(), 1) || t.old(t.a(), 51))::text ~* ('benedict|benaaa|key-ben|' || current_setting('t.cid')), 'and without his name');
select t.ok(not exists (select 1 from private.chat_halves h where h.household_id <> all (select id from public.households)), 'nothing of him stays here');

-- and comes back, with the same account
delete from auth.users where id = t.b();
select t.user(t.b(), 'ben65@test.invalid', 'Benno', 35);
select t.single(t.b(), 'Ben65 is back');
select t.account(t.hh(t.b()), t.b(), 'did:plc:benaaaaaaaaaaaaaaaaaaaaa');
select t.checked();
update private.chat_halves set secret_at = now() - interval '1 hour' where household_id not in (select hh from t.before);
create temp table ben_again as select jsonb_build_array(jsonb_build_object('key', t.k(11), 'createdAt', t.ago(1000), 'app', 'Harbor', 'kind', 'date',
  'mine', current_setting('t.ben_secret'), 'peer', h.own)) as chats from private.chat_halves h where h.household_id = t.hh(t.a()) and h.chat_key = t.k(1);
grant select on ben_again to authenticated;
select t.bring(t.b(), 'did:plc:benaaaaaaaaaaaaaaaaaaaaa', a.chats, b.lines) from ben_again a, brought b where b.name = 'ben';
select t.ok(t.open_chats(t.a()) -> 0 -> 'other' ->> 'display_name' = 'Benno' and t.open_chats(t.a()) -> 0 ->> 'id' <> current_setting('t.cid'), 'when the same account comes back, its chat opens again');
select t.ok(t.words(t.read(t.a(), t.open_chats(t.a()) -> 0 ->> 'id')) @> array['Hello from Anna.', 'You are here!', 'I am.'], 'with all that was said before');
select t.ok(jsonb_array_length(t.earlier(t.a())) = 2, 'and the others stay as they are');

-- Kept apart for good (Open Dating Protocol, "Block" and "Ended") -----------------------------------------------------
-- Greta and Hugo wrote to each other in Harbor. Every case starts with nothing here, comes in both
-- orders of arrival, and asks the same: is there a chat, does either see the other, is anyone told.

create function t.g() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-000000006501'::uuid $$;
create function t.h() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-000000006502'::uuid $$;
create function t.i() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-000000006503'::uuid $$;
create function t.did(id uuid) returns text language sql immutable as $$
  select case id when t.g() then 'did:plc:gretaaaaaaaaaaaaaaaaaaaa' when t.h() then 'did:plc:hugoaaaaaaaaaaaaaaaaaaaaa' else 'did:plc:idaaaaaaaaaaaaaaaaaaaaaa' end
$$;
create function t.arrive(id uuid, name text) returns void language plpgsql as $$
begin
  perform t.user(id, lower(name) || '65@test.invalid', name, 33);
  perform t.single(id, name || '65 in VR');
  perform t.account(t.hh(id), id, t.did(id));
  perform t.checked();
end $$;
create function t.leave(id uuid) returns void language plpgsql as $$
begin
  perform private.leave_chats_behind(t.hh(id));
  perform t.as_user(id);
  set local role authenticated;
  perform public.delete_my_account();
  reset role;
  delete from auth.users u where u.id = leave.id;
end $$;
select t.arrive(t.g(), 'Greta'), t.arrive(t.h(), 'Hugo'), t.arrive(t.i(), 'Ida');
select t.ok(t.sees(t.g(), t.h()) and t.sees(t.h(), t.g()), 'Greta and Hugo see each other');

-- One side's record of the Harbor chat, plain or blocked (then `own` stands where the secret was).
create function t.side(id uuid, extra jsonb default '{}') returns jsonb language sql stable as $$
  select t.chat(case id when t.g() then 1001 else 1002 end, 'Harbor',
    case when extra ? 'blocked' then null else t.secret(case id when t.g() then 'greta' else 'hugo' end) end,
    case id when t.g() then t.fits('hugo', t.did(t.h())) else t.fits('greta', t.did(t.g())) end,
    jsonb_strip_nulls(case when extra ? 'blocked' then jsonb_build_object('ended', true, 'own', case id when t.g() then t.fits('greta', t.did(id)) else t.fits('hugo', t.did(id)) end) else '{}' end || extra))
$$;
create function t.side_lines(id uuid) returns jsonb language sql stable as $$
  select jsonb_build_array(t.line(10001, case id when t.g() then 1001 else 1002 end, id = t.g(), 'Are you there?', 500),
                           t.line(10002, case id when t.g() then 1001 else 1002 end, id = t.h(), 'Always.', 499))
$$;
create function t.nothing_here() returns void language sql as $$
  delete from public.blocks where household_id in (t.hh(t.g()), t.hh(t.h()), t.hh(t.i()));
  delete from public.conversations where household_a in (t.hh(t.g()), t.hh(t.h()), t.hh(t.i())) or household_b in (t.hh(t.g()), t.hh(t.h()), t.hh(t.i()));
  delete from public.likes where from_household_id in (t.hh(t.g()), t.hh(t.h()), t.hh(t.i())) or to_household_id in (t.hh(t.g()), t.hh(t.h()), t.hh(t.i()));
  delete from private.chat_halves where household_id in (t.hh(t.g()), t.hh(t.h()), t.hh(t.i()));
  delete from private.chat_readings where household_id in (t.hh(t.g()), t.hh(t.h()), t.hh(t.i()));
  delete from private.chat_copies where household_id in (t.hh(t.g()), t.hh(t.h()), t.hh(t.i()));
$$;
-- 'open', 'apart' or 'read' (a chat to read, and they see each other), and a failure when anyone is told.
create function t.how(what text) returns text language plpgsql as $$
declare
  g text := (t.earlier(t.g()) || case when t.earlier(t.g()) @? '$[*] ? (@.app == "Harbor")' then t.old(t.g(), 1001) else '[]' end)::text;
  h text := (t.earlier(t.h()) || case when t.earlier(t.h()) @? '$[*] ? (@.app == "Harbor")' then t.old(t.h(), 1002) else '[]' end)::text;
  id uuid;
begin
  if t.open_chats(t.g()) <> '[]' and t.open_chats(t.h()) <> '[]' and t.sees(t.g(), t.h()) then return 'open'; end if;
  perform t.ok(t.open_chats(t.g()) = '[]' and t.open_chats(t.h()) = '[]', what || ': no chat for either');
  perform t.ok(not g ~* ('hugo|' || t.hh(t.h()) || '|"(peer|own|mine_secret|secret|pair|blocked|ended|block_from|apart|household_id|other|did|reason|closed)"')
           and not h ~* ('greta|' || t.hh(t.g()) || '|"(peer|own|mine_secret|secret|pair|blocked|ended|block_from|apart|household_id|other|did|reason|closed)"'), what || ': the answers name nobody and no reason');
  foreach id in array array[t.g(), t.h()] loop
    perform t.as_user(id);
    set local role authenticated;
    perform t.ok(public.my_blocks() = '[]' and not exists (select 1 from public.blocks where household_id not in (select hh from t.before)), what || ': nobody is told of a block');
    reset role;
  end loop;
  perform t.ok(t.sees(t.g(), t.h()) = t.sees(t.h(), t.g()), what || ': both see the same of each other');
  if t.sees(t.g(), t.h()) then return 'read'; end if;
  perform t.as_user(t.h());
  set local role authenticated;
  perform t.refused($q$select public.send_like((select l.id from public.listings l where l.headline = 'Greta65 in VR'), 'Shall we meet in VRChat soon?')$q$, null, what || ': no like');
  reset role;
  return 'apart';
end $$;
-- Hugo likes Greta here, and she says yes.
create function t.chat_here() returns void language plpgsql as $$
declare
  k text;
begin
  perform t.as_user(t.h());
  set local role authenticated;
  k := public.send_like((select l.id from public.listings l where l.headline = 'Greta65 in VR'), 'I think we have met before, have we not?') ->> 'id';
  reset role;
  perform t.as_user(t.g());
  set local role authenticated;
  perform public.answer_like(k, 'yes');
  reset role;
end $$;
-- Both hand in what they have, one after the other, in both orders.
create function t.meet(what text, greta jsonb, hugo jsonb, expected text) returns void language plpgsql as $$
declare
  first uuid;
  seen text;
begin
  foreach first in array array[t.g(), t.h()] loop
    perform t.nothing_here();
    if first = t.g() then
      perform t.bring(t.g(), t.did(t.g()), jsonb_build_array(greta), t.side_lines(t.g()));
      perform t.bring(t.h(), t.did(t.h()), jsonb_build_array(hugo), t.side_lines(t.h()));
    else
      perform t.bring(t.h(), t.did(t.h()), jsonb_build_array(hugo), t.side_lines(t.h()));
      perform t.bring(t.g(), t.did(t.g()), jsonb_build_array(greta), t.side_lines(t.g()));
    end if;
    seen := t.how(what);
    perform t.ok(seen = expected, what || case when first = t.g() then ', Greta first: ' else ', Hugo first: ' end || seen);
    perform t.ok(not exists (select 1 from private.chat_matches(t.hh(t.g()))) and not exists (select 1 from private.chat_matches(t.hh(t.h()))), what || ': and then there is nothing left to do');
  end loop;
end $$;

select t.meet('nobody blocked', t.side(t.g()), t.side(t.h()), 'open');
select t.meet('one blocked', t.side(t.g(), '{"blocked": true}'), t.side(t.h()), 'apart');
select t.meet('one blocked in an app that wrote no commitment', t.side(t.g(), '{"blocked": true, "own": null}'), t.side(t.h()), 'apart');
select t.meet('both blocked', t.side(t.g(), '{"blocked": true}'), t.side(t.h(), '{"blocked": true}'), 'apart');
select t.ok((select count(*) = 2 from public.blocks b where b.via = 'account' and t.hh(t.g()) in (b.household_id, b.blocked_household_id)), 'each of them for themself');
select t.meet('both blocked, one left out their commitment', t.side(t.g(), '{"blocked": true}'), t.side(t.h(), '{"blocked": true, "own": null}'), 'apart');
select t.meet('both blocked, one changed it', t.side(t.g(), '{"blocked": true}'), t.side(t.h(), jsonb_build_object('blocked', true, 'own', t.secret('made up'))), 'apart');
select t.meet('both blocked, one changed the commitment to the other', t.side(t.g(), '{"blocked": true}'), t.side(t.h(), jsonb_build_object('blocked', true, 'peer', t.secret('made up'))), 'apart');
select t.meet('both blocked, one wrote no text a commitment can be', t.side(t.g(), '{"blocked": true}'), t.side(t.h(), '{"blocked": true, "own": "<b>no</b>"}'), 'apart');
-- only who changes both, or hands in nothing, is not recognised: nothing here says who they are
select t.meet('both blocked, one changed everything', t.side(t.g(), '{"blocked": true}'), t.side(t.h(), jsonb_build_object('blocked', true, 'own', t.secret('made up'), 'peer', t.secret('that too'))), 'read');
select t.meet('both blocked, and neither wrote a commitment', t.side(t.g(), '{"blocked": true, "own": null}'), t.side(t.h(), '{"blocked": true, "own": null}'), 'read');

-- `own` in a record that is not blocked says nothing: with it or without it, everything is the same
select t.meet('a commitment without a block', t.side(t.g(), jsonb_build_object('own', t.secret('made up'))), t.side(t.h()), 'open');
select t.meet('a commitment without a block or a secret', t.chat(1001, 'Harbor', null, null, jsonb_build_object('own', t.fits('greta', t.did(t.g())))), t.side(t.h()), 'read');
select t.ok((select h.own is null from private.chat_halves h where h.household_id = t.hh(t.g()) and h.chat_key = t.k(1001)), 'and it is not even kept');

-- Ida has a copy of what Greta's blocked record says of itself. It opens nothing, joins nothing and
-- shows nothing; she is kept from Hugo, who is the other side of it, and nobody else is
do $$
declare
  claim jsonb := t.chat(1003, 'Harbor', null, t.secret('no matter'), jsonb_build_object('blocked', true, 'own', t.fits('greta', t.did(t.g()))));
  first boolean;
begin
  foreach first in array array[true, false] loop
    perform t.nothing_here();
    if first then perform t.bring(t.i(), t.did(t.i()), jsonb_build_array(claim), jsonb_build_array(t.line(10003, 1003, true, 'Let me in.', 10))); end if;
    perform t.bring(t.g(), t.did(t.g()), jsonb_build_array(t.side(t.g())), t.side_lines(t.g()));
    perform t.bring(t.h(), t.did(t.h()), jsonb_build_array(t.side(t.h())), t.side_lines(t.h()));
    if not first then perform t.bring(t.i(), t.did(t.i()), jsonb_build_array(claim), jsonb_build_array(t.line(10003, 1003, true, 'Let me in.', 10))); end if;
    perform t.ok(t.how('a copied commitment') = 'open' and jsonb_array_length(t.open_chats(t.h())) = 1 and t.open_chats(t.i()) = '[]', 'a copied commitment opens nothing and takes no chat from those it belongs to');
    perform t.ok((select h.pair is null and h.conversation_id is null from private.chat_halves h where h.household_id = t.hh(t.i())), 'it belongs to no pair');
    perform t.ok(t.sees(t.g(), t.i()) and not t.sees(t.h(), t.i()) and (select count(*) = 1 from public.blocks b where t.hh(t.i()) in (b.household_id, b.blocked_household_id)), 'and keeps apart only its holder and the other side');
    perform t.ok(t.words(t.read(t.h(), t.open_chats(t.h()) -> 0 ->> 'id')) = array['Are you there?', 'Always.'] and not t.old(t.i(), 1003)::text ~* 'hugo|greta|always', 'no word of the chat reaches her, nor hers the chat');
  end loop;
end $$;

-- the same when she has a chat with Hugo here: it closes, but his half of the other chat stays free for Greta
select t.nothing_here();
insert into public.conversations (id, household_a, household_b, kind)
values ('cv_ida_hugo_65', least(t.hh(t.i()), t.hh(t.h())), greatest(t.hh(t.i()), t.hh(t.h())), 'date');
select t.bring(t.h(), t.did(t.h()), jsonb_build_array(t.side(t.h())), t.side_lines(t.h()));
select t.bring(t.i(), t.did(t.i()), jsonb_build_array(t.side(t.g(), '{"blocked": true}') || jsonb_build_object('key', t.k(1003))));
select t.ok(t.open_chats(t.i()) = '[]' and not t.sees(t.h(), t.i()), 'a whole blocked record of somebody else closes a chat of its holder');
select t.ok((select h.pair is null and h.conversation_id is null from private.chat_halves h where h.household_id = t.hh(t.h()) and h.chat_key = t.k(1002)), 'and takes nothing into it');
select t.bring(t.g(), t.did(t.g()), jsonb_build_array(t.side(t.g())), t.side_lines(t.g()));
select t.ok(t.how('after a copied commitment') = 'open', 'so the two it belongs to still find each other');

-- Once known, someone stays kept apart, whatever they hand in later; and a fitting pair of another
-- app does not help while a half of the one who blocked still says so
select t.nothing_here();
select t.bring(t.g(), t.did(t.g()), jsonb_build_array(t.side(t.g(), '{"blocked": true}')));
select t.bring(t.h(), t.did(t.h()), jsonb_build_array(t.side(t.h(), '{"blocked": true}')));
select t.bring(t.h(), t.did(t.h()), jsonb_build_array(t.side(t.h(), jsonb_build_object('blocked', true, 'own', t.secret('made up'), 'peer', t.secret('that too')))));
select t.bring(t.h(), t.did(t.h()), jsonb_build_array(t.chat(1012, 'Pier', t.secret('hugo-2'), t.fits('greta-2', t.did(t.g())))));
select t.bring(t.g(), t.did(t.g()), jsonb_build_array(t.chat(1011, 'Pier', t.secret('greta-2'), t.fits('hugo-2', t.did(t.h())))));
select t.ok(t.how('changed afterwards') = 'apart', 'who changes their record afterwards stays kept apart');
-- a list from before the block has the secret that was removed: that is no taking back
select t.bring(t.g(), t.did(t.g()), jsonb_build_array(t.side(t.g())));
select t.ok(t.how('an old list') = 'apart' and (select h.blocked and h.secret is null from private.chat_halves h where h.household_id = t.hh(t.g()) and h.chat_key = t.k(1001)), 'the secret that was removed does not come back');
-- both make up in Harbor: one alone is not enough, both are
update private.chat_halves set secret_at = now() - interval '1 hour' where household_id not in (select hh from t.before);
select t.bring(t.h(), t.did(t.h()), jsonb_build_array(t.chat(1002, 'Harbor', t.secret('hugo-3'), t.fits('greta-3', t.did(t.g())))));
select t.ok(t.how('one made up') = 'apart', 'when both blocked, one of them taking it back opens nothing');
select t.bring(t.g(), t.did(t.g()), jsonb_build_array(t.chat(1001, 'Harbor', t.secret('greta-3'), t.fits('hugo-3', t.did(t.h())))));
select t.ok(t.how('both made up') = 'open' and not exists (select 1 from public.blocks b where t.hh(t.g()) in (b.household_id, b.blocked_household_id)), 'when both do, they have their chat again');
select t.ok((select bool_and(h.own = private.half_commitment(h) and h.block_from is null) from private.chat_halves h where h.household_id in (t.hh(t.g()), t.hh(t.h()))), 'and each half commits to its new secret');

-- she takes it back there and blocks him once more, all before he has been here again: she is kept from him at once
select t.meet('one blocked, and then again', t.side(t.g(), '{"blocked": true}'), t.side(t.h()), 'apart');
select t.bring(t.g(), t.did(t.g()), jsonb_build_array(t.chat(1001, 'Harbor', t.secret('greta-3'), t.fits('hugo-3', t.did(t.h())))));
select t.ok(t.how('taken back there') = 'read', 'what she takes back in her own account is gone, and the chat waits for his side');
select t.bring(t.g(), t.did(t.g()), jsonb_build_array(t.chat(1001, 'Harbor', null, t.fits('hugo-3', t.did(t.h())), jsonb_build_object('blocked', true, 'own', t.fits('greta-3', t.did(t.g()))))));
select t.ok(t.how('and blocked again') = 'apart', 'the next block finds him without waiting for his new record');

-- Ended: to read, until the two begin a chat here -----------------------------------------------------------------------

select t.meet('one ended it', t.side(t.g(), '{"ended": true}'), t.side(t.h()), 'read');
select t.meet('both ended it', t.side(t.g(), '{"ended": true}'), t.side(t.h(), '{"ended": true}'), 'read');
select t.meet('one ended it, one blocked', t.side(t.g(), '{"ended": true}'), t.side(t.h(), '{"blocked": true}'), 'apart');
select t.nothing_here();
select t.bring(t.g(), t.did(t.g()), jsonb_build_array(t.side(t.g(), '{"ended": true}')), t.side_lines(t.g()));
select set_config('t.ended', (t.earlier(t.g()) || t.old(t.g(), 1001))::text, false);
select t.bring(t.h(), t.did(t.h()), jsonb_build_array(t.side(t.h())), t.side_lines(t.h()));
select t.ok((t.earlier(t.g()) || t.old(t.g(), 1001))::text = current_setting('t.ended'), 'an ended chat reads the same whether the other side is here or not');
-- it is no longer ended there
select t.bring(t.g(), t.did(t.g()), jsonb_build_array(t.side(t.g())));
select t.ok(t.how('taken back') = 'open', 'when that is taken back it opens');
select t.bring(t.g(), t.did(t.g()), jsonb_build_array(t.side(t.g(), '{"ended": true}')));
select t.ok(t.how('ended later') = 'open' and (select h.ended from private.chat_halves h where h.household_id = t.hh(t.g()) and h.chat_key = t.k(1001)), 'and a chat that is open here is not closed by it');
-- ended, and then they find each other here
select t.meet('ended, before they meet here', t.side(t.g(), '{"ended": true}'), t.side(t.h()), 'read');
select t.chat_here();
select t.bring(t.h(), t.did(t.h()), jsonb_build_array(t.side(t.h())));
select t.ok(jsonb_array_length(t.open_chats(t.g())) = 1 and t.earlier(t.g()) = '[]' and t.earlier(t.h()) = '[]', 'a new chat here takes the ended one in');
select t.ok(t.words(t.read(t.g(), t.open_chats(t.g()) -> 0 ->> 'id')) = array['Are you there?', 'Always.', 'I think we have met before, have we not?'], 'as its history');
select t.ok((select bool_and(h.app is null and not h.ended) and count(*) = 2 from private.chat_halves h where h.is_current and h.household_id in (t.hh(t.g()), t.hh(t.h()))), 'and goes on under its own records');

-- Blocked here, left, and back with the same account ----------------------------------------------------------------------

-- A block made here goes with the profile of who was blocked, and so does its place on the list of who
-- blocked. The half of the chat stays, and says enough when the same account comes back.

-- The records of someone's account as they are once everything that waits has been written.
create function t.written(id uuid) returns jsonb language sql stable as $$
  select jsonb_agg((private.chat_copy_json(jsonb_populate_record(null::private.chat_copies, jsonb_build_object('household_id', h.household_id, 'chat_key', h.chat_key,
      'noted', false, 'whole', true))) -> 'record') || jsonb_build_object('key', h.chat_key)) from private.chat_halves h where h.household_id = t.hh(id)
$$;
create function t.block(id uuid, other uuid, back boolean default false) returns void language plpgsql as $$
declare
  o text := t.hh(other);
begin
  perform t.as_user(id);
  set local role authenticated;
  if back then perform public.unblock_household(o); else perform public.block_household(o); end if;
  reset role;
end $$;
create temp table left_with (who text primary key, chats jsonb);
grant select on left_with to authenticated;
-- A chat begins here, then what `steps` says; then Hugo leaves and comes back with his account.
create function t.leave_and_return(steps text[]) returns void language plpgsql as $$
declare
  s text;
begin
  perform t.nothing_here();
  perform t.chat_here();
  foreach s in array steps loop
    perform t.block(case when s like 'Greta%' then t.g() else t.h() end, case when s like 'Greta%' then t.h() else t.g() end, s like '%takes it back');
  end loop;
  delete from left_with;
  insert into left_with values ('greta', t.written(t.g())), ('hugo', t.written(t.h()));
  perform t.leave(t.h());
  perform t.arrive(t.h(), 'Hugo');
end $$;
create function t.hugo_brings() returns void language sql as $$
  select t.bring(t.h(), t.did(t.h()), l.chats) from left_with l where l.who = 'hugo'
$$;

select t.leave_and_return(array['Greta blocks']);
select t.ok(t.earlier(t.g()) = '[]', 'the chat is gone for the one who blocked, also when the other has left');
select t.ok((select h.blocked and h.apart = '{}' and h.own is not null and h.peer is not null from private.chat_halves h where h.household_id = t.hh(t.g())), 'her half keeps the two commitments and nothing else of him');
select t.hugo_brings();
select t.ok(t.how('blocked here, and back') = 'apart', 'who was blocked here and comes back is kept apart again');
select t.ok(t.earlier(t.g()) = '[]' and (select b.via = 'account' from public.blocks b where b.household_id = t.hh(t.g())), 'and Greta sees neither the chat nor that he is back');
select t.as_user(t.g());
set local role authenticated;
select t.refused(format('select public.unblock_household(%L)', t.hh(t.h())), 'not_found', 'for her list there is nothing to take back');
reset role;
select t.meet('blocked here, and both left', g.chats -> 0, h.chats -> 0, 'apart') from left_with g, left_with h where g.who = 'greta' and h.who = 'hugo';

-- he comes back, they meet anew, and only then are his chats read
select t.leave_and_return(array['Greta blocks']);
select t.chat_here();
select t.ok(jsonb_array_length(t.open_chats(t.g())) = 1, 'before his chats are read nobody knows him');
select t.hugo_brings();
select t.ok(t.how('found out later') = 'apart', 'a chat that opened before that is closed by it');

select t.leave_and_return(array['Greta blocks', 'Hugo blocks']);
select t.hugo_brings();
select t.ok(t.how('both blocked here, and back') = 'apart' and (select count(*) = 2 from public.blocks b where t.hh(t.g()) in (b.household_id, b.blocked_household_id)), 'the same when both blocked');
select t.meet('both blocked here, and both left', g.chats -> 0, h.chats -> 0, 'apart') from left_with g, left_with h where g.who = 'greta' and h.who = 'hugo';

-- What one of them does in another app with a chat that began here. Another app can only make a new
-- secret for the one who is there, so here the two get a new pair.
create function t.elsewhere(id uuid, blocks boolean, word text default 'new') returns void language sql as $$
  delete from private.chat_copies where household_id = t.hh(elsewhere.id); -- everything that waited is written
  select t.bring(id, t.did(id), jsonb_build_array(case when blocks
      then ((t.written(id) -> 0) - 'mine') || jsonb_build_object('blocked', true, 'ended', true, 'own', (select h.own from private.chat_halves h where h.household_id = t.hh(id)))
      else ((t.written(id) -> 0) - 'blocked' - 'ended' - 'own') || jsonb_build_object('mine', t.secret(word)) end))
$$;
create function t.fitting() returns boolean language sql stable as $$
  select count(*) = 2 and bool_and(not h.blocked and h.secret is not null and h.peer = (select private.half_commitment(o) from private.chat_halves o where o.pair = h.pair and o.household_id <> h.household_id))
  from private.chat_halves h where h.household_id in (t.hh(t.g()), t.hh(t.h()))
$$;
select t.nothing_here();
select t.chat_here();
select t.elsewhere(t.h(), true);
select t.ok(t.how('blocked in another app') = 'apart', 'a chat that began here closes when he blocks her in another app');
select t.elsewhere(t.h(), false);
select t.ok(t.how('and taken back there') = 'open' and t.fitting(), 'and goes on when he takes that back, with a new pair of secrets');
select t.ok((select count(*) = 2 and bool_and(e.renewed) from private.chat_copies e where e.message_key is null and e.household_id in (t.hh(t.g()), t.hh(t.h()))), 'which is written into both accounts');
select t.elsewhere(t.h(), true);
select t.block(t.g(), t.h()); -- she blocks him here as well
select t.elsewhere(t.h(), false, 'newer');
select t.ok(t.open_chats(t.h()) = '[]' and not t.sees(t.h(), t.g()), 'his taking it back does not lift hers');
select t.elsewhere(t.h(), true);
select t.block(t.g(), t.h(), true);
select t.ok(t.how('hers is gone, his is not') = 'apart', 'nor hers his');
select t.elsewhere(t.h(), false, 'newest');
select t.ok(t.how('both are gone') = 'open' and t.fitting(), 'when both are gone the chat goes on, whichever was where');

-- blocked here and in Harbor: taking it back here takes back both
select t.nothing_here();
select t.chat_here();
select t.block(t.g(), t.h());
select t.bring(t.g(), t.did(t.g()), jsonb_build_array(t.side(t.g(), '{"blocked": true}')), t.side_lines(t.g()));
select t.bring(t.h(), t.did(t.h()), jsonb_build_array(t.side(t.h())), t.side_lines(t.h()));
select t.ok(t.open_chats(t.g()) = '[]' and not t.sees(t.g(), t.h()), 'blocked here and there');
select t.block(t.g(), t.h(), true);
select t.bring(t.g(), t.did(t.g()), jsonb_build_array(t.side(t.g(), '{"blocked": true}')), t.side_lines(t.g()));
select t.bring(t.h(), t.did(t.h()), jsonb_build_array(t.side(t.h())), t.side_lines(t.h()));
select t.ok(t.how('taken back here') = 'open' and t.earlier(t.g()) -> 0 ->> 'app' = 'Harbor' and jsonb_array_length(t.earlier(t.g())) = 1, 'when she unblocks him here the block from there does not return; that older chat stays to read');

-- a block that was taken back does not come back
select t.leave_and_return(array['Greta blocks', 'Greta takes it back']);
select t.hugo_brings();
select t.ok(t.how('taken back, and back') = 'open', 'a block that was taken back does not return with him');
-- also when he blocked too, so that no new secrets could be made: then only his own block counts
select t.nothing_here();
select t.chat_here();
select t.block(t.g(), t.h()), t.block(t.h(), t.g());
select t.ok(t.earlier(t.g()) = '[]', 'while she blocks him the chat is gone for her');
select t.block(t.g(), t.h(), true);
select t.ok(t.open_chats(t.g()) = '[]' and t.earlier(t.g()) -> 0 ->> 'app' = private.brand('Cherishly') and not (t.earlier(t.g()))::text ~* ('hugo|' || t.hh(t.h()) || '|block')
        and not t.sees(t.g(), t.h()), 'after she took it back she has her copy to read, as anyone who is blocked');
select t.leave_and_return(array['Greta blocks', 'Hugo blocks', 'Greta takes it back']);
select t.hugo_brings();
select t.ok(not t.sees(t.g(), t.h()) and (select count(*) = 1 and bool_and(b.household_id = t.hh(t.h())) from public.blocks b where t.hh(t.g()) in (b.household_id, b.blocked_household_id)), 'his block returns with him, hers does not');
select t.bring(t.g(), t.did(t.g()), l.chats) from left_with l where l.who = 'greta';
select t.ok((select count(*) = 1 from public.blocks b where t.hh(t.g()) in (b.household_id, b.blocked_household_id)), 'not even when her account still says blocked, because no new secrets could be made');

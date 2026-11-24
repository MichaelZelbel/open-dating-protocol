-- A like carries a first message. When the other side likes back, that message opens their chat,
-- from the one who sent it, dated at the like: a real message, never unread, no email of its own,
-- at most once per like however often the pair meets again.

-- every chat that is open already starts with the message its like carried (the backfill)
select t.ok(not exists (
  select 1 from public.conversations c join public.knocks k on k.id = c.knock_id
  where k.status = 'door_open'
    and (k.sent_by is null or exists (select 1 from public.people p where p.id = k.sent_by))
    and coalesce((select m.knock_id from public.messages m where m.conversation_id = c.id
                  order by m.seq limit 1), '') <> k.id),
  'every open chat starts with the message its like carried');
select t.ok(not exists (
  select 1 from public.messages m join public.knocks k on k.id = m.knock_id
  where m.created_at <> k.created_at or m.body <> k.reason or m.household_id <> k.from_household_id),
  'dated at the like, in the words of the like, from the side that liked');

select t.user('00000000-0000-4000-8000-0000000000a1', 'ana@test.invalid', 'Ana', 29);
select t.user('00000000-0000-4000-8000-0000000000d1', 'dan@test.invalid', 'Dan', 31);

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.light(array['Man'], array['dating'], array['vrchat'], 'Ana in VR'));
select set_config('t.ahh', public.my_account() ->> 'household_id', false);
select set_config('t.al', (select id from public.lights where household_id = current_setting('t.ahh')), false);
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.light(array['Woman'], array['dating'], array['vrchat'], 'Dan in VR'));
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction
set local role authenticated;
select set_config('t.dhh', public.my_account() ->> 'household_id', false);
select set_config('t.dl', (select id from public.lights where household_id = current_setting('t.dhh')), false);
select set_config('t.k1', public.send_knock(current_setting('t.al'), 'Your VR evenings sound like mine. Coffee in a quiet world?') ->> 'id', false);
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.answer_knock(current_setting('t.k1'), 'yes');
select set_config('t.c', public.list_conversations() -> 0 ->> 'id', false);
select t.ok((public.read_messages(current_setting('t.c')) -> 'messages' -> 0 ->> 'text')
            = 'Your VR evenings sound like mine. Coffee in a quiet world?', 'Ana reads Dan''s message first');
select t.ok((public.read_messages(current_setting('t.c')) -> 'messages' -> 0 ->> 'author') = 'Dan'
            and not (public.read_messages(current_setting('t.c')) -> 'messages' -> 0 ->> 'mine')::boolean,
            'from Dan');
select t.ok((public.my_account() ->> 'unread')::integer = 0, 'it is not unread: she read it to say yes');
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select t.ok((public.read_messages(current_setting('t.c')) -> 'messages' -> 0 ->> 'mine')::boolean,
            'Dan sees it as his own');
select t.ok((public.my_account() ->> 'unread')::integer = 0, 'and nothing unread');
reset role;
select t.ok(not exists (select 1 from private.email_log where kind = 'message' and ref = current_setting('t.c')),
            'no "new message" email for it: the like and the match emails cover it');

-- the same like opens the door once more (a repeated trigger): still one message for it
update public.knocks set status = 'waiting' where id = current_setting('t.k1');
update public.knocks set status = 'door_open' where id = current_setting('t.k1');
select t.ok((select count(*) from public.messages where knock_id = current_setting('t.k1')) = 1,
            'never twice for one like');

-- they meet again the other way round: Ana's like brings her message into the same chat
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select set_config('t.k2', public.send_knock(current_setting('t.dl'), 'And now from me: I would love that coffee, Dan.') ->> 'id', false);
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select public.answer_knock(current_setting('t.k2'), 'yes');
select t.ok(jsonb_array_length(public.list_conversations()) = 1, 'one chat per pair');
select t.ok((select count(*) from public.messages where conversation_id = current_setting('t.c')) = 2
            and (select knock_id from public.messages where conversation_id = current_setting('t.c')
                 order by seq desc limit 1) = current_setting('t.k2'),
            'with each like''s message once, in order');
reset role;

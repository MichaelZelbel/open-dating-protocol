-- A like carries a first message, and when the other side likes back, that message is the first
-- message in their chat, from the one who sent it, dated at the like (Michael, 2026-11-16: the chat
-- opened without his message, so the reply made no sense). It is a real message row, so an
-- assistant reading the chat over MCP sees it too. An example profile's scripted hello comes after.
--
-- messages.knock_id marks the message a like carried, at most one per like, so a pair that meets
-- again never gets it twice. It brings no "new message" email: the like already did. Chats that
-- are open already get theirs now, numbered again in time order so it comes first. A like whose
-- sender has left Cherishly brings none (what they wrote went with them).
--
-- The like and match emails say so too. The site that is live until the new build is published
-- shows the new message like any other.

alter table public.messages add column knock_id text references public.knocks (id) on delete set null;
create unique index messages_one_per_like on public.messages (knock_id) where knock_id is not null;

create or replace function private.message_json(m public.messages, hh text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', m.id, 'seq', m.seq, 'conversation_id', m.conversation_id,
    'household_id', m.household_id, 'mine', m.household_id = hh,
    'author', coalesce((select p.name from public.people p where p.id = m.person_id),
                       (select h.display_name from public.households h where h.id = m.household_id)),
    'person_id', m.person_id, 'via', m.via, 'text', m.body, 'at', private.iso(m.created_at),
    'knock_id', m.knock_id))
$$;

-- The message a like carried is never unread: the side that was liked read it before saying yes,
-- and the other side wrote it.
create or replace function private.unread_in(c public.conversations, hh text) returns integer
language sql stable security definer set search_path = '' as $$
  select count(*)::integer from public.messages m
  where m.conversation_id = c.id and m.household_id <> hh and m.knock_id is null
    and m.created_at > coalesce((select cm.last_read_at from public.conversation_members cm
                                 where cm.conversation_id = c.id and cm.household_id = hh),
                                '-infinity'::timestamptz)
$$;

-- Unchanged but for the limits, which count only what was written in the chat.
create or replace function public.send_message(p_conversation_id text, p_text text, p_key text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
  c public.conversations;
  body text;
  m public.messages;
begin
  a := private.actor(p_key);
  perform private.require_may(a, 'chat', 'read and write messages');
  me := private.mine(a.person_id);
  c := private.my_conversation(me.household_id, p_conversation_id);
  -- the conversation row stays locked until this message is in, so a block (which closes the
  -- conversation in the same row) waits for it, or this waits for the block and sees it
  perform 1 from public.conversations x where x.id = c.id for update;
  c := private.my_conversation(me.household_id, p_conversation_id);
  if c.closed_at is not null then
    perform private.fail('closed', 'This conversation is closed.');
  end if;
  -- text only: control characters other than line breaks and tabs are dropped
  body := private.trim(regexp_replace(coalesce(p_text, ''), '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g'));
  if body = '' then perform private.fail('empty', 'Write something first.'); end if;
  if char_length(body) > 2000 then
    perform private.fail('too_long', 'Keep a message under 2000 characters (it has ' || char_length(body) || ').');
  end if;
  perform pg_advisory_xact_lock(hashtext('cherishly:message:' || me.household_id));
  if (select count(*) from public.messages x where x.household_id = me.household_id
      and x.knock_id is null and x.created_at > now() - interval '1 minute') >= 20 then
    perform private.fail('slow_down', 'That is a lot of messages in a minute. Wait a moment, then send again.');
  end if;
  if (select count(*) from public.messages x where x.household_id = me.household_id
      and x.knock_id is null and x.created_at > now() - interval '1 day') >= 500 then
    perform private.fail('daily_limit', 'Your porch has sent 500 messages today, the most for one day. Try again tomorrow.');
  end if;
  insert into public.messages (id, conversation_id, household_id, person_id, via, body)
  values (private.uid('msg'), c.id, me.household_id, me.id, a.door, body)
  returning * into m;
  -- writing in the app means the person has the chat open: read up to here (an assistant's
  -- message does not, the person may not have seen the chat yet)
  if a.door = 'person' then
    insert into public.conversation_members (conversation_id, household_id, last_read_at)
    values (c.id, me.household_id, now())
    on conflict (conversation_id, household_id) do update set last_read_at = now();
  end if;
  update public.households set last_active = now() where id = me.household_id;
  return private.message_json(m, me.household_id);
end
$$;

-- A new message: one email to the other household, at most once an hour per conversation, and
-- not while it has the conversation open. The message a like carried sends none.
create or replace function private.on_message_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  c public.conversations;
  other text;
  cm public.conversation_members;
  src text := (select h.display_name from public.households h where h.id = new.household_id);
begin
  if new.knock_id is not null then return null; end if;
  select * into c from public.conversations where id = new.conversation_id;
  other := private.other_side(c, new.household_id);
  insert into public.conversation_members (conversation_id, household_id)
  values (c.id, other) on conflict (conversation_id, household_id) do nothing;
  select * into cm from public.conversation_members
  where conversation_id = c.id and household_id = other for update;
  if cm.last_emailed_at > now() - interval '1 hour' then return null; end if;
  if cm.last_read_at > now() - interval '2 minutes' then return null; end if;
  update public.conversation_members set last_emailed_at = now()
  where conversation_id = c.id and household_id = other;
  perform private.notify_household(other, 'message', c.id,
    'New message from ' || src,
    src || ' wrote to you',
    'You have a new message from ' || src || ' on Cherishly. Open it to read and answer.',
    'Read it', '/chats/' || c.id);
  return null;
end
$$;

-- The message a like carried, as the first message of its chat; nothing when it is there already
-- or its sender has left.
create or replace function private.add_like_message(k public.knocks, cid text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if k.sent_by is not null and not exists (select 1 from public.people p where p.id = k.sent_by) then
    return;
  end if;
  insert into public.messages (id, conversation_id, household_id, person_id, via, body, created_at, knock_id)
  values (private.uid('msg'), cid, k.from_household_id, k.sent_by, k.sent_via, k.reason, k.created_at, k.id)
  on conflict (knock_id) where knock_id is not null do nothing;
end
$$;

-- A like is answered with yes: both households get one conversation (the same one when they
-- already have one), which starts with the message the like carried, and the household that liked
-- gets an email. An example household then says hello and that it is fictional, so a tester is
-- not left waiting for an answer that never comes.
create or replace function private.on_knock_opened() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  ha text := least(new.from_household_id, new.to_household_id);
  hb text := greatest(new.from_household_id, new.to_household_id);
  c public.conversations;
  dst public.households;
begin
  select * into c from public.conversations where household_a = ha and household_b = hb;
  if not found then
    insert into public.conversations (id, household_a, household_b, knock_id)
    values (private.uid('cv'), ha, hb, new.id)
    returning * into c;
  elsif c.closed_at is not null then
    update public.conversations set closed_at = null where id = c.id returning * into c;
  end if;
  -- the email about the match also covers the first message
  insert into public.conversation_members (conversation_id, household_id, last_emailed_at)
  values (c.id, new.from_household_id, now())
  on conflict (conversation_id, household_id) do update set last_emailed_at = now();
  insert into public.conversation_members (conversation_id, household_id, last_read_at)
  values (c.id, new.to_household_id, now())
  on conflict (conversation_id, household_id) do nothing;
  perform private.add_like_message(new, c.id);
  select * into dst from public.households where id = new.to_household_id;
  if dst.example then
    insert into public.messages (id, conversation_id, household_id, person_id, via, body)
    values (private.uid('msg'), c.id, dst.id, null, 'person',
      'Hello from ' || dst.display_name || '! We are one of Cherishly''s example profiles, made up so Browse is never empty, so nobody will write back here. When a real profile says yes to you, you talk with them right here, just like this.');
  end if;
  perform private.notify_household(new.from_household_id, 'door_open', new.id,
    dst.display_name || ' liked you back',
    'It is a match',
    dst.display_name || ' liked you back. Your message is the first one in your chat, and you can write to each other on Cherishly now.',
    'Open the chat', '/chats/' || c.id);
  return null;
end
$$;

-- A like with its message: the email says who, never what they wrote.
create or replace function private.on_knock_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  src text := (select h.display_name from public.households h where h.id = new.from_household_id);
begin
  perform private.notify_household(new.to_household_id, 'knock', new.id,
    src || ' liked your profile',
    'A like with a message',
    src || ' liked your profile and wrote you a message. Open Cherishly to read it. If you like them back, it is the first message in your chat.',
    'Read the message', '/likes');
  return null;
end
$$;

-- Chats that are open already get the message their like carried, dated at the like. They are
-- numbered again in time order, so it comes first and the scripted hello after it.
do $$
declare
  k public.knocks;
  c public.conversations;
  m record;
  touched text[] := '{}';
begin
  for k in select * from public.knocks x
           where x.status = 'door_open'
             and not exists (select 1 from public.messages y where y.knock_id = x.id)
           order by x.created_at loop
    select * into c from public.conversations
    where household_a = least(k.from_household_id, k.to_household_id)
      and household_b = greatest(k.from_household_id, k.to_household_id);
    continue when not found;
    perform private.add_like_message(k, c.id);
    if exists (select 1 from public.messages y where y.knock_id = k.id) then
      touched := touched || c.id;
    end if;
  end loop;
  for m in select x.id from public.messages x
           where x.conversation_id = any (touched)
           order by x.conversation_id, x.created_at, x.seq loop
    update public.messages set seq = nextval(pg_get_serial_sequence('public.messages', 'seq'))
    where id = m.id;
  end loop;
end
$$;

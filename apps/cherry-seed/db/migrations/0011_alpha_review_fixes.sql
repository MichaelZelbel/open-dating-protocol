-- Fixes from the independent review of the alpha (Codex, 2026-11-13).
--
-- 1. send_message: a block that closes the chat between the "is it open" check and the insert
--    could let one more message (and its email) through. The conversation row is now locked
--    before the check, and block_household updates that same row, so the two wait for each other.
-- 2. read_messages after a cursor returned the NEWEST page, so a hidden tab that missed more than
--    one page skipped the messages in between. After a cursor it now returns the oldest first.
-- 3. report_household: parallel reports could each pass the daily limit of ten. Reports of one
--    household now queue on an advisory lock.
-- 4. Storage: a household could upload any number of files into its folder. It may now write
--    exactly one, <household id>/picture.webp. When this ran the bucket held no files at all
--    (checked: only a local test picture had ever been uploaded, and it was deleted), so no file
--    with another name is left that its household could no longer remove.

create or replace function public.read_messages(
  p_conversation_id text, p_before text default null, p_after text default null,
  p_limit integer default 50, p_key text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
  c public.conversations;
  lim integer := greatest(1, least(coalesce(p_limit, 50), 200));
  before_seq bigint;
  after_seq bigint;
begin
  a := private.actor(p_key);
  perform private.require_may(a, 'chat', 'read and write messages');
  me := private.mine(a.person_id);
  c := private.my_conversation(me.household_id, p_conversation_id);
  if p_before is not null then
    select m.seq into before_seq from public.messages m where m.id = p_before and m.conversation_id = c.id;
  end if;
  if p_after is not null then
    select m.seq into after_seq from public.messages m where m.id = p_after and m.conversation_id = c.id;
  end if;
  return jsonb_build_object(
    'conversation', private.conversation_json(c, me.household_id),
    'messages', coalesce((
      select jsonb_agg(private.message_json(x, me.household_id) order by x.seq)
      from (select * from public.messages m
            where m.conversation_id = c.id
              and (before_seq is null or m.seq < before_seq)
              and (after_seq is null or m.seq > after_seq)
            -- after a cursor (polling): the oldest ones after it, so nothing is skipped when
            -- many arrive at once; otherwise the newest ones (or the newest before a cursor)
            order by case when after_seq is not null then m.seq end asc,
                     m.seq desc
            limit lim) x), '[]'));
end
$$;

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
      and x.created_at > now() - interval '1 minute') >= 20 then
    perform private.fail('slow_down', 'That is a lot of messages in a minute. Wait a moment, then send again.');
  end if;
  if (select count(*) from public.messages x where x.household_id = me.household_id
      and x.created_at > now() - interval '1 day') >= 500 then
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

create or replace function public.report_household(
  p_household_id text, p_reason text, p_conversation_id text default null, p_block boolean default false
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  mine_h public.households;
  them public.households;
  reason text := private.trim(p_reason);
  cid text;
  rid text := private.uid('rp');
  req bigint;
  body text;
begin
  select * into mine_h from public.households where id = me.household_id;
  select * into them from public.households where id = p_household_id;
  if not found or not private.knows_household(me.household_id, p_household_id) then
    perform private.fail('not_found', 'There is no such household.');
  end if;
  if reason = '' then perform private.fail('bad_input', 'Say in a few words what happened.'); end if;
  if char_length(reason) > 1000 then perform private.fail('bad_input', 'Keep the report under 1000 characters.'); end if;
  -- one report of a household at a time, so parallel calls cannot pass the daily limit
  perform pg_advisory_xact_lock(hashtext('cherishly:report:' || me.household_id));
  if (select count(*) from public.reports r where r.household_id = me.household_id
      and r.created_at > now() - interval '1 day') >= 10 then
    perform private.fail('daily_limit', 'You sent 10 reports today. Write to support@cherishly.love if there is more.');
  end if;
  if p_conversation_id is not null then
    select c.id into cid from public.conversations c
    where c.id = p_conversation_id and me.household_id in (c.household_a, c.household_b);
  end if;
  insert into public.reports (id, household_id, reported_by, reported_household_id, reported_name, conversation_id, reason)
  values (rid, me.household_id, me.id, them.id, them.display_name, cid, reason);
  body := 'Report ' || rid || E'\n'
    || 'From: ' || mine_h.display_name || ' (household ' || mine_h.id || ', person ' || me.id || ')' || E'\n'
    || 'About: ' || them.display_name || ' (household ' || them.id || ')' || E'\n'
    || 'Conversation: ' || coalesce(cid, 'none') || E'\n'
    || 'Blocked as well: ' || case when coalesce(p_block, false) then 'yes' else 'no' end || E'\n\n'
    || reason;
  req := private.send_email('support@cherishly.love',
    'Report: ' || mine_h.display_name || ' reported ' || them.display_name,
    '<pre style="font-family:Arial,sans-serif;white-space:pre-wrap">' || private.html(body) || '</pre>',
    body);
  insert into private.email_log (kind, household_id, ref, recipients, request_id)
  values ('report', me.household_id, rid, 1, req);
  if coalesce(p_block, false) then perform public.block_household(them.id); end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' reported ' || them.display_name || '.');
  return jsonb_build_object('ok', true, 'id', rid);
end
$$;

drop policy pictures_read_own on storage.objects;
drop policy pictures_insert_own on storage.objects;
drop policy pictures_update_own on storage.objects;
drop policy pictures_delete_own on storage.objects;
create policy pictures_read_own on storage.objects for select to authenticated
  using (bucket_id = 'pictures' and name = (select private.my_household()) || '/picture.webp');
create policy pictures_insert_own on storage.objects for insert to authenticated
  with check (bucket_id = 'pictures' and name = (select private.my_household()) || '/picture.webp');
create policy pictures_update_own on storage.objects for update to authenticated
  using (bucket_id = 'pictures' and name = (select private.my_household()) || '/picture.webp')
  with check (bucket_id = 'pictures' and name = (select private.my_household()) || '/picture.webp');
create policy pictures_delete_own on storage.objects for delete to authenticated
  using (bucket_id = 'pictures' and name = (select private.my_household()) || '/picture.webp');

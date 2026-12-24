-- Made-up examples refuse likes and messages in the app's own words (0.3.0, found lists 148, 154,
-- 160, 161, 174, 179, 181). The tables already refused them (0029, 0056); now every door says the
-- same sentence with the same code (`sample_profile`), and a like to a sample is refused before any
-- other rule (fit, daily limit), as the app and the keyless demo refuse it. The same goes for a yes
-- to a like from, and a message to, any made-up household (the older scripted examples too: their old
-- chats still read). The sentence is FICTIONAL_SAMPLE_REFUSAL in src/protocol/rules.ts. send_like,
-- answer_like and send_message are 0056's bodies with the one added check each.

create or replace function private.reject_odp_sample_like()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if exists (select 1 from public.odp_sample_sources s
             where s.household_id = new.to_household_id or s.household_id = new.from_household_id)
     or exists (select 1 from public.listings l
                join public.odp_sample_sources s on s.household_id = l.household_id
                where l.id = new.listing_id) then
    perform private.fail('sample_profile', 'This is a fictional sample profile. No person receives likes or messages here.');
  end if;
  return new;
end
$function$
;

create or replace function private.reject_odp_sample_chat() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.odp_sample_sources s
             where s.household_id = new.household_a or s.household_id = new.household_b) then
    perform private.fail('sample_profile', 'This is a fictional sample profile. No person receives likes or messages here.');
  end if;
  return new;
end
$$;

create or replace function private.reject_odp_sample_message() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.odp_sample_sources s where s.household_id = new.household_id)
     or exists (select 1 from public.conversations c
                join public.odp_sample_sources s
                  on s.household_id = c.household_a or s.household_id = c.household_b
                where c.id = new.conversation_id) then
    perform private.fail('sample_profile', 'This is a fictional sample profile. No person receives likes or messages here.');
  end if;
  return new;
end
$$;

create or replace function public.send_like(p_listing_id text, p_reason text, p_key text DEFAULT NULL::text, p_kind text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor;
  me public.people;
  src public.households;
  dst public.households;
  l public.listings;
  k public.likes;
  reason text;
  fit private.fit;
  per_day integer;
  kinds text[];
begin
  perform private.settle();
  a := private.actor(p_key);
  perform private.require_may(a, 'send_likes', 'send likes');
  reason := private.validate_reason(p_reason);
  me := private.mine(a.person_id);
  select * into src from public.households where id = me.household_id;
  -- every like of this household waits here for the one before it, so the daily limit and the
  -- "already liked" check below see each other's likes
  perform pg_advisory_xact_lock(hashtext('cherishly:like:' || src.id));
  select * into l from public.listings where id = p_listing_id;
  if found then select * into dst from public.households where id = l.household_id; end if;
  if l.id is null or dst.id is null or private.blocked_between(src.id, dst.id) then
    perform private.fail('not_found', 'There is no listing ' || coalesce(p_listing_id, '') || '.');
  end if;
  if dst.id = src.id then perform private.fail('own_listing', 'You cannot like on your own listing.'); end if;
  -- nobody is behind a fictional sample: the same sentence as the app, before any other rule
  if exists (select 1 from public.odp_sample_sources s where s.household_id = dst.id) then
    perform private.fail('sample_profile', 'This is a fictional sample profile. No person receives likes or messages here.');
  end if;
  if not private.is_live(l) then
    perform private.fail('listing_not_live', 'That listing is not on the browse.');
  end if;
  -- liking shows the liking profile to the other side, so it needs a listing of its own
  if not exists (select 1 from private.live_listings_of(src.id)) then
    perform private.fail('no_listing', 'Turn on a listing of your own first: liking shows you to the other side.');
  end if;
  fit := private.fits_viewer(l, src.id);
  if not fit.fits then
    perform private.fail('does_not_fit', 'This listing does not fit you: ' || fit.reason);
  end if;
  if p_kind is not null and not (p_kind = any (array['date', 'friends'])) then
    perform private.fail('bad_input', 'kind must be "date" or "friends".');
  end if;
  kinds := private.like_kinds(l, src.id);
  if p_kind = 'friends' and not ('friends' = any (kinds)) then
    perform private.fail('kind_does_not_fit', 'A friends like does not fit here: both profiles need to be open to friendship (a couple or group: friendship or social). You can send a date like.');
  elsif p_kind = 'date' and not ('date' = any (kinds)) then
    perform private.fail('kind_does_not_fit', 'A date like does not fit here: both profiles need to share something other than friendship in what they are open to. You can send a friends like.');
  end if;
  if exists (select 1 from public.likes x where x.listing_id = l.id and x.from_household_id = src.id
             and x.status in ('waiting', 'matched')) then
    perform private.fail('already_liked', 'Your profile already liked on this listing.');
  end if;
  per_day := private.daily_limit(me.id);
  if private.likes_left(src.id, me.id) <= 0 then
    perform private.fail('daily_limit', 'The daily limit of ' || per_day
      || ' likes is used up. The limit counts likes through the app and through the assistant together.');
  end if;

  k.id := private.uid('kn');
  k.listing_id := l.id;
  k.from_household_id := src.id;
  k.to_household_id := dst.id;
  k.reason := reason;
  k.sent_via := a.door;
  k.sent_by := me.id;
  k.created_at := now();
  k.status := 'waiting';
  k.kind := coalesce(p_kind, case when 'date' = any (kinds) then 'date' else 'friends' end);
  -- example profiles answer a few seconds later, so a lone tester still sees a door open
  if dst.example then
    k.script := jsonb_build_object('answer', coalesce(dst.example_reply, 'yes'), 'after_ms', 2500);
  end if;
  insert into public.likes values (k.*);
  perform private.log(src.id, me.id, a.door, me.name || ' liked on ' || dst.display_name || '''s listing.');
  if not dst.example then
    perform private.log(dst.id, null, a.door, src.display_name || ' liked.');
  end if;
  return private.like_json(k);
end
$function$
;

create or replace function public.answer_like(p_like_id text, p_answer text, p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor;
  me public.people;
  k public.likes;
  other public.households;
  liked public.listings;
begin
  perform private.settle();
  a := private.actor(p_key);
  perform private.require_may(a, 'answer_likes', 'answer likes');
  if p_answer is null or not (p_answer = any (array['yes', 'no', 'yes_as_friends'])) then
    perform private.fail('bad_input', 'answer must be "yes", "no" or "yes_as_friends".');
  end if;
  if p_answer <> 'no' then
    perform private.require_may(a, 'say_yes', 'say yes to a like');
  end if;
  me := private.mine(a.person_id);
  select * into k from public.likes where id = p_like_id for update;
  if not found or private.blocked_between(k.from_household_id, k.to_household_id)
     or me.household_id not in (k.from_household_id, k.to_household_id) then
    perform private.fail('not_found', 'There is no like ' || coalesce(p_like_id, '') || '.');
  end if;
  if k.to_household_id <> me.household_id then
    perform private.fail('theirs_to_answer', 'The profile you liked on answers this one. You will see it here as soon as they do.');
  end if;
  -- nobody is behind a made-up profile: a yes to its like is refused, a no is not
  if p_answer <> 'no' and exists (select 1 from public.households h where h.id = k.from_household_id and h.example) then
    perform private.fail('sample_profile', 'This is a fictional sample profile. No person receives likes or messages here.');
  end if;
  if k.status <> 'waiting' then
    perform private.fail('not_waiting', 'This like is already ' || replace(k.status, '_', ' ') || '.');
  end if;
  if p_answer = 'yes_as_friends' then
    if k.kind = 'friends' then
      perform private.fail('bad_input', 'A friends like is answered yes or no.');
    end if;
    select * into liked from public.listings where id = k.listing_id;
    if not found or not private.open_to_friends(liked, (select h.kind from public.households h where h.id = me.household_id)) then
      perform private.fail('not_open_to_friends', 'Yes, as friends needs your profile to be open to friendship (a couple or group: friendship or social first).');
    end if;
  end if;
  update public.likes set
    status = case when p_answer = 'no' then 'declined' else 'matched' end,
    answered_as = case p_answer when 'yes_as_friends' then 'friends' end,
    answered_by = me.id, answered_via = a.door, answered_at = now(), script = null
  where id = k.id
  returning * into k;
  select * into other from public.households where id = k.from_household_id;
  perform private.log(me.household_id, me.id, a.door, case p_answer
    when 'yes' then me.name || ' said yes to ' || other.display_name || '. Your chat is open.'
    when 'yes_as_friends' then me.name || ' said yes, as friends, to ' || other.display_name || '. Your chat is open.'
    else me.name || ' said not this time to ' || other.display_name || '.' end);
  return private.like_json(k);
end
$function$
;

create or replace function public.send_message(p_conversation_id text, p_text text, p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  -- nobody is behind a made-up profile, so a message to one is refused (an old chat still reads)
  if exists (select 1 from public.households h
             where h.id = case when c.household_a = me.household_id then c.household_b else c.household_a end
               and h.example) then
    perform private.fail('sample_profile', 'This is a fictional sample profile. No person receives likes or messages here.');
  end if;
  -- text only: control characters other than line breaks and tabs are dropped
  body := private.trim(regexp_replace(coalesce(p_text, ''), '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g'));
  if body = '' then perform private.fail('empty', 'Write something first.'); end if;
  if char_length(body) > 2000 then
    perform private.fail('too_long', 'Keep a message under 2000 characters (it has ' || char_length(body) || ').');
  end if;
  perform pg_advisory_xact_lock(hashtext('cherishly:message:' || me.household_id));
  if (select count(*) from public.messages x where x.household_id = me.household_id
      and x.like_id is null and x.created_at > now() - interval '1 minute') >= 20 then
    perform private.fail('slow_down', 'That is a lot of messages in a minute. Wait a moment, then send again.');
  end if;
  if (select count(*) from public.messages x where x.household_id = me.household_id
      and x.like_id is null and x.created_at > now() - interval '1 day') >= 500 then
    perform private.fail('daily_limit', 'Your account has sent 500 messages today, the most for one day. Try again tomorrow.');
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
$function$
;

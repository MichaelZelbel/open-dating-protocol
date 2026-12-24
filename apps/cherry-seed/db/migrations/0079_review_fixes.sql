-- Review fixes (2026-12-09): closing a profile stops its owner, a few private helpers lose their
-- grant to everyone, and one account cannot join two profiles at once. The closed half (the
-- Telegram links and the "selling" hold) is 0079_closed_review_fixes.sql.
--
-- 1. Closing a profile stops its owner. review_held_profile(id, 'close') signed out the profile's
--    logins and nothing else: the assistant addresses of its logins kept working, its waiting likes
--    could still be answered (a yes opens a new chat), and its chats still took messages both ways.
--    Now:
--    - When a profile is closed, a trigger on households deletes the assistant keys of every login
--      of the profile and withdraws its waiting likes, sent and received, as a block does
--      (status 'withdrawn'). It runs however closed_at is set, so a close by hand does the same.
--      A like whose row is locked at that moment (being answered) is skipped, not waited for, so
--      the close cannot deadlock with an answer; the refusals below cover a skipped like.
--    - send_like, answer_like and send_message refuse when the acting profile is closed
--      ('profile_closed'), and answer_like and send_message refuse when the other side is closed
--      (a waiting like that slipped past the close, a chat with it). A like to a closed profile was
--      already refused: closed is always held, and a held profile's listings are not live; its
--      refusal stays 'listing_not_live', so a stranger holding an old listing id does not learn
--      that the profile was closed.
--    - The refusals follow the profile: an operator who publishes it again lifts them.
--    - A held profile (not closed) is not touched: SPEC section 16 keeps its likes, matches and chats, so
--      it still reads and writes its chats and can be written to; it already could not send likes.
-- 2. private.add_like_message, like_kinds, like_kinds_for, open_to_friends and validate_listing were
--    executable by every role (0056 granted them to public). Every caller is a SECURITY DEFINER
--    function (on_like_opened, send_like, like_kinds, answer_like, create_listing_for,
--    edit_listing), so it calls them as the owner; nobody else needs them.
-- 3. accept_invite checked "already has a profile" without a lock, so one account accepting two
--    partner invites at the same moment joined both and left a joined person behind in the first.
--    It now locks the account's row before the check, so the second waits and is refused. It also
--    takes the lock finish_wizard takes before it makes a first profile (the advisory lock
--    'cherishly:first-profile:' || person, 0075), because finish_wizard never locks the account's
--    row: an invite and a first profile for the same account no longer run at the same time.
--
-- send_like (0073), answer_like (0067), send_message (0067) and accept_invite (0056) are their
-- latest bodies with the lines marked "0079" added. They keep their signatures, so their grants
-- stay exactly as they are.

-- ---------------------------------------------------------------------------------------------
-- 1. closing a profile stops its owner

-- True when the profile is closed by an operator (closed is always held as well).
create function private.profile_closed(hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select h.closed_at is not null from public.households h where h.id = hh), false)
$$;
revoke all on function private.profile_closed(text) from public, anon, authenticated;

-- When a profile is closed: its logins' assistant addresses stop working and its waiting likes,
-- both ways, are withdrawn. Its sessions are ended by review_held_profile itself.
-- The close holds the profile's row while this runs, and answer_like holds a like's row and then
-- writes the profile's row (private.log), so a like locked at this moment is skipped, never
-- waited for: waiting on it could deadlock. A skipped like stays waiting, and answer_like and
-- send_message refuse anything with a closed profile from now on.
create function private.on_profile_closed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.assistant_keys k
  using public.accounts ac, public.people p
  where k.user_id = ac.user_id and p.id = ac.person_id and p.household_id = new.id;
  update public.likes set status = 'withdrawn', script = null
  where id in (select x.id from public.likes x
               where x.status = 'waiting' and (x.from_household_id = new.id or x.to_household_id = new.id)
               for update skip locked);
  return null;
end
$$;
revoke all on function private.on_profile_closed() from public, anon, authenticated;

create trigger households_profile_closed after update of closed_at on public.households
  for each row when (new.closed_at is not null and new.closed_at is distinct from old.closed_at)
  execute function private.on_profile_closed();

-- public.send_like (0073_report_reasons.sql)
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
  -- 0079: a closed profile sends no likes
  if src.closed_at is not null then
    perform private.fail('profile_closed', 'Your profile is closed. It can no longer send or answer likes or write messages.');
  end if;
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
  -- 0079: a closed profile takes no likes; it is refused as any listing that is not live, so the
  -- close is not told to someone who only has the listing's id
  if not private.is_live(l) or dst.closed_at is not null then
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
  -- a no is final (0073): once the other profile declined a like from this one, none of its
  -- listings can be liked again. A like the sender withdrew is not a no.
  if exists (select 1 from public.likes x where x.from_household_id = src.id
             and x.to_household_id = dst.id and x.status = 'declined') then
    perform private.fail('declined_before', 'They said not this time. You cannot like this profile again.');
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

-- public.answer_like (0067_sample_refusal.sql)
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
  -- 0079: a closed profile answers no likes
  if private.profile_closed(me.household_id) then
    perform private.fail('profile_closed', 'Your profile is closed. It can no longer send or answer likes or write messages.');
  end if;
  select * into k from public.likes where id = p_like_id for update;
  if not found or private.blocked_between(k.from_household_id, k.to_household_id)
     or me.household_id not in (k.from_household_id, k.to_household_id) then
    perform private.fail('not_found', 'There is no like ' || coalesce(p_like_id, '') || '.');
  end if;
  if k.to_household_id <> me.household_id then
    perform private.fail('theirs_to_answer', 'The profile you liked on answers this one. You will see it here as soon as they do.');
  end if;
  -- 0079: a like from a profile that was closed opens no chat (closing withdraws its waiting
  -- likes; this is for one that slipped past)
  if private.profile_closed(k.from_household_id) then
    perform private.fail('profile_closed', 'This profile is closed. It no longer receives likes or messages.');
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

-- public.send_message (0067_sample_refusal.sql)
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
  -- 0079: a closed profile writes no messages (it still reads its chats)
  if private.profile_closed(me.household_id) then
    perform private.fail('profile_closed', 'Your profile is closed. It can no longer send or answer likes or write messages.');
  end if;
  c := private.my_conversation(me.household_id, p_conversation_id);
  -- the conversation row stays locked until this message is in, so a block (which closes the
  -- conversation in the same row) waits for it, or this waits for the block and sees it
  perform 1 from public.conversations x where x.id = c.id for update;
  c := private.my_conversation(me.household_id, p_conversation_id);
  if c.closed_at is not null then
    perform private.fail('closed', 'This conversation is closed.');
  end if;
  -- 0079: nobody writes to a closed profile (the chat still reads)
  if private.profile_closed(case when c.household_a = me.household_id then c.household_b else c.household_a end) then
    perform private.fail('profile_closed', 'This profile is closed. It no longer receives likes or messages.');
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

-- ---------------------------------------------------------------------------------------------
-- 2. private helpers are not everyone's

revoke all on function private.add_like_message(public.likes, text) from public, anon, authenticated;
revoke all on function private.like_kinds(public.listings, text) from public, anon, authenticated;
revoke all on function private.like_kinds_for(public.listings, text, public.listings, text) from public, anon, authenticated;
revoke all on function private.open_to_friends(public.listings, text) from public, anon, authenticated;
revoke all on function private.validate_listing(jsonb, public.households, text[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. one account joins one profile, even when two invites are accepted at once

-- public.accept_invite (0056_one_vocabulary.sql)
create or replace function public.accept_invite(p_token text, p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(p_key);
  acc public.accounts;
  i public.invites;
  p public.people;
begin
  -- 0079: the account's row is locked before the check, so a second invite accepted at the same
  -- moment waits here and then sees the profile the first one joined; finish_wizard does not lock
  -- that row, so its first-profile lock (0075) is taken too, with finish_wizard's exact key
  select * into acc from public.accounts where user_id = a.user_id for update;
  perform pg_advisory_xact_lock(hashtext('cherishly:first-profile:' || acc.person_id));
  if private.household_of(acc.person_id) is not null then
    perform private.fail('has_household', 'You already have an account. One login is one person: to accept this invite as someone else, sign out first, then open the link again.');
  end if;
  select * into i from public.invites where token = p_token for update;
  if not found then perform private.dead_invite(); end if;
  select * into p from public.people where id = i.person_id for update;
  if not found or p.joined then perform private.dead_invite(); end if;
  select * into acc from public.accounts where user_id = a.user_id;
  update public.accounts set person_id = p.id where user_id = a.user_id;
  update public.people set joined = true, name = acc.name, age = acc.age where id = p.id;
  delete from public.invites where person_id = p.id;
  perform private.refresh_household(p.household_id);
  perform private.log(p.household_id, p.id, a.door, acc.name || ' joined the account.');
  return jsonb_build_object('household',
    (select h.display_name from public.households h where h.id = p.household_id));
end
$function$
;

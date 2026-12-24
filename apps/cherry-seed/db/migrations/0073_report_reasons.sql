-- Report reasons, and a no that is final (release 0.4.0, ticket 01).
--
-- 1. A report says why. reports.kind was 'other' or 'selling' (0040); it now also takes
--    'harassment', 'hate', 'fake' and 'underage'. The labels are the app's
--    (src/protocol/report-kinds.ts). Only 'other' needs words; for every other kind the words are
--    optional and the label stands in for them, as 'Selling something' did. The email to support
--    names the reason in its subject, and a report of harassment or of someone who may be under 18
--    is marked "Urgent report" there, so support sees those first. The two-report hold stays with
--    'selling' only (ext_after_report, 0045, unchanged).
--    report_household is 0046's body with the kind check, the Reason line and the subject changed.
-- 2. A no is final. send_like refused a second like only while the first on the same listing was
--    waiting or matched, so after a no a profile could like again. It now refuses a like to any
--    listing of a profile that declined a like from the sender before ('declined_before'). A like
--    the sender withdrew does not count. send_like is 0067's body with that one check added.
-- Both functions keep their signatures, so their grants stay as they are.

-- ---------------------------------------------------------------------------------------------
-- 1. report reasons

do $$
declare
  c text;
begin
  for c in select con.conname from pg_constraint con
           where con.conrelid = 'public.reports'::regclass and con.contype = 'c'
             and pg_get_constraintdef(con.oid) like '%kind%'
  loop
    execute format('alter table public.reports drop constraint %I', c);
  end loop;
end
$$;
alter table public.reports add constraint reports_kind_check
  check (kind in ('harassment', 'hate', 'fake', 'underage', 'selling', 'other'));

-- The words for a kind, as the report form shows them; null for a kind that does not exist.
create function private.report_kind_label(p_kind text) returns text
language sql immutable set search_path = '' as $$
  select case p_kind
    when 'harassment' then 'Harassment or unwanted sexual messages'
    when 'hate' then 'Hate or slurs'
    when 'fake' then 'A fake profile or a scam'
    when 'underage' then 'Someone who may be under 18'
    when 'selling' then 'Selling something'
    when 'other' then 'Something else'
  end
$$;
revoke all on function private.report_kind_label(text) from public;

-- The subject of the email to support: the reason first, so the inbox can be sorted by it.
-- Harassment and someone who may be under 18 are marked urgent, for support only.
create function private.report_subject(p_kind text, p_from text, p_about text) returns text
language sql immutable set search_path = '' as $$
  select case when p_kind in ('underage', 'harassment') then 'Urgent report: ' else 'Report: ' end
    || coalesce(private.report_kind_label(p_kind), 'Something else') || '. '
    || p_from || ' reported ' || p_about
$$;
revoke all on function private.report_subject(text, text, text) from public;

create or replace function public.report_household(
  p_household_id text, p_reason text, p_conversation_id text default null,
  p_block boolean default false, p_kind text default 'other', p_key text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  mine_h public.households;
  them public.households;
  kind text := coalesce(nullif(private.trim(p_kind), ''), 'other');
  reason text := private.trim(p_reason);
  cid text;
  rid text := private.uid('rp');
  req bigint;
  body text;
begin
  perform private.require_may(a, 'browse', 'report profiles');
  me := private.mine(a.person_id);
  if private.report_kind_label(kind) is null then perform private.fail('bad_input', 'Choose why you are reporting.'); end if;
  select * into mine_h from public.households where id = me.household_id;
  select * into them from public.households where id = p_household_id;
  if not found or not (private.knows_household(me.household_id, p_household_id)
                       or (them.held_at is not null and them.id <> me.household_id)) then
    perform private.fail('not_found', 'There is no such profile.');
  end if;
  if reason = '' and kind <> 'other' then reason := private.report_kind_label(kind); end if;
  if reason = '' then perform private.fail('bad_input', 'Say in a few words what happened.'); end if;
  if char_length(reason) > 1000 then perform private.fail('bad_input', 'Keep the report under 1000 characters.'); end if;
  perform pg_advisory_xact_lock(hashtext('cherishly:report:' || me.household_id));
  if (select count(*) from public.reports r where r.household_id = me.household_id
      and r.created_at > now() - interval '1 day') >= 10 then
    perform private.fail('daily_limit', 'You sent 10 reports today. Write to support@cherishly.love if there is more.');
  end if;
  if p_conversation_id is not null then
    select c.id into cid from public.conversations c
    where c.id = p_conversation_id and me.household_id in (c.household_a, c.household_b);
  end if;
  insert into public.reports (id, household_id, reported_by, reported_household_id, reported_name,
                              conversation_id, reason, kind, via)
  values (rid, me.household_id, me.id, them.id, them.display_name, cid, reason, kind, a.door);
  body := 'Report ' || rid || E'\n'
    || 'From: ' || mine_h.display_name || ' (profile ' || mine_h.id || ', person ' || me.id || ')' || E'\n'
    || 'About: ' || them.display_name || ' (profile ' || them.id || ')' || E'\n'
    || 'Conversation: ' || coalesce(cid, 'none') || E'\n'
    || 'Blocked as well: ' || case when coalesce(p_block, false) then 'yes' else 'no' end || E'\n'
    || 'Reason: ' || private.report_kind_label(kind) || E'\n\n'
    || reason;
  req := private.send_email('support@cherishly.love',
    private.report_subject(kind, mine_h.display_name, them.display_name),
    '<pre style="font-family:Arial,sans-serif;white-space:pre-wrap">' || private.html(body) || '</pre>',
    body);
  insert into private.email_log (kind, household_id, ref, recipients, request_id)
  values ('report', me.household_id, rid, 1, req);
  if coalesce(p_block, false) then
    if private.knows_household(me.household_id, them.id) then
      perform public.block_household(them.id, p_key);
    else
      insert into public.blocks (household_id, blocked_household_id, blocked_by, via)
      values (me.household_id, them.id, me.id, a.door)
      on conflict (household_id, blocked_household_id) do update
        set blocked_by = excluded.blocked_by, via = excluded.via, created_at = now();
    end if;
  end if;
  perform private.ext_after_report(rid, me.household_id, them.id, kind);
  perform private.log(me.household_id, me.id, a.door, me.name || ' reported ' || them.display_name || '.');
  return jsonb_build_object('ok', true, 'id', rid);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. a no is final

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

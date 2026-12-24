-- One vocabulary: a knock is a like, a light is a listing, the street is browse, and a door that
-- opens is a match (status 'door_open' becomes 'matched'). Everything is renamed in place, so no
-- row, grant or row level security rule is lost or widened; functions whose parameter names change
-- are dropped and created again with the grants they had. The names that came before are written
-- here only as the things this file renames or drops. The closed half is 0057_closed_one_vocabulary.sql.

set local check_function_bodies = off;

drop policy lights_read on public.lights;
drop policy knocks_read on public.knocks;

alter table public.lights rename to listings;
alter table public.knocks rename to likes;
alter table public.likes rename column light_id to listing_id;
alter table public.conversations rename column knock_id to like_id;
alter table public.messages rename column knock_id to like_id;
alter table public.mandates rename column post_lights to post_listings;
alter table public.mandates rename column send_knocks to send_likes;
alter table public.mandates rename column answer_knocks to answer_likes;
alter table public.mandates rename column knocks_per_day to likes_per_day;
alter table public.conversations rename constraint conversations_knock_id_fkey to conversations_like_id_fkey;
alter table public.likes rename constraint knocks_answered_as_check to likes_answered_as_check;
alter table public.likes rename constraint knocks_answered_via_check to likes_answered_via_check;
alter table public.likes rename constraint knocks_from_household_id_fkey to likes_from_household_id_fkey;
alter table public.likes rename constraint knocks_kind_check to likes_kind_check;
alter table public.likes rename constraint knocks_light_id_fkey to likes_listing_id_fkey;
alter table public.likes rename constraint knocks_pkey to likes_pkey;
alter table public.likes rename constraint knocks_reason_check to likes_reason_check;
alter table public.likes rename constraint knocks_sent_via_check to likes_sent_via_check;
alter table public.likes rename constraint knocks_status_check to likes_status_check;
alter table public.likes rename constraint knocks_to_household_id_fkey to likes_to_household_id_fkey;
alter table public.listings rename constraint lights_headline_check to listings_headline_check;
alter table public.listings rename constraint lights_household_id_fkey to listings_household_id_fkey;
alter table public.listings rename constraint lights_meet_check to listings_meet_check;
alter table public.listings rename constraint lights_note_check to listings_note_check;
alter table public.listings rename constraint lights_pkey to listings_pkey;
alter table public.listings rename constraint lights_posted_via_check to listings_posted_via_check;
alter table public.listings rename constraint lights_radius_km_check to listings_radius_km_check;
alter table public.listings rename constraint lights_status_check to listings_status_check;
alter table public.mandates rename constraint mandates_knocks_per_day_check to mandates_likes_per_day_check;
alter table public.messages rename constraint messages_knock_id_fkey to messages_like_id_fkey;
alter index public.conversations_knock rename to conversations_like;
alter index public.knocks_from rename to likes_from;
alter index public.knocks_light rename to likes_listing;
alter index public.knocks_scripted rename to likes_scripted;
alter index public.knocks_to rename to likes_to;
alter index public.lights_household rename to listings_household;
alter index public.lights_one_per_household rename to listings_one_per_household;
drop index public.intimate_space_accepted_actors;
CREATE INDEX intimate_space_accepted_actors ON public.likes USING btree (sent_by, answered_by) WHERE ((status = 'matched'::text) AND (answered_at IS NOT NULL) AND (script IS NULL));

drop trigger knock_inserted on public.likes;
drop trigger knock_opened on public.likes;
drop trigger reject_odp_remote_knock on public.likes;
drop trigger reject_odp_sample_knock on public.likes;

alter table public.likes drop constraint likes_status_check;
update public.likes set status = 'matched' where status = 'door_open';
alter table public.likes add constraint likes_status_check
  check (status in ('waiting', 'matched', 'declined', 'withdrawn'));
update private.email_log set kind = case kind when 'door_open' then 'matched' else 'like' end
  where kind in ('door_open', 'knock');

-- The activity lines the app wrote for people are rewritten in the new words (their own messages are not).
update public.activity set text = regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(text, '^(Turned on|Turned off|Confirmed) a light', '\1 a listing'), '^Turned a light back on', 'Turned a listing back on'), '^wrote a light', 'wrote a listing'), '\mchanged a light:', 'changed a listing:'), 'the porch', 'the account'), 'Your lights are off', 'Your listings are off'), 'knocked on (.*)''s light\.$', 'liked on \1''s listing.'), '\mknocked\M', 'liked') where text ~* '(knock|light|porch)';

-- private.actor
create or replace function private.actor(p_key text)
 RETURNS private.actor
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor;
begin
  if p_key is not null and p_key <> '' then
    if char_length(p_key) > 200 then
      perform private.fail('bad_key', 'This assistant address does not work (any more). Make a new one on Your account in the app.');
    end if;
    select ac.person_id, 'assistant', ac.user_id into a
    from public.assistant_keys k join public.accounts ac on ac.user_id = k.user_id
    where k.key_hash = private.key_hash(p_key) and ac.finished_at is not null;
    if a.person_id is null then
      perform private.fail('bad_key', 'This assistant address does not work (any more). Make a new one on Your account in the app.');
    end if;
    return a;
  end if;
  select ac.person_id, 'person', ac.user_id into a
  from public.accounts ac where ac.user_id = auth.uid();
  if a.person_id is null then
    perform private.fail('not_signed_in', 'Sign in first. Your session may have ended.');
  end if;
  if not exists (select 1 from public.accounts ac where ac.user_id = a.user_id and ac.finished_at is not null) then
    perform private.fail('unfinished', 'Finish signing up first.');
  end if;
  return a;
end
$function$
;

-- private.add_like_message
drop function private.add_like_message(k likes, cid text);
create function private.add_like_message(k likes, cid text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if k.sent_by is not null and not exists (select 1 from public.people p where p.id = k.sent_by) then
    return;
  end if;
  insert into public.messages (id, conversation_id, household_id, person_id, via, body, created_at, like_id)
  values (private.uid('msg'), cid, k.from_household_id, k.sent_by, k.sent_via, k.reason, k.created_at, k.id)
  on conflict (like_id) where like_id is not null do nothing;
end
$function$
;
revoke all on function private.add_like_message(k likes, cid text) from public, anon, authenticated, service_role;
grant execute on function private.add_like_message(k likes, cid text) to public;

-- private.conversation_json
create or replace function private.conversation_json(c conversations, hh text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', c.id, 'like_id', c.like_id, 'created_at', private.iso(c.created_at),
    'closed', c.closed_at is not null, 'kind', c.kind,
    'other', (select jsonb_strip_nulls(jsonb_build_object(
                'id', h.id, 'display_name', h.display_name, 'kind', h.kind, 'picture', h.picture,
                'picture_kind', h.picture_kind, 'example', case when h.example then true end))
              from public.households h where h.id = private.other_side(c, hh)),
    'last_message', (select private.message_json(m, hh) from public.messages m
                     where m.conversation_id = c.id order by m.seq desc limit 1),
    'unread', private.unread_in(c, hh)))
$function$
;

-- private.daily_limit
create or replace function private.daily_limit(person text)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(private.ext_daily_limit(person),
                  (select m.likes_per_day from public.mandates m where m.person_id = person), 10)
$function$
;

-- private.fits_viewer
drop function private.fits_viewer(light listings, viewer text);
create function private.fits_viewer(listing listings, viewer text)
 RETURNS private.fit
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.listings;
  f private.fit;
  last private.fit := row(false, null, 'No listing of yours fits.')::private.fit;
  any_listing boolean := false;
begin
  if listing.household_id = viewer then
    return row(false, null, 'Your own listing.')::private.fit;
  end if;
  for m in select * from private.live_listings_of(viewer) loop
    any_listing := true;
    f := private.listings_match(listing, m);
    if f.fits then return f; end if;
    last := f;
  end loop;
  if not any_listing then
    if private.listing_welcomes(listing, viewer) then
      return row(true, 'Their listing welcomes a profile like yours.', null)::private.fit;
    end if;
    return row(false, null, 'Their listing is for someone else.')::private.fit;
  end if;
  return last;
end
$function$
;
revoke all on function private.fits_viewer(listing listings, viewer text) from public, anon, authenticated, service_role;

-- private.intimate_space_matched
create or replace function private.intimate_space_matched(owner_person text, owner_hh text, reader_person text, reader_hh text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from public.conversations c
    join public.likes k on k.status = 'matched' and k.answered_at is not null and k.script is null
    where c.closed_at is null
      and (c.like_id = k.id or exists (select 1 from public.messages m where m.conversation_id = c.id and m.like_id = k.id))
      and ((c.household_a = owner_hh and c.household_b = reader_hh)
        or (c.household_b = owner_hh and c.household_a = reader_hh))
      and ((k.from_household_id = owner_hh and k.to_household_id = reader_hh
            and k.sent_by = owner_person and k.answered_by = reader_person)
        or (k.to_household_id = owner_hh and k.from_household_id = reader_hh
            and k.answered_by = owner_person and k.sent_by = reader_person))
  )
$function$
;

-- private.intimate_space_party
create or replace function private.intimate_space_party(p_did text, p_app_id text)
 RETURNS TABLE(person_id text, household_id text, space_uri text, record_cid text, show boolean, visibility text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select a.person_id, p.household_id, i.space_uri, i.record_cid, i.show, i.visibility
  from private.intimate_space_settings i
  join public.odp_managed_accounts m on m.user_id = i.user_id and m.did = i.owner_did
  join public.accounts a on a.user_id = i.user_id
  join public.people p on p.id = a.person_id and p.joined
  join public.households h on h.id = p.household_id and not h.example
  left join lateral private.intimate_space_profile_apps(i.user_id) ordinary on true
  where m.did = p_did and not i.suspended and i.has_tags and i.visibility <> 'nobody'
    and p_app_id = any(i.app_ids)
    and (p_app_id = 'cherishly' or (i.visibility = 'matches' and (
      ordinary.sharing_mode = 'all' or (ordinary.sharing_mode = 'selected' and p_app_id = any(ordinary.app_ids)))))
    and private.intimate_space_adult(i.user_id)
    and exists (select 1 from public.listings l where l.household_id = h.id and private.is_live(l))
$function$
;

-- private.is_expired
drop function private.is_expired(l listings);
create function private.is_expired(l listings)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select case l.timing ->> 'kind'
    when 'now' then (l.timing ->> 'until')::timestamptz < now()
    when 'window' then (l.timing ->> 'to')::timestamptz < now()
    else false
  end
$function$
;
revoke all on function private.is_expired(l listings) from public, anon, authenticated, service_role;

-- private.is_live
drop function private.is_live(l listings);
create function private.is_live(l listings)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select private.is_live_own(l) and not private.ext_hidden_from_others(l.household_id)
$function$
;
revoke all on function private.is_live(l listings) from public, anon, authenticated, service_role;

-- private.is_live_own
drop function private.is_live_own(l listings);
create function private.is_live_own(l listings)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select l.status = 'on' and l.retired_at is null and not private.is_expired(l)
     and private.odp_profile_active(l.household_id)
     and not private.is_held(l.household_id)
     and (not coalesce((select h.example from public.households h where h.id = l.household_id), false)
          or private.odp_sample_live(l.household_id)
          or exists (select 1 from public.odp_profile_links p
            where p.household_id = l.household_id and p.source_home is not null))
$function$
;
revoke all on function private.is_live_own(l listings) from public, anon, authenticated, service_role;

-- private.knock_json -> like_json
drop function private.knock_json(k likes);
create function private.like_json(k likes)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', k.id, 'listing_id', k.listing_id, 'from_household_id', k.from_household_id,
    'to_household_id', k.to_household_id, 'reason', k.reason, 'sent_via', k.sent_via,
    'sent_by', k.sent_by, 'created_at', private.iso(k.created_at), 'status', k.status,
    'answered_by', k.answered_by, 'answered_via', k.answered_via,
    'answered_at', private.iso(k.answered_at),
    'kind', k.kind, 'answered_as', k.answered_as))
$function$
;
revoke all on function private.like_json(k likes) from public, anon, authenticated, service_role;

-- private.knocks_left -> likes_left
drop function private.knocks_left(hh text, person text);
create function private.likes_left(hh text, person text)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select greatest(0, private.daily_limit(person)
    - (select count(*)::integer from public.likes k
       where k.from_household_id = hh and k.created_at > now() - interval '1 day'))
$function$
;
revoke all on function private.likes_left(hh text, person text) from public, anon, authenticated, service_role;

-- private.knows_household
create or replace function private.knows_household(hh text, other text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select other <> hh and (
    exists (select 1 from public.conversations c
            where (c.household_a = hh and c.household_b = other)
               or (c.household_b = hh and c.household_a = other))
    or exists (select 1 from public.likes k
               where (k.from_household_id = hh and k.to_household_id = other)
                  or (k.to_household_id = hh and k.from_household_id = other))
    or exists (select 1 from public.blocks b where b.household_id = hh and b.blocked_household_id = other)
    or exists (select 1 from public.listings l, public.people p
               where l.household_id = other and p.household_id = hh
                 and private.listing_visible(p.id, l)))
$function$
;

-- private.light_json -> listing_json
drop function private.light_json(l listings);
create function private.listing_json(l listings)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', l.id, 'household_id', l.household_id, 'meet', to_jsonb(l.meet),
    'couple_mix', case when cardinality(l.couple_mix) > 0 then to_jsonb(l.couple_mix) end,
    'open_to', to_jsonb(l.open_to), 'where', to_jsonb(l.places), 'city', l.city,
    'radius_km', l.radius_km, 'other_vr', l.other_vr, 'game', l.game,
    'headline', l.headline, 'note', l.note, 'boundaries', to_jsonb(l.boundaries),
    'when', l.timing, 'status', l.status,
    'retired', case when l.retired_at is not null then true end,
    'written_by', l.written_by, 'posted_via', l.posted_via,
    'created_at', private.iso(l.created_at), 'last_confirmed_at', private.iso(l.last_confirmed_at)))
$function$
;
revoke all on function private.listing_json(l listings) from public, anon, authenticated, service_role;

-- private.light_switch -> listing_switch
drop function private.light_switch(p_key text, light_id text, what text);
create function private.listing_switch(p_key text, listing_id text, what text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  l public.listings;
begin
  perform private.require_may(a, 'post_listings', case what when 'off' then 'turn off listings'
    when 'on' then 'turn on listings' else 'confirm listings' end);
  me := private.mine(a.person_id);
  l := private.own_listing(me.household_id, listing_id);
  if what = 'off' then
    update public.listings set status = 'off' where id = l.id returning * into l;
    perform private.log(me.household_id, me.id, a.door, 'Turned off a listing: ' || l.headline || '.');
  elsif what = 'on' then
    update public.listings set status = 'on', last_confirmed_at = now() where id = l.id returning * into l;
    perform private.log(me.household_id, me.id, a.door, 'Turned a listing back on: ' || l.headline || '.');
  else
    update public.listings set last_confirmed_at = now() where id = l.id returning * into l;
    perform private.log(me.household_id, me.id, a.door, 'Confirmed a listing is still on: ' || l.headline || '.');
  end if;
  return private.listing_json(l);
end
$function$
;
revoke all on function private.listing_switch(p_key text, listing_id text, what text) from public, anon, authenticated, service_role;

-- private.light_visible -> listing_visible
drop function private.light_visible(viewer text, l listings);
create function private.listing_visible(viewer text, l listings)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  vh text := private.household_of(viewer);
begin
  if not private.is_live(l) then return false; end if;
  if vh is not null and vh = l.household_id then return true; end if;
  if vh is not null and private.blocked_between(vh, l.household_id) then return false; end if;
  if private.odp_sample_live(l.household_id) then return true; end if;
  if vh is null then return false; end if;
  return (private.fits_viewer(l, vh)).fits;
end
$function$
;
revoke all on function private.listing_visible(viewer text, l listings) from public, anon, authenticated, service_role;

-- private.light_welcomes -> listing_welcomes
drop function private.light_welcomes(l listings, viewer text);
create function private.listing_welcomes(l listings, viewer text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  k text;
  toks text[];
  mix text[];
begin
  select h.kind into k from public.households h where h.id = viewer;
  if k is null then return false; end if;
  if k = 'single' then
    select array(select private.gender_token(w) from unnest(p.genders) w) into toks
    from public.people p where p.household_id = viewer order by p.position, p.id limit 1;
    return toks is not null and toks && l.meet;
  elsif k = 'group' then
    return 'groups' = any (l.meet);
  end if;
  if not ('couples' = any (l.meet)) then return false; end if;
  if coalesce(cardinality(l.couple_mix), 0) = 0 then return true; end if;
  mix := private.couple_mixes_of(viewer);
  return mix && l.couple_mix;
end
$function$
;
revoke all on function private.listing_welcomes(l listings, viewer text) from public, anon, authenticated, service_role;

-- private.lights_match -> listings_match
drop function private.lights_match(light listings, mine listings);
create function private.listings_match(listing listings, mine listings)
 RETURNS private.fit
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  owner_kind text;
  viewer_kind text;
  places text[];
  o text[];
  clash text;
begin
  if listing.household_id = mine.household_id then
    return row(false, null, 'Your own listing.')::private.fit;
  end if;
  if not private.listing_welcomes(listing, mine.household_id) then
    return row(false, null, 'Their listing is for someone else.')::private.fit;
  end if;
  if not private.listing_welcomes(mine, listing.household_id) then
    return row(false, null, 'Your listing is for someone else.')::private.fit;
  end if;
  places := private.shared_places(listing, mine);
  if cardinality(places) = 0 then
    return row(false, null, 'No place in common.')::private.fit;
  end if;
  select h.kind into owner_kind from public.households h where h.id = listing.household_id;
  select h.kind into viewer_kind from public.households h where h.id = mine.household_id;
  o := private.open_to_fit(listing, owner_kind, mine, viewer_kind);
  if o is null then
    return row(false, null, 'What you are open to does not fit together.')::private.fit;
  end if;
  clash := private.boundary_clash(
    listing.boundaries || private.household_boundaries(listing.household_id),
    mine.boundaries || private.household_boundaries(mine.household_id));
  if clash is not null then
    return row(false, null, 'Boundaries clash (' || clash || ').')::private.fit;
  end if;
  return row(true,
    'You would like to meet each other, you can meet '
      || private.join_list(array(select private.place_phrase(listing, t.p)
                                 from unnest(places) with ordinality as t(p, n) order by t.n))
      || ', and what you are open to fits: '
      || array_to_string(array(select lower(private.open_to_label(t.x))
                               from unnest(o) with ordinality as t(x, n) order by t.n), ', ')
      || '.',
    null)::private.fit;
end
$function$
;
revoke all on function private.listings_match(listing listings, mine listings) from public, anon, authenticated, service_role;

-- private.like_kinds
drop function private.like_kinds(light listings, viewer text);
create function private.like_kinds(listing listings, viewer text)
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.listings;
  owner_kind text;
  viewer_kind text;
  found text[] := '{}';
begin
  select h.kind into owner_kind from public.households h where h.id = listing.household_id;
  select h.kind into viewer_kind from public.households h where h.id = viewer;
  for m in select * from private.live_listings_of(viewer) loop
    if (private.listings_match(listing, m)).fits then
      found := found || private.like_kinds_for(listing, owner_kind, m, viewer_kind);
    end if;
  end loop;
  return coalesce((select array_agg(k order by o) from (values (1, 'date'), (2, 'friends')) v(o, k)
                   where k = any (found)), '{}');
end
$function$
;
revoke all on function private.like_kinds(listing listings, viewer text) from public, anon, authenticated, service_role;
grant execute on function private.like_kinds(listing listings, viewer text) to public;

-- private.like_kinds_for
drop function private.like_kinds_for(a listings, akind text, b listings, bkind text);
create function private.like_kinds_for(a listings, akind text, b listings, bkind text)
 RETURNS text[]
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select coalesce(array_agg(t.k order by t.o), '{}')
  from (values
    (1, 'date', exists (select 1 from unnest(coalesce(private.open_to_fit(a, akind, b, bkind), '{}')) x
                        where x not in ('friendship', 'social'))),
    (2, 'friends', private.open_to_friends(a, akind) and private.open_to_friends(b, bkind))
  ) as t(o, k, fits)
  where t.fits
$function$
;
revoke all on function private.like_kinds_for(a listings, akind text, b listings, bkind text) from public, anon, authenticated, service_role;
grant execute on function private.like_kinds_for(a listings, akind text, b listings, bkind text) to public;

-- private.live_lights_of -> live_listings_of
drop function private.live_lights_of(hh text);
create function private.live_listings_of(hh text)
 RETURNS SETOF listings
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select l.* from public.listings l
  where l.household_id = hh and private.is_live_own(l)
  order by l.created_at desc, l.id
$function$
;
revoke all on function private.live_listings_of(hh text) from public, anon, authenticated, service_role;

-- private.mandate_of
create or replace function private.mandate_of(person text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'person_id', coalesce(person, ''),
    'may', jsonb_build_object(
      'browse', coalesce(m.browse, false), 'post_listings', coalesce(m.post_listings, false),
      'send_likes', coalesce(m.send_likes, false),
      'answer_likes', coalesce(m.answer_likes, false), 'chat', coalesce(m.chat, false),
      'say_yes', coalesce(m.say_yes, true)),
    'likes_per_day', private.daily_limit(person),
    'limit_fixed', private.ext_daily_limit(person) is not null)
  from (select 1) as one left join public.mandates m on m.person_id = person
$function$
;

-- private.message_json
create or replace function private.message_json(m messages, hh text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', m.id, 'seq', m.seq, 'conversation_id', m.conversation_id,
    'household_id', m.household_id, 'mine', m.household_id = hh,
    'author', coalesce((select p.name from public.people p where p.id = m.person_id),
                       (select h.display_name from public.households h where h.id = m.household_id)),
    'person_id', m.person_id, 'via', m.via, 'text', m.body, 'at', private.iso(m.created_at),
    'like_id', m.like_id))
$function$
;

-- private.mine
create or replace function private.mine(person text)
 RETURNS people
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  p public.people;
begin
  select * into p from public.people where id = person;
  if not found then
    perform private.fail('no_household', 'You have no account yet. Turn on your first listing to set one up.');
  end if;
  return p;
end
$function$
;

-- private.on_knock_insert -> on_like_insert
alter function private.on_knock_insert() rename to on_like_insert;
create or replace function private.on_like_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  src text := (select h.display_name from public.households h where h.id = new.from_household_id);
begin
  perform private.notify_household(new.to_household_id, 'like', new.id,
    src || ' sent you a ' || new.kind || ' like',
    'A ' || new.kind || ' like with a message',
    src || ' sent you a ' || new.kind || ' like and wrote you a message. Open Cherishly to read it. If you like them back, it is the first message in your chat.',
    'Read the message', '/likes');
  return null;
end
$function$
;

-- private.on_knock_opened -> on_like_opened
alter function private.on_knock_opened() rename to on_like_opened;
create or replace function private.on_like_opened()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  ha text := least(new.from_household_id, new.to_household_id);
  hb text := greatest(new.from_household_id, new.to_household_id);
  mk text := coalesce(new.answered_as, new.kind);
  c public.conversations;
  dst public.households;
begin
  select * into c from public.conversations where household_a = ha and household_b = hb;
  if not found then
    insert into public.conversations (id, household_a, household_b, like_id, kind)
    values (private.uid('cv'), ha, hb, new.id, mk)
    returning * into c;
  else
    update public.conversations set kind = mk, closed_at = null where id = c.id returning * into c;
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
      private.brand('Hello from ' || dst.display_name || '! We are one of Cherishly''s example profiles, made up so Browse is never empty, so nobody will write back here. When a real profile says yes to you, you talk with them right here, just like this.'));
  end if;
  if mk = 'friends' then
    perform private.notify_household(new.from_household_id, 'matched', new.id,
      dst.display_name || ' liked you back as friends',
      'It is a match, as friends',
      dst.display_name || ' liked you back as friends. Your message is the first one in your chat, and you can write to each other on Cherishly now.',
      'Open the chat', '/chats/' || c.id);
  else
    perform private.notify_household(new.from_household_id, 'matched', new.id,
      dst.display_name || ' liked you back',
      'It is a match',
      dst.display_name || ' liked you back. Your message is the first one in your chat, and you can write to each other on Cherishly now.',
      'Open the chat', '/chats/' || c.id);
  end if;
  return null;
end
$function$
;

-- private.on_message_insert
create or replace function private.on_message_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c public.conversations;
  other text;
  cm public.conversation_members;
  src text := (select h.display_name from public.households h where h.id = new.household_id);
begin
  if new.like_id is not null then return null; end if;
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
$function$
;

-- private.open_to_fit
drop function private.open_to_fit(a listings, akind text, b listings, bkind text);
create function private.open_to_fit(a listings, akind text, b listings, bkind text)
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  single_open constant text[] := array['friendship', 'talk_flirt', 'dating', 'casual', 'serious'];
  household_open constant text[] :=
    array['social', 'friendship', 'flirting', 'soft_swap', 'full_swap', 'same_room'];
  everyone_open constant text[] := array['massage_tantra'];
  o text[] := '{}';
  s public.listings;
  h public.listings;
  hk text;
  wants text;
  offered constant text[] := private.offered_open_to();
begin
  a.open_to := array(select x from unnest(a.open_to) x where x = any (offered));
  b.open_to := array(select x from unnest(b.open_to) x where x = any (offered));
  if akind = 'single' and bkind = 'single' then
    o := private.overlap(a.open_to, b.open_to, single_open);
  elsif akind <> 'single' and bkind <> 'single' then
    o := private.overlap(a.open_to, b.open_to, household_open);
  else
    if akind = 'single' then s := a; h := b; hk := bkind; else s := b; h := a; hk := akind; end if;
    wants := case when hk = 'group' then 'group_fun' else 'meet_couple' end;
    if wants = any (s.open_to) and 'invite_single' = any (h.open_to) then
      o := array[wants, 'invite_single'];
    elsif 'friendship' = any (s.open_to)
       and ('friendship' = any (h.open_to) or 'social' = any (h.open_to)) then
      o := array['friendship'];
    end if;
  end if;
  o := o || private.overlap(a.open_to, b.open_to, everyone_open);
  return case when cardinality(o) > 0 then o end;
end
$function$
;
revoke all on function private.open_to_fit(a listings, akind text, b listings, bkind text) from public, anon, authenticated, service_role;

-- private.open_to_friends
drop function private.open_to_friends(l listings, hkind text);
create function private.open_to_friends(l listings, hkind text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select ('friendship' = any (l.open_to) and 'friendship' = any (private.offered_open_to()))
      or (hkind <> 'single' and 'social' = any (l.open_to) and 'social' = any (private.offered_open_to()))
$function$
;
revoke all on function private.open_to_friends(l listings, hkind text) from public, anon, authenticated, service_role;
grant execute on function private.open_to_friends(l listings, hkind text) to public;

-- private.own_light -> own_listing
drop function private.own_light(hh text, light_id text);
create function private.own_listing(hh text, listing_id text)
 RETURNS listings
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  l public.listings;
begin
  select * into l from public.listings where id = listing_id;
  if not found then perform private.fail('not_found', 'There is no listing ' || coalesce(listing_id, '') || '.'); end if;
  if l.household_id <> hh then perform private.fail('not_yours', 'That listing belongs to someone else.'); end if;
  if l.retired_at is not null then
    perform private.fail('retired', 'An account has one profile now, and this older one was put away. Change your profile instead.');
  end if;
  return l;
end
$function$
;
revoke all on function private.own_listing(hh text, listing_id text) from public, anon, authenticated, service_role;

-- private.place_phrase
drop function private.place_phrase(l listings, p text);
create function private.place_phrase(l listings, p text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case p
    when 'in_person' then 'in person in ' || coalesce(l.city, '')
    when 'call' then 'on a voice or video call'
    when 'game' then case when coalesce(l.game, '') <> '' then 'in a game (theirs: ' || l.game || ')'
                          else 'in a game' end
    when 'other_vr' then case when coalesce(l.other_vr, '') <> '' then 'in ' || l.other_vr
                              else 'in another VR world' end
    when 'vrchat' then 'in VRChat'
    when 'resonite' then 'in Resonite'
    when 'chilloutvr' then 'in ChilloutVR'
    when 'second_life' then 'in Second Life'
    else 'in ' || p
  end
$function$
;
revoke all on function private.place_phrase(l listings, p text) from public, anon, authenticated, service_role;

-- private.reject_odp_remote_knock -> reject_odp_remote_like
alter function private.reject_odp_remote_knock() rename to reject_odp_remote_like;
create or replace function private.reject_odp_remote_like()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if exists (select 1 from public.odp_profile_links l where l.household_id = new.to_household_id
    and l.source_home is not null) then
    perform private.fail('imported_profile', 'This profile is shared for viewing. Likes stay in the dating app the person uses.');
  end if;
  return new;
end
$function$
;

-- private.reject_odp_sample_knock -> reject_odp_sample_like
alter function private.reject_odp_sample_knock() rename to reject_odp_sample_like;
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
    raise exception 'Fictional sample profiles cannot receive likes';
  end if;
  return new;
end
$function$
;

-- private.remove_person
create or replace function private.remove_person(person text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  hh text := private.household_of(person);
  left_people integer;
begin
  if hh is null then return; end if;
  delete from public.people where id = person;
  update public.listings l set
    headline = 'Written by someone who left', note = '', boundaries = '{}', written_by = null
  where l.household_id = hh and l.written_by = person;
  update public.likes k set reason = 'Written by someone who has left Cherishly.'
  where k.sent_by = person;
  delete from public.messages where person_id = person;
  delete from public.activity where person_id = person;
  select count(*) into left_people from public.people p where p.household_id = hh and p.joined;
  if left_people = 0 then
    delete from public.households where id = hh;
    return;
  end if;
  update public.listings set status = 'off' where household_id = hh;
  update public.households h set
    kind = case (select count(*) from public.people p where p.household_id = hh)
             when 1 then 'single' when 2 then 'couple' else 'group' end
  where h.id = hh;
  perform private.refresh_household(hh);
  perform private.log(hh, null, 'person', 'Someone left the account. Your listings are off.');
end
$function$
;

-- private.require_may
create or replace function private.require_may(a private.actor, what text, label text)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  allowed boolean;
begin
  if a.door <> 'assistant' then return; end if;
  select case what
           when 'browse' then m.browse when 'post_listings' then m.post_listings
           when 'send_likes' then m.send_likes when 'answer_likes' then m.answer_likes
           when 'chat' then m.chat when 'say_yes' then m.say_yes
         end
    into allowed
  from public.mandates m where m.person_id = a.person_id;
  if not coalesce(allowed, false) then
    perform private.fail('not_permitted', 'Your person has not allowed the assistant to ' || label
      || '. Only they can change that, on Your account in the app.');
  end if;
end
$function$
;

-- private.sees_household
create or replace function private.sees_household(viewer text, hh text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare vh text := private.household_of(viewer);
begin
  if vh is not null and hh = vh then return true; end if;
  if not private.odp_profile_active(hh) then return false; end if;
  if private.is_held(hh) then return false; end if; -- held
  if private.ext_hidden_from_others(hh) then return false; end if;
  if vh is not null and private.blocked_between(vh, hh) then return false; end if;
  if vh is not null and exists (
    select 1 from public.likes k
    where (k.from_household_id = vh and k.to_household_id = hh)
       or (k.to_household_id = vh and k.from_household_id = hh)) then return true; end if;
  return exists (select 1 from public.listings l
                 where l.household_id = hh and private.sees_listing(viewer, l.id));
end
$function$
;

-- private.sees_light -> sees_listing
drop function private.sees_light(viewer text, light_id text);
create function private.sees_listing(viewer text, listing_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare l public.listings; vh text := private.household_of(viewer);
begin
  select * into l from public.listings where id = listing_id;
  if not found then return false; end if;
  if vh is distinct from l.household_id and not private.odp_profile_active(l.household_id) then return false; end if;
  if vh is distinct from l.household_id and private.is_held(l.household_id) then return false; end if; -- held
  if vh is distinct from l.household_id and private.ext_hidden_from_others(l.household_id) then return false; end if;
  if vh is not null and l.household_id = vh then
    return l.retired_at is null or exists (select 1 from public.likes k where k.listing_id = l.id);
  end if;
  if vh is not null and private.blocked_between(vh, l.household_id) then return false; end if;
  if private.listing_visible(viewer, l) then return true; end if;
  if vh is null then return false; end if;
  return exists (select 1 from public.likes k where k.listing_id = l.id and k.from_household_id = vh);
end
$function$
;
revoke all on function private.sees_listing(viewer text, listing_id text) from public, anon, authenticated, service_role;
grant execute on function private.sees_listing(viewer text, listing_id text) to anon, authenticated;

-- private.settle
create or replace function private.settle()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  k public.likes;
  due timestamptz;
begin
  for k in select * from public.likes x where x.script is not null and x.status = 'waiting'
           for update skip locked loop
    due := k.created_at + (coalesce((k.script ->> 'after_ms')::integer, 0) * interval '1 millisecond');
    continue when due > now();
    update public.likes set
      status = case when k.script ->> 'answer' = 'no' then 'declined' else 'matched' end,
      answered_via = 'person', answered_at = due, script = null
    where id = k.id;
  end loop;
end
$function$
;

-- private.setup_household
create or replace function private.setup_household(a private.actor, input jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  acc public.accounts;
  kind text := input ->> 'kind';
  partners jsonb := coalesce(input -> 'partners', '[]');
  n integer;
  gs text[];
  hh text := private.uid('hh');
  pr jsonb;
  pos integer := 1;
  pname text;
  pgs text[];
  page integer;
begin
  perform private.require_person(a, 'set up a profile');
  if private.household_of(a.person_id) is not null then
    perform private.fail('has_household', 'You already have an account. Change it on Your account.');
  end if;
  if kind is null or not (kind = any (array['single', 'couple', 'group'])) then
    perform private.fail('bad_input', 'Choose who is coming.');
  end if;
  if jsonb_typeof(partners) <> 'array' then perform private.fail('bad_input', 'Choose who is coming.'); end if;
  n := jsonb_array_length(partners);
  if kind = 'single' and n <> 0 then perform private.fail('bad_input', 'Just you: no partners.'); end if;
  if kind = 'couple' and n <> 1 then perform private.fail('bad_input', 'A couple is you and one partner.'); end if;
  if kind = 'group' and (n < 2 or n > 5) then
    perform private.fail('bad_input', 'A group is you and two to five more people.');
  end if;
  gs := private.genders_from(input -> 'me');
  select * into acc from public.accounts where person_id = a.person_id;
  insert into public.households (id, kind, display_name) values (hh, kind, acc.name);
  insert into public.people (id, household_id, position, name, age, genders, joined)
  values (a.person_id, hh, 0, acc.name, acc.age, gs, true);
  for pr in select e from jsonb_array_elements(partners) e loop
    pname := left(private.trim(pr ->> 'name'), 40);
    if pname = '' then perform private.fail('bad_input', 'Every partner needs a name.'); end if;
    pgs := private.genders_from(pr);
    page := private.partner_age(pr -> 'age');
    insert into public.people (id, household_id, position, name, age, genders, joined)
    values (private.uid('p'), hh, pos, pname, page, pgs, false);
    pos := pos + 1;
  end loop;
  perform private.refresh_household(hh);
  perform private.log(hh, a.person_id, a.door, 'Set up the account.');
  return hh;
end
$function$
;

-- private.shared_places
drop function private.shared_places(a listings, b listings);
create function private.shared_places(a listings, b listings)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select coalesce(array_agg(t.p order by t.o), '{}')
  from unnest(a.places) with ordinality as t(p, o)
  where t.p = any (b.places)
    and (t.p <> 'in_person'
         or (private.trim(a.city) <> '' and lower(private.trim(a.city)) = lower(private.trim(b.city))))
$function$
;
revoke all on function private.shared_places(a listings, b listings) from public, anon, authenticated, service_role;

-- private.tag_aware_view
create or replace function private.tag_aware_view(viewer text, full_view boolean, own_private boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  vh text := private.household_of(viewer);
begin
  return jsonb_build_object(
    'version', 2,
    'households', coalesce((
      select jsonb_agg(private.household_json(h, viewer, own_private) order by h.created_at, h.id)
      from public.households h
      where case when full_view then private.sees_household(viewer, h.id) else h.id = vh end), '[]'),
    'listings', coalesce((
      select jsonb_agg(private.listing_json(l) order by l.created_at desc, l.id)
      from public.listings l
      where case when full_view then private.sees_listing(viewer, l.id)
                 else l.household_id = vh
                      and (l.retired_at is null
                           or exists (select 1 from public.likes k where k.listing_id = l.id)) end), '[]'),
    'likes', coalesce((
      select jsonb_agg(private.like_json(k) order by k.created_at desc, k.id)
      from public.likes k
      where vh is not null and vh in (k.from_household_id, k.to_household_id)
        and not private.blocked_between(k.from_household_id, k.to_household_id)), '[]'),
    'mandates', case when viewer is not null and vh is not null
                     then jsonb_build_array(private.mandate_of(viewer)) else '[]' end,
    'activity', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'id', a.id, 'at', private.iso(a.at), 'door', a.door,
               'household_id', a.household_id, 'person_id', a.person_id, 'text', a.text))
             order by a.at desc, a.seq desc)
      from (select * from public.activity x where x.household_id = vh
            order by x.at desc, x.seq desc limit 20) a), '[]'),
    'script', coalesce((
      select jsonb_object_agg(k.id, k.script)
      from public.likes k
      where vh is not null and k.from_household_id = vh and k.script is not null
        and k.status = 'waiting'), '{}'));
end
$function$
;

-- private.turn_on_light_for -> create_listing_for
drop function private.turn_on_light_for(a private.actor, p_light jsonb);
create function private.create_listing_for(a private.actor, p_listing jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me public.people;
  hh public.households;
  l public.listings;
begin
  me := private.mine(a.person_id);
  select * into hh from public.households where id = me.household_id;
  -- two calls at once from one account wait for each other, so the check below sees the first
  perform pg_advisory_xact_lock(hashtext('cherishly:profile:' || hh.id));
  if exists (select 1 from public.listings x where x.household_id = hh.id and x.retired_at is null) then
    perform private.fail('has_profile', 'Your account already has a profile, and an account has one. Change that one instead of creating another.');
  end if;
  l := private.validate_listing(p_listing, hh);
  l.id := private.uid('li');
  l.household_id := hh.id;
  l.status := 'on';
  l.written_by := me.id;
  l.posted_via := a.door;
  l.created_at := now();
  l.last_confirmed_at := now();
  insert into public.listings values (l.*);
  perform private.log(hh.id, me.id, a.door, 'Turned on a listing: ' || l.headline || '.');
  return private.listing_json(l);
end
$function$
;
revoke all on function private.create_listing_for(a private.actor, p_listing jsonb) from public, anon, authenticated, service_role;

-- private.unread_in
create or replace function private.unread_in(c conversations, hh text)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select count(*)::integer from public.messages m
  where m.conversation_id = c.id and m.household_id <> hh and m.like_id is null
    and m.created_at > coalesce((select cm.last_read_at from public.conversation_members cm
                                 where cm.conversation_id = c.id and cm.household_id = hh),
                                '-infinity'::timestamptz)
$function$
;

-- private.validate_light -> validate_listing
drop function private.validate_light(input jsonb, hh households, kept text[]);
create function private.validate_listing(input jsonb, hh households, kept text[] DEFAULT '{}'::text[])
 RETURNS listings
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  l public.listings;
  allowed text[];
  permitted text[];
  v text;
begin
  if jsonb_typeof(input) is distinct from 'object' then
    perform private.fail('bad_input', 'A profile needs who to meet, what you are open to, where and a headline.');
  end if;
  l.meet := private.meet_list(input -> 'meet');
  allowed := private.open_to_choices(hh.kind, l.meet);
  permitted := allowed || array(select k from unnest(kept) k
                                where k = any (private.open_to_base(hh.kind, l.meet)) and k <> all (allowed));
  if jsonb_typeof(input -> 'open_to') is distinct from 'array'
     or jsonb_array_length(input -> 'open_to') = 0
     or exists (select 1 from jsonb_array_elements(input -> 'open_to') e
                where jsonb_typeof(e) <> 'string' or not ((e #>> '{}') = any (permitted))) then
    perform private.fail('bad_input', 'open_to needs at least one of ' || array_to_string(allowed, ', ')
      || ' (for a ' || hh.kind || ' profile meeting ' || array_to_string(l.meet, ', ') || ').');
  end if;
  l.open_to := private.enum_list(input -> 'open_to', permitted, 'open_to');
  l.places := private.enum_list(input -> 'where',
    array['in_person', 'vrchat', 'resonite', 'chilloutvr', 'second_life', 'other_vr', 'game', 'call'],
    'where');
  l.headline := private.trim(input ->> 'headline');
  if char_length(l.headline) < 3 then perform private.fail('bad_input', 'Give your profile a headline.'); end if;
  if char_length(l.headline) > 80 then
    perform private.fail('bad_input', 'Keep the headline under 80 characters.');
  end if;
  l.note := private.trim(input ->> 'note');
  if char_length(l.note) > 400 then
    perform private.fail('bad_input', 'Keep the few lines under 400 characters.');
  end if;
  l.boundaries := case when jsonb_typeof(input -> 'boundaries') = 'array' then
    array(select b from (select left(private.trim(e #>> '{}'), 60) as b, o
                         from jsonb_array_elements(input -> 'boundaries') with ordinality as u(e, o)) t
          where b <> '' order by o limit 12)
    else '{}' end;
  if not private.intimate_offered()
     and exists (select 1 from unnest(l.boundaries) b
                 where lower(b) in ('massage only', 'clothed', 'nude is fine', 'tantra practice, not sex')) then
    perform private.fail('bad_input', 'This app does not offer that boundary. Leave out Massage only, Clothed, Nude is fine and Tantra practice, not sex.');
  end if;
  if 'clothed' = any (array(select lower(b) from unnest(l.boundaries) b))
     and 'nude is fine' = any (array(select lower(b) from unnest(l.boundaries) b)) then
    perform private.fail('bad_input', 'Choose "Clothed" or "Nude is fine", not both: they clash.');
  end if;
  l.timing := private.validate_when(input -> 'when');
  if 'couples' = any (l.meet) and jsonb_typeof(input -> 'couple_mix') = 'array'
     and jsonb_array_length(input -> 'couple_mix') > 0 then
    l.couple_mix := private.enum_list(input -> 'couple_mix', array['woman_man', 'two_women', 'two_men'], 'couple_mix');
  end if;
  if 'in_person' = any (l.places) then
    v := left(private.trim(input ->> 'city'), 80);
    if v = '' then perform private.fail('bad_input', 'Meeting in person needs a city.'); end if;
    l.city := v;
    if jsonb_typeof(input -> 'radius_km') = 'number' then
      l.radius_km := greatest(1, least(500, round((input ->> 'radius_km')::numeric)));
    end if;
  end if;
  if 'other_vr' = any (l.places) then
    v := left(private.trim(input ->> 'other_vr'), 80);
    if v = '' then perform private.fail('bad_input', 'Name the other VR world.'); end if;
    l.other_vr := v;
  end if;
  if 'game' = any (l.places) then
    v := left(private.trim(input ->> 'game'), 100);
    if v = '' then perform private.fail('bad_input', 'Say which game, and which server or world.'); end if;
    l.game := v;
  end if;
  return l;
end
$function$
;
revoke all on function private.validate_listing(input jsonb, hh households, kept text[]) from public, anon, authenticated, service_role;
grant execute on function private.validate_listing(input jsonb, hh households, kept text[]) to public;

-- private.validate_reason
create or replace function private.validate_reason(reason text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare
  r text := private.trim(reason);
  n integer := char_length(private.trim(reason));
begin
  if n = 0 then
    perform private.fail('reason_required', 'A like needs a reason: say in your own words why you are liking.');
  end if;
  if n < 20 then
    perform private.fail('reason_too_short', 'Give a bit more: the reason needs at least 20 characters (it has ' || n || ').');
  end if;
  if n > 280 then
    perform private.fail('reason_too_long', 'Keep it shorter: the reason can have at most 280 characters (it has ' || n || ').');
  end if;
  return r;
end
$function$
;

-- public.accept_invite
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
  if private.household_of(a.person_id) is not null then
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

-- public.answer_knock -> answer_like
drop function public.answer_knock(p_knock_id text, p_answer text, p_key text);
create function public.answer_like(p_like_id text, p_answer text, p_key text DEFAULT NULL::text)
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
revoke all on function public.answer_like(p_like_id text, p_answer text, p_key text) from public, anon, authenticated, service_role;
grant execute on function public.answer_like(p_like_id text, p_answer text, p_key text) to service_role, anon, authenticated;

-- public.assistant_view
create or replace function public.assistant_view(p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor;
  permission public.mandates;
  hh text;
begin
  if p_key is null or p_key = '' then perform private.fail('bad_key', 'No assistant key.'); end if;
  perform private.refresh_examples();
  perform private.settle();
  a := private.actor(p_key);
  hh := private.household_of(a.person_id);
  select * into permission from public.mandates m where m.person_id = a.person_id;
  return jsonb_build_object('person_id', a.person_id,
    'state', private.tag_aware_view(a.person_id,
      coalesce(permission.browse, false) and not private.is_held(hh),
      coalesce(permission.post_listings, false)));
end
$function$
;

-- public.block_household
create or replace function public.block_household(p_household_id text, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  name text := (select h.display_name from public.households h where h.id = p_household_id);
begin
  perform private.require_may(a, 'browse', 'block profiles');
  me := private.mine(a.person_id);
  if name is null or not private.knows_household(me.household_id, p_household_id) then
    perform private.fail('not_found', 'There is no such profile.');
  end if;
  insert into public.blocks (household_id, blocked_household_id, blocked_by, via)
  values (me.household_id, p_household_id, me.id, a.door)
  on conflict (household_id, blocked_household_id) do update
    set blocked_by = excluded.blocked_by, via = excluded.via, created_at = now();
  update public.conversations set closed_at = now()
  where household_a = least(me.household_id, p_household_id)
    and household_b = greatest(me.household_id, p_household_id) and closed_at is null;
  update public.likes set status = 'withdrawn', script = null
  where status = 'waiting'
    and ((from_household_id = me.household_id and to_household_id = p_household_id)
      or (to_household_id = me.household_id and from_household_id = p_household_id));
  perform private.log(me.household_id, me.id, a.door, me.name || ' blocked ' || name || '.');
  return jsonb_build_object('ok', true);
end
$function$
;

-- public.edit_light -> edit_listing
drop function public.edit_light(p_light_id text, p_light jsonb, p_key text);
create function public.edit_listing(p_listing_id text, p_listing jsonb, p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  hh public.households;
  l public.listings;
  n public.listings;
begin
  perform private.require_may(a, 'post_listings', 'change listings');
  me := private.mine(a.person_id);
  select * into hh from public.households where id = me.household_id;
  l := private.own_listing(hh.id, p_listing_id);
  n := private.validate_listing(p_listing, hh, l.open_to);
  update public.listings set
    meet = n.meet, couple_mix = n.couple_mix, open_to = n.open_to, places = n.places,
    city = n.city, radius_km = n.radius_km, other_vr = n.other_vr, game = n.game,
    headline = n.headline, note = n.note, boundaries = n.boundaries, timing = n.timing,
    written_by = me.id, posted_via = a.door, last_confirmed_at = now()
  where id = l.id
  returning * into l;
  perform private.log(hh.id, me.id, a.door, me.name || ' changed a listing: ' || l.headline || '.');
  return private.listing_json(l);
end
$function$
;
revoke all on function public.edit_listing(p_listing_id text, p_listing jsonb, p_key text) from public, anon, authenticated, service_role;
grant execute on function public.edit_listing(p_listing_id text, p_listing jsonb, p_key text) to service_role, authenticated, anon;

-- public.finish_wizard
drop function public.finish_wizard(p_household jsonb, p_light jsonb, p_edit_light_id text);
create function public.finish_wizard(p_household jsonb DEFAULT NULL::jsonb, p_listing jsonb DEFAULT NULL::jsonb, p_edit_listing_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  select public.finish_wizard(p_household, p_listing, p_edit_listing_id, null::text)
$function$
;
revoke all on function public.finish_wizard(p_household jsonb, p_listing jsonb, p_edit_listing_id text) from public, anon, authenticated, service_role;
grant execute on function public.finish_wizard(p_household jsonb, p_listing jsonb, p_edit_listing_id text) to service_role, authenticated;

-- public.finish_wizard
drop function public.finish_wizard(p_household jsonb, p_light jsonb, p_edit_light_id text, p_key text);
create function public.finish_wizard(p_household jsonb, p_listing jsonb, p_edit_listing_id text, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(p_key);
  hh text;
begin
  perform private.settle();
  -- Serialize first-profile attempts for the same account before deciding whether it exists.
  perform pg_advisory_xact_lock(hashtext('cherishly:first-profile:' || a.person_id));
  hh := private.household_of(a.person_id);
  if hh is not null or p_edit_listing_id is not null then
    perform private.require_may(a, 'post_listings', 'create profiles');
  end if;
  if hh is null then
    if p_household is null or jsonb_typeof(p_household) <> 'object' then
      perform private.fail('no_household', 'Give account details for the first profile.');
    end if;
    hh := case when a.door = 'assistant'
      then private.setup_household_assistant(a, p_household)
      else private.setup_household(a, p_household) end;
    perform private.set_household_words(hh, p_household);
    if p_edit_listing_id is null then
      return private.create_listing_for(a, p_listing);
    end if;
  elsif p_edit_listing_id is not null and jsonb_typeof(p_household) = 'object' then
    perform private.update_household(a, p_household);
  end if;
  if p_edit_listing_id is not null then
    return public.edit_listing(p_edit_listing_id, p_listing, p_key);
  end if;
  return public.create_listing(p_listing, p_key);
end
$function$
;
revoke all on function public.finish_wizard(p_household jsonb, p_listing jsonb, p_edit_listing_id text, p_key text) from public, anon, authenticated, service_role;
grant execute on function public.finish_wizard(p_household jsonb, p_listing jsonb, p_edit_listing_id text, p_key text) to service_role, anon, authenticated;

-- public.inactivate_odp_profile
create or replace function public.inactivate_odp_profile(p_household_id text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not exists (select 1 from public.odp_profile_links where household_id = p_household_id) then
    raise exception 'No Open Dating link for this profile';
  end if;
  update public.odp_profile_links set active = false, last_seen_at = now()
    where household_id = p_household_id;
  update public.listings set status = 'off', headline = 'Removed profile', note = '',
    meet = '{"Another word"}', couple_mix = '{}', open_to = '{}', places = '{}',
    city = null, radius_km = null, other_vr = null, game = null, boundaries = '{}',
    timing = '{"kind":"open"}'::jsonb where household_id = p_household_id;
  update public.households set display_name = 'Removed profile', about = '',
    home_base = null, picture = '', picture_kind = 'none' where id = p_household_id;
  update public.people set name = 'Member', age = 0, genders = '{"Another word"}',
    pronouns = null, orientation = null, boundaries = '{}', interests = '{}'
    where household_id = p_household_id;
  delete from public.odp_sample_media where household_id = p_household_id;
end
$function$
;

-- public.intimate_space_assistant_user
create or replace function public.intimate_space_assistant_user(p_key text, p_needs_browse boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a private.actor;
begin
  if p_key is null or p_key = '' or length(p_key) > 200 then
    perform private.fail('bad_key', 'An assistant key is required.');
  end if;
  a := private.actor(p_key);
  perform private.require_may(a, 'post_listings', 'manage intimate tag settings');
  if p_needs_browse then
    perform private.require_may(a, 'browse', 'read matching profiles');
  end if;
  if not private.intimate_space_adult(a.user_id) then
    perform private.fail('not_permitted', 'A confirmed adult account is required.');
  end if;
  return a.user_id;
end
$function$
;

-- public.my_intimate_tags
create or replace function public.my_intimate_tags(p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(p_key);
  saved private.person_intimate_tags;
begin
  perform private.require_may(a, 'post_listings', 'read intimate tag settings');
  select * into saved from private.person_intimate_tags where user_id = a.user_id;
  return jsonb_build_object('tags', coalesce(saved.tags, '{}'),
    'show', coalesce(saved.show, false), 'visibility', coalesce(saved.visibility, 'nobody'));
end
$function$
;

-- public.prepare_assistant_home_operation
create or replace function public.prepare_assistant_home_operation(p_key text, p_operation text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(p_key);
  ac public.accounts;
  u auth.users;
begin
  if p_operation is null or not (p_operation = any (array[
    'create-profile', 'list-media', 'add-picture', 'add-video', 'remove-media',
    'reorder-media', 'change-picture-kind', 'home-settings', 'set-backup', 'download-profile'
  ])) then
    perform private.fail('bad_input', 'That profile home operation is not available.');
  end if;
  -- The first profile is made before any household or mandate can exist, so the person's own key
  -- may make it; everything else at the home needs the mandate.
  if p_operation <> 'create-profile' then
    perform private.require_may(a, 'post_listings', 'manage the profile home');
  end if;
  select * into ac from public.accounts x where x.user_id = a.user_id;
  select * into u from auth.users x where x.id = a.user_id;
  if ac.user_id is null or ac.age < 18 or ac.adult_confirmed_at is null or ac.consent_at is null
     or u.id is null or u.email is null or u.email_confirmed_at is null then
    perform private.fail('not_permitted', 'A confirmed adult Cherishly account is required.');
  end if;
  insert into private.assistant_home_audit(user_id, person_id, operation, outcome)
  values (a.user_id, a.person_id, p_operation, 'started');
  return jsonb_build_object(
    'user_id', a.user_id, 'person_id', a.person_id, 'email', u.email,
    'email_confirmed_at', u.email_confirmed_at
  );
end
$function$
;

-- public.prepare_assistant_tag_write
create or replace function public.prepare_assistant_tag_write(p_key text, p_profile_id text, p_people jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(p_key);
  me public.people := private.mine(a.person_id);
  link public.odp_profile_links;
  managed_did text;
  changes jsonb := '[]';
  requested jsonb;
  target public.people;
  member_key text;
begin
  perform private.require_may(a, 'post_listings', 'change profile tags');
  if p_key is null or p_key = '' then perform private.fail('bad_key', 'No assistant key.'); end if;
  select * into link from public.odp_profile_links where household_id = me.household_id and active;
  select did into managed_did from public.odp_managed_accounts where user_id = a.user_id;
  if link.did is null or link.author_user_id is distinct from a.user_id
      or link.did is distinct from managed_did then
    perform private.fail('portable_edit_required', 'Edit these interests in the Cherishly app using the profile owner’s sign-in.');
  end if;
  if p_profile_id is not null and not exists(select 1 from public.listings l
     where l.household_id = me.household_id and l.id = p_profile_id and l.retired_at is null) then
    perform private.fail('no_listing', 'That profile is not in your person’s account.');
  end if;
  if jsonb_typeof(p_people) is distinct from 'array' then
    perform private.fail('bad_tags', 'Give a list of members to edit.');
  end if;
  if jsonb_array_length(p_people) not between 1 and 6
     or jsonb_array_length(p_people) <> (select count(distinct v.value ->> 'person_id') from jsonb_array_elements(p_people) v(value)) then
    perform private.fail('bad_tags', 'Give each member and their choices once.');
  end if;
  for requested in select * from jsonb_array_elements(p_people) loop
    if not (requested ? 'tags' or requested ? 'interests') then
      perform private.fail('bad_tags', 'Give the tags or interests you want to change.');
    end if;
    select * into target from public.people
      where id = requested ->> 'person_id' and household_id = me.household_id
        and (id = me.id or not joined);
    if not found then perform private.fail('not_permitted', 'That person edits their own choices.'); end if;
    select m.member_key into member_key from public.odp_member_links m
      where m.person_id = target.id and m.household_id = me.household_id;
    if member_key is null then
      perform private.fail('portable_edit_required', 'Open the profile in Cherishly to reconnect this person’s choices.');
    end if;
    changes := changes || jsonb_build_array(jsonb_build_object('memberKey', member_key,
      'interests', private.validate_public_tags(requested, target),
      'previous', coalesce((select array_agg(c.label) from private.profile_tag_catalogue c
        where c.id = any(target.tags)), '{}') || target.interests));
  end loop;
  return jsonb_build_object('user_id', a.user_id, 'did', link.did, 'profile_uri', link.profile_uri,
    'changes', changes);
end
$function$
;

-- public.project_odp_home_profile
create or replace function public.project_odp_home_profile(p_origin text, p_run uuid, p_profile_id uuid, p_did text, p_result text, p_projection jsonb DEFAULT NULL::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  previous public.odp_profile_links;
  household public.households;
  listing public.listings;
  person public.people;
  member jsonb;
  position integer := 0;
  owner_space text := 'at://' || p_did || '/space/com.opendatingprotocol.datingSpace/profile';
  listing_uri text := owner_space || '/' || p_did || '/com.opendatingprotocol.listing/' ||
    (p_projection->>'listingKey');
begin
  perform 1 from private.odp_home_sync
    where origin = p_origin and run_id = p_run and lease_until > now() for update;
  if not found then raise exception 'Open Dating home lease changed'; end if;
  update private.odp_home_profiles set checked_at = now(), checked_run = p_run
    where origin = p_origin and profile_id = p_profile_id and did = p_did;
  if not found then return; end if;
  if p_result = 'retry' then return; end if;

  perform pg_advisory_xact_lock(hashtext('odp-import:' || p_did));
  select * into previous from public.odp_profile_links where did = p_did for update;
  if p_result = 'unavailable' then
    if previous.source_home = p_origin and previous.source_profile_id = p_profile_id then
      perform public.inactivate_odp_profile(previous.household_id);
      update public.odp_profile_links set cover_revision = null, cover_kind = null where household_id = previous.household_id;
    end if;
    return;
  end if;
  if p_result <> 'read' or p_projection is null or listing_uri is null or
      (p_projection->>'listingKey') !~ '^[a-z2-7]{13}$' then
    raise exception 'Invalid Open Dating profile projection';
  end if;
  if previous.household_id is not null and (previous.source_home is null or
      (previous.active and previous.last_seen_at > now() - interval '30 minutes' and
        (previous.source_home, previous.source_profile_id) is distinct from (p_origin, p_profile_id))) then
    return;
  end if;

  household := jsonb_populate_record(null::public.households, p_projection->'household');
  household.id := coalesce(previous.household_id, 'hh_odp_' || gen_random_uuid());
  listing := jsonb_populate_record(null::public.listings, p_projection->'listing');
  insert into public.households(id, kind, display_name, about, home_base, example)
    values (household.id, household.kind, household.display_name, household.about, household.home_base, household.example)
    on conflict (id) do update set kind = excluded.kind, display_name = excluded.display_name,
      about = excluded.about, home_base = excluded.home_base, example = excluded.example;

  -- Imported roster members have no Cherishly contacts, accounts or prior likes. Stable member
  -- keys retain IDs when a new version changes the order or any visible field.
  for member in select value from jsonb_array_elements(p_projection->'people') loop
    person := jsonb_populate_record(null::public.people, member);
    select person_id into person.id from public.odp_member_links
      where household_id = household.id and member_key = member->>'memberKey';
    person.id := coalesce(person.id, 'p_odp_' || gen_random_uuid());
    insert into public.people(id, household_id, position, name, age, genders, pronouns, orientation, boundaries, interests)
      values(person.id, household.id, position, person.name, person.age, person.genders, person.pronouns,
        person.orientation, person.boundaries, person.interests)
      on conflict (id) do update set position = excluded.position, name = excluded.name,
        age = excluded.age, genders = excluded.genders, pronouns = excluded.pronouns,
        orientation = excluded.orientation, boundaries = excluded.boundaries, interests = excluded.interests;
    insert into public.odp_member_links(person_id, household_id, member_key)
      values (person.id, household.id, member->>'memberKey') on conflict do nothing;
    position := position + 1;
  end loop;
  delete from public.people p where p.household_id = household.id and not p.joined
    and not exists (select 1 from public.odp_member_links m, jsonb_array_elements(p_projection->'people') item
      where m.person_id = p.id and m.member_key = item->>'memberKey');

  insert into public.listings as l(id, household_id, meet, couple_mix, open_to, places, city, radius_km,
      other_vr, game, headline, note, boundaries, timing, status, posted_via)
    values ('li_odp_' || gen_random_uuid(), household.id, listing.meet, listing.couple_mix, listing.open_to,
      listing.places, listing.city, listing.radius_km, listing.other_vr, listing.game, listing.headline,
      listing.note, listing.boundaries, listing.timing, 'on', 'person')
    on conflict (household_id) where retired_at is null do update set meet = excluded.meet,
      couple_mix = excluded.couple_mix, open_to = excluded.open_to, places = excluded.places,
      city = excluded.city, radius_km = excluded.radius_km, other_vr = excluded.other_vr, game = excluded.game,
      headline = excluded.headline, note = excluded.note, boundaries = excluded.boundaries,
      timing = excluded.timing, status = 'on';

  insert into public.odp_profile_links(household_id, did, profile_uri, listing_uri, space_uri,
      source_home, source_profile_id, cover_revision, cover_kind, active)
    values (household.id, p_did, owner_space || '/' || p_did || '/com.opendatingprotocol.profile/self',
      listing_uri, owner_space, p_origin, p_profile_id, p_projection->>'coverRevision', p_projection->>'coverKind', true)
    on conflict (household_id) do update set listing_uri = excluded.listing_uri, source_home = excluded.source_home,
      source_profile_id = excluded.source_profile_id, cover_revision = excluded.cover_revision,
      cover_kind = excluded.cover_kind, active = true, last_seen_at = now();
end
$function$
;

-- public.register_odp_sample
create or replace function public.register_odp_sample(p_ordinal integer, p_listing_rkey text, p_space_uri text DEFAULT 'at://did:plc:d3dxmnets3bsqzyrkuja6alw/space/com.opendatingprotocol.datingSpace/main'::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  suffix text;
  hh text;
  listing text;
  source_did text;
begin
  if p_ordinal is null or p_ordinal not between 1 and 10 then
    raise exception 'A fictional sample has an ordinal from 1 to 10';
  end if;
  if p_listing_rkey is null or p_listing_rkey !~ '^[a-z2-7]{13}$' then
    raise exception 'A fictional sample needs the record key of its Space listing';
  end if;
  if p_space_uri is null or p_space_uri !~ '^at://did:[a-z0-9]+:[^/]+/space/com\.opendatingprotocol\.datingSpace/[^/]+$' then
    raise exception 'A fictional sample needs the canonical dating Space URI';
  end if;
  suffix := lpad(p_ordinal::text, 2, '0');
  hh := 'hh_odp_sample_' || suffix;
  listing := 'li_odp_sample_' || suffix;
  source_did := 'did:web:demo-' || suffix || '.pds.opendatingprotocol.com';

  insert into public.households(id, kind, display_name, about, picture, picture_kind,
                                verified, example, example_reply)
    values (hh, 'single', 'Fictional sample ' || suffix, '', '', 'none', false, true, null)
    on conflict (id) do nothing;
  if not exists (select 1 from public.households h
                 where h.id = hh and h.example and not h.verified and h.example_reply is null) then
    raise exception 'Fictional sample profile conflicts with an existing account';
  end if;

  -- One placeholder person so the profile is a complete row before the projector reads the Space
  -- roster. It is unjoined, so reconcileMembers replaces it with the owner-held members.
  insert into public.people(id, household_id, position, name, age, genders, joined, verified)
    values ('p_odp_sample_' || suffix, hh, 0, 'Member', 0, array['Another word']::text[], false, false)
    on conflict (id) do nothing;

  insert into public.listings(id, household_id, meet, open_to, places, headline, timing, status, posted_via)
    values (listing, hh, array['Another word']::text[], array['social']::text[], array['vrchat']::text[],
      'Fictional sample', '{"kind":"open"}'::jsonb, 'off', 'person')
    on conflict (id) do nothing;
  if not exists (select 1 from public.listings l where l.id = listing and l.household_id = hh) then
    raise exception 'Fictional sample listing conflicts with an existing listing';
  end if;

  insert into public.odp_profile_links(household_id, did, profile_uri, listing_uri, author_user_id, active)
    values (hh, source_did,
      p_space_uri || '/' || source_did || '/com.opendatingprotocol.profile/self',
      p_space_uri || '/' || source_did || '/com.opendatingprotocol.listing/' || p_listing_rkey,
      null, false)
    on conflict (household_id) do nothing;
  if not exists (select 1 from public.odp_profile_links l where l.household_id = hh
      and l.did = source_did
      and l.listing_uri = p_space_uri || '/' || source_did || '/com.opendatingprotocol.listing/' || p_listing_rkey) then
    raise exception 'Fictional sample Space link conflicts with an existing link';
  end if;

  insert into public.odp_sample_sources(ordinal, household_id, did) values (p_ordinal, hh, source_did)
    on conflict (ordinal) do nothing;
  if not exists (select 1 from public.odp_sample_sources s
      where s.ordinal = p_ordinal and s.household_id = hh and s.did = source_did) then
    raise exception 'Fictional sample identity conflicts with an existing sample';
  end if;
end
$function$
;

-- public.save_intimate_tags
create or replace function public.save_intimate_tags(p_settings jsonb, p_key text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(p_key);
  requested text[];
begin
  perform private.require_may(a, 'post_listings', 'change intimate tag settings');
  requested := private.validate_intimate_tags(p_settings);
  insert into private.person_intimate_tags(user_id, tags, show, visibility)
  values (a.user_id, requested, (p_settings ->> 'show')::boolean, p_settings ->> 'visibility')
  on conflict (user_id) do update set tags = excluded.tags, show = excluded.show, visibility = excluded.visibility;
end
$function$
;

-- public.send_knock -> send_like
drop function public.send_knock(p_light_id text, p_reason text, p_key text, p_kind text);
create function public.send_like(p_listing_id text, p_reason text, p_key text DEFAULT NULL::text, p_kind text DEFAULT NULL::text)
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
revoke all on function public.send_like(p_listing_id text, p_reason text, p_key text, p_kind text) from public, anon, authenticated, service_role;
grant execute on function public.send_like(p_listing_id text, p_reason text, p_key text, p_kind text) to public, service_role, anon, authenticated;

-- public.send_message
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

-- public.set_mandate
drop function public.set_mandate(p_may jsonb, p_knocks_per_day numeric);
create function public.set_mandate(p_may jsonb DEFAULT NULL::jsonb, p_likes_per_day numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  flag text;
begin
  insert into public.mandates (person_id) values (me.id) on conflict (person_id) do nothing;
  if jsonb_typeof(p_may) = 'object' then
    foreach flag in array array['browse', 'post_listings', 'send_likes', 'answer_likes', 'chat', 'say_yes'] loop
      continue when jsonb_typeof(p_may -> flag) is distinct from 'boolean';
      execute format('update public.mandates set %I = $1 where person_id = $2', flag)
        using (p_may ->> flag)::boolean, me.id;
    end loop;
  end if;
  if p_likes_per_day is not null then
    update public.mandates set likes_per_day = greatest(0, least(50, round(p_likes_per_day)))
    where person_id = me.id;
  end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' changed what their assistant may do.');
  return private.mandate_of(me.id);
end
$function$
;
revoke all on function public.set_mandate(p_may jsonb, p_likes_per_day numeric) from public, anon, authenticated, service_role;
grant execute on function public.set_mandate(p_may jsonb, p_likes_per_day numeric) to service_role, authenticated;

-- public.street_view -> browse_view
drop function public.street_view();
create function public.browse_view()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare viewer text;
begin
  perform private.settle();
  viewer := private.my_person();
  return jsonb_build_object(
    'state', private.view_for(viewer), 'me', public.my_account(),
    'odp_links', private.odp_links_for_viewer(viewer),
    'odp_member_keys', private.odp_member_keys_for_viewer(viewer),
    'odp_sample_ids', private.odp_sample_ids()
  );
end
$function$
;
revoke all on function public.browse_view() from public, anon, authenticated, service_role;
grant execute on function public.browse_view() to service_role, anon, authenticated;

-- public.turn_back_on
drop function public.turn_back_on(p_light_id text, p_key text);
create function public.turn_back_on(p_listing_id text, p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select private.listing_switch(p_key, p_listing_id, 'on')
$function$
;
revoke all on function public.turn_back_on(p_listing_id text, p_key text) from public, anon, authenticated, service_role;
grant execute on function public.turn_back_on(p_listing_id text, p_key text) to service_role, authenticated, anon;

-- public.turn_off_light -> remove_listing
drop function public.turn_off_light(p_light_id text, p_key text);
create function public.remove_listing(p_listing_id text, p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select private.listing_switch(p_key, p_listing_id, 'off')
$function$
;
revoke all on function public.remove_listing(p_listing_id text, p_key text) from public, anon, authenticated, service_role;
grant execute on function public.remove_listing(p_listing_id text, p_key text) to service_role, anon, authenticated;

-- public.turn_on_light -> create_listing
drop function public.turn_on_light(p_light jsonb, p_key text);
create function public.create_listing(p_listing jsonb, p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(p_key);
begin
  perform private.require_may(a, 'post_listings', 'turn on listings');
  return private.create_listing_for(a, p_listing);
end
$function$
;
revoke all on function public.create_listing(p_listing jsonb, p_key text) from public, anon, authenticated, service_role;
grant execute on function public.create_listing(p_listing jsonb, p_key text) to service_role, anon, authenticated;

-- public.update_partner
create or replace function public.update_partner(p_person_id text, p_name text DEFAULT NULL::text, p_age jsonb DEFAULT NULL::jsonb, p_genders jsonb DEFAULT NULL::jsonb, p_gender text DEFAULT NULL::text, p_gender_word text DEFAULT NULL::text, p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  p public.people;
  v text;
begin
  perform private.require_may(a, 'post_listings', 'change a profile');
  me := private.mine(a.person_id);
  select * into p from public.people where id = p_person_id and household_id = me.household_id;
  if not found then perform private.fail('not_found', 'There is no such person on your account.'); end if;
  if p.joined and p.id <> me.id then
    perform private.fail('has_login', p.name || ' has a login of their own and changes this themselves.');
  end if;
  if p_name is not null and p.id <> me.id then
    v := left(private.trim(p_name), 40);
    if v = '' then perform private.fail('bad_input', 'Every partner needs a name.'); end if;
    update public.people set name = v where id = p.id;
  end if;
  if p_age is not null and p.id <> me.id then
    update public.people set age = private.partner_age(p_age) where id = p.id;
  end if;
  if p_genders is not null then
    update public.people set genders = private.clean_genders(p_genders) where id = p.id;
  elsif p_gender is not null then
    update public.people set genders = private.genders_legacy(p_gender, p_gender_word) where id = p.id;
  end if;
  perform private.refresh_household(me.household_id);
  perform private.log(me.household_id, me.id, a.door, me.name || ' changed the account.');
  return jsonb_build_object('ok', true);
end
$function$
;

-- public.update_profile
create or replace function public.update_profile(p_genders jsonb DEFAULT NULL::jsonb, p_gender text DEFAULT NULL::text, p_gender_word text DEFAULT NULL::text, p_about text DEFAULT NULL::text, p_home_base text DEFAULT NULL::text, p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  v text;
begin
  perform private.require_may(a, 'post_listings', 'change a profile');
  me := private.mine(a.person_id);
  if p_genders is not null then
    update public.people set genders = private.clean_genders(p_genders) where id = me.id;
  elsif p_gender is not null then
    update public.people set genders = private.genders_legacy(p_gender, p_gender_word) where id = me.id;
  end if;
  if p_about is not null then
    v := private.trim(p_about);
    if char_length(v) > 600 then perform private.fail('bad_input', 'Keep "about you" under 600 characters.'); end if;
    update public.households set about = v where id = me.household_id;
  end if;
  if p_home_base is not null then
    v := left(private.trim(p_home_base), 60);
    update public.households set home_base = nullif(v, '') where id = me.household_id;
  end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' changed the account.');
  return jsonb_build_object('ok', true);
end
$function$
;

-- public.withdraw_knock -> withdraw_like
drop function public.withdraw_knock(p_knock_id text, p_key text);
create function public.withdraw_like(p_like_id text, p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor;
  me public.people;
  k public.likes;
begin
  perform private.settle();
  a := private.actor(p_key);
  perform private.require_may(a, 'send_likes', 'withdraw likes');
  me := private.mine(a.person_id);
  select * into k from public.likes where id = p_like_id and from_household_id = me.household_id for update;
  if not found then perform private.fail('not_found', 'There is no like of yours with that id.'); end if;
  if k.status <> 'waiting' then perform private.fail('not_waiting', 'Only a waiting like can be withdrawn.'); end if;
  update public.likes set status = 'withdrawn', script = null where id = k.id returning * into k;
  perform private.log(me.household_id, me.id, a.door, 'Withdrew a like.');
  return private.like_json(k);
end
$function$
;
revoke all on function public.withdraw_like(p_like_id text, p_key text) from public, anon, authenticated, service_role;
grant execute on function public.withdraw_like(p_like_id text, p_key text) to service_role, authenticated, anon;

CREATE TRIGGER like_inserted AFTER INSERT ON public.likes FOR EACH ROW EXECUTE FUNCTION private.on_like_insert();
CREATE TRIGGER like_opened AFTER UPDATE OF status ON public.likes FOR EACH ROW WHEN (((old.status <> 'matched'::text) AND (new.status = 'matched'::text))) EXECUTE FUNCTION private.on_like_opened();
CREATE TRIGGER reject_odp_remote_like BEFORE INSERT ON public.likes FOR EACH ROW EXECUTE FUNCTION private.reject_odp_remote_like();
CREATE TRIGGER reject_odp_sample_like BEFORE INSERT ON public.likes FOR EACH ROW EXECUTE FUNCTION private.reject_odp_sample_like();

create policy listings_read on public.listings as permissive for select to anon, authenticated using (private.sees_listing(( SELECT private.my_person() AS my_person), id));
create policy likes_read on public.likes as permissive for select to authenticated using ((((( SELECT private.my_household() AS my_household) = from_household_id) OR (( SELECT private.my_household() AS my_household) = to_household_id)) AND (NOT private.blocked_between(from_household_id, to_household_id))));

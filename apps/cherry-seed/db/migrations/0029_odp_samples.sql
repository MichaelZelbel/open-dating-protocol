-- Fictional sample profiles that are real Space records (2026-11-16).
--
-- Browse is never empty, but nothing in it pretends to be a person who is not there. The ten
-- samples are operator-held did:web accounts in the same dating Space as every member
-- (did:web:demo-01.pds.opendatingprotocol.com to did:web:demo-10...), each with the normal
-- canonical Space profile and listing URIs. Cherishly holds no sample profile text of its own:
-- the Edge projector (supabase/functions/odp-bind) reads the owner-held records like any other
-- member's, and a sample that stops reading is purged and hidden exactly like a member's.
--
-- public.odp_sample_sources is the server-side allowlist, and it is exact: the ordinal and the
-- DID are bound to each other by a check constraint, so no other DID can ever be shown as a
-- sample, and there can never be more than ten.
--
-- The twelve scripted Supabase-only examples are retired from Browse by the same change. Their
-- rows, likes, chats and messages stay exactly as they are, so old conversations still read; only
-- their listings go off, and the hourly refresh no longer brings them back.

create table public.odp_sample_sources (
  ordinal smallint primary key check (ordinal between 1 and 10),
  household_id text not null unique references public.odp_profile_links(household_id) on delete cascade,
  did text not null unique,
  registered_at timestamptz not null default now(),
  check (did = 'did:web:demo-' || lpad(ordinal::text, 2, '0') || '.pds.opendatingprotocol.com')
);
alter table public.odp_sample_sources enable row level security;
revoke all on public.odp_sample_sources from public, anon, authenticated;

-- Called by the release importer once the owner-held Space records exist. The placeholder stays
-- hidden (the link is inactive) until the Edge projector has actually read that Space profile and
-- listing, so a registered sample with no readable source never reaches Browse.
create function public.register_odp_sample(
  p_ordinal integer,
  p_listing_rkey text,
  p_space_uri text default 'at://did:plc:d3dxmnets3bsqzyrkuja6alw/space/com.opendatingprotocol.datingSpace/main'
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  suffix text;
  hh text;
  light text;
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
  light := 'li_odp_sample_' || suffix;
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

  insert into public.lights(id, household_id, meet, open_to, places, headline, timing, status, posted_via)
    values (light, hh, array['Another word']::text[], array['social']::text[], array['vrchat']::text[],
      'Fictional sample', '{"kind":"open"}'::jsonb, 'off', 'person')
    on conflict (id) do nothing;
  if not exists (select 1 from public.lights l where l.id = light and l.household_id = hh) then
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
$$;
revoke all on function public.register_odp_sample(integer, text, text) from public, anon, authenticated;
grant execute on function public.register_odp_sample(integer, text, text) to service_role;

-- Pulling one sample: it leaves the allowlist and the purge clears its copied fields, the same
-- path a departed member's profile takes. The stable IDs stay, so nothing that pointed at it breaks.
create function public.retire_odp_sample(p_ordinal integer) returns void
language plpgsql security definer set search_path = '' as $$
declare hh text;
begin
  select household_id into hh from public.odp_sample_sources where ordinal = p_ordinal;
  if hh is null then raise exception 'No fictional sample with that ordinal'; end if;
  delete from public.odp_sample_sources where ordinal = p_ordinal;
  perform public.inactivate_odp_profile(hh);
end
$$;
revoke all on function public.retire_odp_sample(integer) from public, anon, authenticated;
grant execute on function public.retire_odp_sample(integer) to service_role;

-- A fictional profile is live only while it is on the allowlist and its owner-held Space source
-- reads active. A real member's visibility rules are unchanged.
create or replace function private.odp_sample_live(hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.odp_sample_sources s
                 join public.odp_profile_links x
                   on x.household_id = s.household_id and x.did = s.did and x.active
                 where s.household_id = hh)
$$;
revoke all on function private.odp_sample_live(text) from public;

create or replace function private.is_live(l public.lights) returns boolean
language sql stable security definer set search_path = '' as $$
  select l.status = 'on' and l.retired_at is null and not private.is_expired(l)
     and private.odp_profile_active(l.household_id)
     and (not coalesce((select h.example from public.households h where h.id = l.household_id), false)
          or private.odp_sample_live(l.household_id))
$$;

-- A live fictional sample is a public preview: everyone sees it, signed in or out, with no
-- matching. Blocking it still hides it, so the one safety action a visitor has keeps working.
create or replace function private.light_visible(viewer text, l public.lights) returns boolean
language plpgsql stable security definer set search_path = '' as $$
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
$$;

-- Which profiles in the state are the fictional samples. Public metadata, but only after the
-- owner-held Space source has been projected active.
create function private.odp_sample_ids() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(s.household_id order by s.ordinal), '[]'::jsonb)
  from public.odp_sample_sources s
  join public.odp_profile_links x on x.household_id = s.household_id and x.did = s.did
  where x.active
$$;
revoke all on function private.odp_sample_ids() from public;

create or replace function public.street_view() returns jsonb
language plpgsql security definer set search_path = '' as $$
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
$$;

-- The old generated examples no longer replenish themselves and no longer reach Browse. Their
-- rows and their historical likes, chats and messages stay intact, so old conversations still
-- read and the two sides of an old like still see what it points at.
create or replace function private.seed_examples() returns void
language plpgsql security definer set search_path = '' as $$ begin return; end $$;

create or replace function private.refresh_examples() returns void
language plpgsql security definer set search_path = '' as $$ begin return; end $$;

update public.lights set status = 'off'
where status = 'on'
  and household_id in (select h.id from public.households h where h.example)
  and not exists (select 1 from public.odp_sample_sources s where s.household_id = lights.household_id);

-- A forged RPC cannot make a like, a match or a message to a fictional sample. No person is
-- behind one, so nothing it could receive may exist at all.
create function private.reject_odp_sample_knock() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.odp_sample_sources s
             where s.household_id = new.to_household_id or s.household_id = new.from_household_id)
     or exists (select 1 from public.lights l
                join public.odp_sample_sources s on s.household_id = l.household_id
                where l.id = new.light_id) then
    raise exception 'Fictional sample profiles cannot receive likes';
  end if;
  return new;
end
$$;
create trigger reject_odp_sample_knock before insert on public.knocks
for each row execute function private.reject_odp_sample_knock();

create function private.reject_odp_sample_chat() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.odp_sample_sources s
             where s.household_id = new.household_a or s.household_id = new.household_b) then
    raise exception 'Fictional sample profiles cannot hold a chat';
  end if;
  return new;
end
$$;
create trigger reject_odp_sample_chat before insert on public.conversations
for each row execute function private.reject_odp_sample_chat();

create function private.reject_odp_sample_message() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.odp_sample_sources s where s.household_id = new.household_id)
     or exists (select 1 from public.conversations c
                join public.odp_sample_sources s
                  on s.household_id = c.household_a or s.household_id = c.household_b
                where c.id = new.conversation_id) then
    raise exception 'Fictional sample profiles cannot receive messages';
  end if;
  return new;
end
$$;
create trigger reject_odp_sample_message before insert on public.messages
for each row execute function private.reject_odp_sample_message();

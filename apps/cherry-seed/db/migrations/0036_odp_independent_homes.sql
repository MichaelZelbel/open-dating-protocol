-- A directory entry is untrusted discovery. Only a fresh, authorized read of the owner's
-- canonical Space may publish any content. Cursor and membership changes are scoped to a home.
alter table public.odp_profile_links add column source_home text, add column source_profile_id uuid,
  add check ((source_home is null) = (source_profile_id is null));
create unique index odp_profile_home_source on public.odp_profile_links(source_home, source_profile_id)
  where source_home is not null;

create table private.odp_home_sync (
  origin text primary key,
  cursor bigint not null default 0,
  run_id uuid,
  lease_until timestamptz not null default '-infinity'
);

create table private.odp_home_profiles (
  origin text references private.odp_home_sync(origin) not null,
  profile_id uuid not null,
  did text not null check (did ~ '^did:plc:[a-z2-7]{24}$'),
  checked_at timestamptz,
  checked_run uuid,
  primary key (origin, profile_id)
);
create index odp_home_profile_refresh on private.odp_home_profiles(origin, checked_at nulls first, profile_id);

create function public.claim_odp_home(p_origin text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare claimed uuid := gen_random_uuid(); prior bigint;
begin
  insert into private.odp_home_sync(origin) values (p_origin) on conflict do nothing;
  update private.odp_home_sync set run_id = claimed, lease_until = now() + interval '3 minutes'
    where origin = p_origin and lease_until <= now() returning cursor into prior;
  if found then return jsonb_build_object('run', claimed, 'cursor', prior); end if;
  return null;
end
$$;

create function public.finish_odp_home(p_origin text, p_run uuid) returns void
language sql security definer set search_path = '' as $$
  update private.odp_home_sync set run_id = null, lease_until = now()
    where origin = p_origin and run_id = p_run
$$;

-- Cold recovery can restore directory sequence numbers to an earlier point. A trusted operator
-- resets only the restored home, then normal feed replay rechecks every individual grant.
create function public.reset_odp_home(p_origin text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare household text;
begin
  update private.odp_home_sync set cursor = 0, run_id = null, lease_until = now() where origin = p_origin;
  if not found then return false; end if;
  delete from private.odp_home_profiles where origin = p_origin;
  for household in select household_id from public.odp_profile_links where source_home = p_origin for update loop
    perform public.inactivate_odp_profile(household);
    update public.odp_profile_links set cover_revision = null, cover_kind = null where household_id = household;
  end loop;
  return true;
end
$$;

create function public.note_odp_home_event(p_origin text, p_run uuid, p_seq bigint,
  p_profile_id uuid, p_did text) returns void
language plpgsql security definer set search_path = '' as $$
declare household text;
begin
  update private.odp_home_sync set cursor = p_seq
    where origin = p_origin and run_id = p_run and lease_until > now() and cursor < p_seq;
  if not found then raise exception 'Open Dating home lease or sequence changed'; end if;
  if p_did is null then
    delete from private.odp_home_profiles where origin = p_origin and profile_id = p_profile_id;
    select household_id into household from public.odp_profile_links
      where source_home = p_origin and source_profile_id = p_profile_id for update;
    if found then
      perform public.inactivate_odp_profile(household);
      update public.odp_profile_links set cover_revision = null, cover_kind = null where household_id = household;
    end if;
  else
    insert into private.odp_home_profiles(origin, profile_id, did)
      values (p_origin, p_profile_id, p_did)
      on conflict (origin, profile_id) do update set checked_at = null, checked_run = null
        where private.odp_home_profiles.did = excluded.did;
  end if;
end
$$;

create function public.odp_home_refresh(p_origin text, p_run uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(target)), '[]'::jsonb) from (
    select p.profile_id, p.did
      from private.odp_home_profiles p
      join private.odp_home_sync s using (origin)
      where p.origin = p_origin and s.run_id = p_run and s.lease_until > now()
        and p.checked_run is distinct from p_run
      order by p.checked_at nulls first, p.profile_id limit 32
  ) target
$$;

-- Refreshes one remote Browse card atomically. A malformed or unavailable record never
-- creates a local account, and a peer never replaces a locally authored profile.
create function public.project_odp_home_profile(p_origin text, p_run uuid, p_profile_id uuid,
  p_did text, p_result text, p_projection jsonb default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  previous public.odp_profile_links;
  household public.households;
  listing public.lights;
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
  listing := jsonb_populate_record(null::public.lights, p_projection->'listing');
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

  insert into public.lights as l(id, household_id, meet, couple_mix, open_to, places, city, radius_km,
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
$$;

-- Outages leave rows available for inspection until the normal freshness window expires.
-- Explicit directory revocation immediately clears the matching projection in its transaction.
create or replace function private.odp_profile_active(hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.odp_profile_links l where l.household_id = hh)
     or exists (select 1 from public.odp_profile_links l where l.household_id = hh and l.active
       and (l.source_home is null or l.last_seen_at > now() - interval '30 minutes'))
$$;

create or replace function private.is_live(l public.lights) returns boolean
language sql stable security definer set search_path = '' as $$
  select l.status = 'on' and l.retired_at is null and not private.is_expired(l)
     and private.odp_profile_active(l.household_id)
     and (not coalesce((select h.example from public.households h where h.id = l.household_id), false)
          or private.odp_sample_live(l.household_id)
          or exists (select 1 from public.odp_profile_links p
            where p.household_id = l.household_id and p.source_home is not null))
$$;

create or replace function private.odp_links_for_viewer(viewer text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'household_id', link.household_id, 'did', link.did, 'profile_uri', link.profile_uri,
    'listing_uri', link.listing_uri, 'space_uri', link.space_uri, 'cover_revision', link.cover_revision,
    'cover_kind', link.cover_kind, 'imported', link.source_home is not null
  ) order by link.household_id), '[]'::jsonb)
  from public.odp_profile_links link
  where viewer is not null and link.active and private.sees_household(viewer, link.household_id)
$$;

create or replace function public.my_visible_odp_owner_media(p_household_id text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with viewer as (select private.my_person() as id)
  select jsonb_build_object('did', l.did, 'space_uri', l.space_uri, 'source_home', l.source_home)
  from viewer v, public.odp_profile_links l
  join public.households h on h.id = l.household_id and (not h.example or l.source_home is not null)
  where v.id is not null and l.household_id = p_household_id and l.active and l.space_uri is not null
    and private.odp_profile_active(l.household_id) and private.sees_household(v.id, l.household_id)
$$;

-- Discovery grants permit viewing. Cherishly's private messaging stays within its local accounts.
create function private.reject_odp_remote_knock() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.odp_profile_links l where l.household_id = new.to_household_id
    and l.source_home is not null) then
    perform private.fail('imported_profile', 'This profile is shared for viewing. Likes stay in the dating app the person uses.');
  end if;
  return new;
end
$$;
create trigger reject_odp_remote_knock before insert on public.knocks
  for each row execute function private.reject_odp_remote_knock();

create function private.reject_odp_remote_sample_report() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.odp_profile_links l join public.households h on h.id = l.household_id
    where l.household_id = new.reported_household_id and l.source_home is not null and h.example) then
    perform private.fail('fictional_profile', 'Reports are for real profiles.');
  end if;
  return new;
end
$$;
create trigger reject_odp_remote_sample_report before insert on public.reports
  for each row execute function private.reject_odp_remote_sample_report();

revoke all on function public.claim_odp_home(text), public.finish_odp_home(text,uuid), public.reset_odp_home(text),
  public.note_odp_home_event(text,uuid,bigint,uuid,text), public.odp_home_refresh(text,uuid),
  public.project_odp_home_profile(text,uuid,uuid,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.claim_odp_home(text), public.finish_odp_home(text,uuid), public.reset_odp_home(text),
  public.note_odp_home_event(text,uuid,bigint,uuid,text), public.odp_home_refresh(text,uuid),
  public.project_odp_home_profile(text,uuid,uuid,text,text,jsonb) to service_role;

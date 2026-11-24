-- Cherishly-only index from stable app ids (likes and chats) to owner-held Space records.
-- Profile fields remain authoritative on the PDS; this table holds no copied profile text.
create table public.odp_profile_links (
  household_id text primary key references public.households(id) on delete cascade,
  did text not null unique check (did ~ '^did:[a-z0-9]+:.+$'),
  profile_uri text not null unique,
  listing_uri text not null unique,
  author_user_id uuid references auth.users(id) on delete set null,
  active boolean not null default true,
  last_seen_at timestamptz not null default now(),
  check (profile_uri like 'at://%/space/com.opendatingprotocol.datingSpace/%/' || did || '/com.opendatingprotocol.profile/self'),
  check (listing_uri like 'at://%/space/com.opendatingprotocol.datingSpace/%/' || did || '/com.opendatingprotocol.listing/%')
);

alter table public.odp_profile_links enable row level security;
revoke all on public.odp_profile_links from anon, authenticated;

create function public.my_odp_link() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('household_id', l.household_id, 'did', l.did,
    'profile_uri', l.profile_uri, 'listing_uri', l.listing_uri, 'active', l.active)
  from public.odp_profile_links l
  where l.household_id = private.household_of(private.my_person())
$$;
revoke all on function public.my_odp_link() from public, anon;
grant execute on function public.my_odp_link() to authenticated;

create table public.odp_member_links (
  person_id text primary key references public.people(id) on delete cascade,
  household_id text not null references public.households(id) on delete cascade,
  member_key text not null check (length(member_key) between 1 and 80),
  unique (household_id, member_key)
);
alter table public.odp_member_links enable row level security;
revoke all on public.odp_member_links from anon, authenticated;

create table private.odp_departed_members (
  household_id text not null references public.households(id) on delete cascade,
  member_key text not null,
  primary key (household_id, member_key)
);

create function private.remember_odp_departure() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.joined then
    insert into private.odp_departed_members(household_id, member_key)
    select m.household_id, m.member_key from public.odp_member_links m where m.person_id = old.id
    on conflict do nothing;
  end if;
  return old;
end
$$;
create trigger remember_odp_departure before delete on public.people
  for each row execute function private.remember_odp_departure();

create function public.odp_departed_keys(p_household_id text) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(member_key), '{}'::text[])
  from private.odp_departed_members where household_id = p_household_id
$$;
revoke all on function public.odp_departed_keys(text) from public, anon, authenticated;
grant execute on function public.odp_departed_keys(text) to service_role;

create function public.my_odp_member_keys() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(person_id, member_key), '{}'::jsonb)
  from public.odp_member_links
  where household_id = private.household_of(private.my_person())
$$;
revoke all on function public.my_odp_member_keys() from public, anon;
grant execute on function public.my_odp_member_keys() to authenticated;

create table private.odp_sync_state (
  id boolean primary key default true check (id),
  lease_until timestamptz not null default '-infinity',
  last_completed_at timestamptz,
  feed_cursor bigint not null default 0,
  run_id uuid
);
insert into private.odp_sync_state (id) values (true);

create function public.claim_odp_sync() returns uuid
language plpgsql security definer set search_path = '' as $$
declare claimed uuid := gen_random_uuid();
begin
  update private.odp_sync_state set lease_until = now() + interval '2 minutes', run_id = claimed
  where id and lease_until < now()
    and (last_completed_at is null or last_completed_at < now() - interval '1 minute');
  if found then return claimed; end if;
  return null;
end $$;
revoke all on function public.claim_odp_sync() from public, anon, authenticated;
grant execute on function public.claim_odp_sync() to service_role;

create function public.finish_odp_sync(p_run_id uuid, p_success boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update private.odp_sync_state set lease_until = now(), run_id = null,
    last_completed_at = case when p_success then now() else last_completed_at end
  where id and run_id = p_run_id;
end $$;
revoke all on function public.finish_odp_sync(uuid, boolean) from public, anon, authenticated;
grant execute on function public.finish_odp_sync(uuid, boolean) to service_role;

create function public.odp_sync_cursor() returns bigint
language sql stable security definer set search_path = '' as $$
  select feed_cursor from private.odp_sync_state where id
$$;
revoke all on function public.odp_sync_cursor() from public, anon, authenticated;
grant execute on function public.odp_sync_cursor() to service_role;

create function public.advance_odp_sync_cursor(p_cursor bigint) returns void
language sql security definer set search_path = '' as $$
  update private.odp_sync_state set feed_cursor = greatest(feed_cursor, p_cursor) where id
$$;
revoke all on function public.advance_odp_sync_cursor(bigint) from public, anon, authenticated;
grant execute on function public.advance_odp_sync_cursor(bigint) to service_role;

create function private.odp_links_for_viewer(viewer text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'household_id', link.household_id,
    'did', link.did,
    'profile_uri', link.profile_uri,
    'listing_uri', link.listing_uri
  ) order by link.household_id), '[]'::jsonb)
  from public.odp_profile_links link
  where viewer is not null and link.active and private.sees_household(viewer, link.household_id)
$$;

revoke all on function private.odp_links_for_viewer(text) from public;

create function private.odp_member_keys_for_viewer(viewer text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'household_id', m.household_id, 'person_id', m.person_id, 'member_key', m.member_key
  )), '[]'::jsonb)
  from public.odp_member_links m
  join public.odp_profile_links l on l.household_id = m.household_id
  where viewer is not null and l.active and private.sees_household(viewer, m.household_id)
$$;
revoke all on function private.odp_member_keys_for_viewer(text) from public;

create or replace function public.street_view() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  viewer text;
begin
  perform private.settle();
  viewer := private.my_person();
  return jsonb_build_object(
    'state', private.view_for(viewer),
    'me', public.my_account(),
    'odp_links', private.odp_links_for_viewer(viewer),
    'odp_member_keys', private.odp_member_keys_for_viewer(viewer)
  );
end
$$;

-- Other members may only receive profiles whose owner-held Space source is active.
-- The owner can still inspect their own app account during a migration or after removal.
create function private.odp_profile_active(hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.odp_profile_links l where l.household_id = hh)
     or exists (select 1 from public.odp_profile_links l where l.household_id = hh and l.active)
$$;
revoke all on function private.odp_profile_active(text) from public;

create or replace function private.is_live(l public.lights) returns boolean
language sql stable security definer set search_path = '' as $$
  select l.status = 'on' and l.retired_at is null and not private.is_expired(l)
     and private.odp_profile_active(l.household_id)
$$;

create or replace function private.light_visible(viewer text, l public.lights) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare vh text := private.household_of(viewer);
begin
  if not private.is_live(l) then return false; end if;
  if vh is not null and vh = l.household_id then return true; end if;
  if not private.odp_profile_active(l.household_id) then return false; end if;
  if vh is null then
    return coalesce((select h.example from public.households h where h.id = l.household_id), false);
  end if;
  if private.blocked_between(vh, l.household_id) then return false; end if;
  return (private.fits_viewer(l, vh)).fits;
end
$$;

create or replace function private.sees_light(viewer text, light_id text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare l public.lights; vh text := private.household_of(viewer);
begin
  select * into l from public.lights where id = light_id;
  if not found then return false; end if;
  if vh is distinct from l.household_id and not private.odp_profile_active(l.household_id) then return false; end if;
  if vh is not null and l.household_id = vh then
    return l.retired_at is null or exists (select 1 from public.knocks k where k.light_id = l.id);
  end if;
  if vh is not null and private.blocked_between(vh, l.household_id) then return false; end if;
  if private.light_visible(viewer, l) then return true; end if;
  if vh is null then return false; end if;
  return exists (select 1 from public.knocks k where k.light_id = l.id and k.from_household_id = vh);
end
$$;

create or replace function private.sees_household(viewer text, hh text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare vh text := private.household_of(viewer);
begin
  if vh is not null and hh = vh then return true; end if;
  if not private.odp_profile_active(hh) then return false; end if;
  if vh is not null and private.blocked_between(vh, hh) then return false; end if;
  if vh is not null and exists (
    select 1 from public.knocks k
    where (k.from_household_id = vh and k.to_household_id = hh)
       or (k.to_household_id = vh and k.from_household_id = hh)) then return true; end if;
  return exists (select 1 from public.lights l
                 where l.household_id = hh and private.sees_light(viewer, l.id));
end
$$;

-- One transaction removes the derived matching view while keeping stable IDs for old chats.
create function public.inactivate_odp_profile(p_household_id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.odp_profile_links where household_id = p_household_id) then
    raise exception 'No Open Dating link for this profile';
  end if;
  update public.odp_profile_links set active = false, last_seen_at = now()
    where household_id = p_household_id;
  update public.lights set status = 'off', headline = 'Removed profile', note = '',
    meet = '{"Another word"}', couple_mix = '{}', open_to = '{}', places = '{}',
    city = null, radius_km = null, other_vr = null, game = null, boundaries = '{}',
    timing = '{"kind":"open"}'::jsonb where household_id = p_household_id;
  update public.households set display_name = 'Removed profile', about = '',
    home_base = null, picture = '', picture_kind = 'none' where id = p_household_id;
  update public.people set name = 'Member', age = 0, genders = '{"Another word"}',
    pronouns = null, orientation = null, boundaries = '{}', interests = '{}'
    where household_id = p_household_id;
end
$$;
revoke all on function public.inactivate_odp_profile(text) from public, anon, authenticated;
grant execute on function public.inactivate_odp_profile(text) to service_role;

-- The Space at the stable owner DID is authoritative for the profile and its app grants.
-- The optional former addresses keep an interrupted copy/rebind/retire resumable.
alter table public.odp_profile_links
  add column space_uri text,
  add column legacy_profile_uri text,
  add column legacy_listing_uri text,
  add column owner_checked_at timestamptz,
  add column cover_revision text,
  add column cover_kind text check (cover_kind in ('photo', 'avatar', 'game_character')),
  add constraint odp_owner_space_addresses check (
    space_uri is null or (
      space_uri = 'at://' || did || '/space/com.opendatingprotocol.datingSpace/profile'
      and profile_uri = space_uri || '/' || did || '/com.opendatingprotocol.profile/self'
      and listing_uri like space_uri || '/' || did || '/com.opendatingprotocol.listing/%'
    )
  ),
  add constraint odp_owner_legacy_addresses check (
    (legacy_profile_uri is null and legacy_listing_uri is null) or (
      space_uri is not null and legacy_profile_uri is not null and legacy_listing_uri is not null
      and legacy_profile_uri = 'at://did:plc:d3dxmnets3bsqzyrkuja6alw/space/com.opendatingprotocol.datingSpace/main/'
          || did || '/com.opendatingprotocol.profile/self'
      and legacy_listing_uri like 'at://did:plc:d3dxmnets3bsqzyrkuja6alw/space/com.opendatingprotocol.datingSpace/main/'
          || did || '/com.opendatingprotocol.listing/%'
    )
  );
create index odp_profile_links_owner_sync_idx on public.odp_profile_links (owner_checked_at nulls first, household_id)
where space_uri is not null;

alter table public.odp_managed_accounts
  add column sharing_mode text not null default 'cherishly-only'
    check (sharing_mode in ('cherishly-only', 'selected', 'all')),
  add column sharing_app_ids text[] not null default '{cherishly}',
  add column sharing_client_ids text[] not null default '{https://accounts.opendatingprotocol.com/v1/apps/cherishly/client-metadata.json}',
  add column directory_pending boolean not null default false,
  add column migration_claim_until timestamptz,
  add column migration_claim_id uuid;

create or replace function public.my_odp_link() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('household_id', l.household_id, 'did', l.did,
    'profile_uri', l.profile_uri, 'listing_uri', l.listing_uri, 'active', l.active,
    'space_uri', l.space_uri)
  from public.odp_profile_links l
  where l.household_id = private.household_of(private.my_person())
$$;

create or replace function private.odp_links_for_viewer(viewer text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'household_id', link.household_id,
    'did', link.did,
    'profile_uri', link.profile_uri,
    'listing_uri', link.listing_uri,
    'space_uri', link.space_uri,
    'cover_revision', link.cover_revision,
    'cover_kind', link.cover_kind
  ) order by link.household_id), '[]'::jsonb)
  from public.odp_profile_links link
  where viewer is not null and link.active
    and private.sees_household(viewer, link.household_id)
$$;

-- A viewer fetching media may name a Cherishly household, never an arbitrary repo or CID.
-- The signed viewer's own linkage and Browse visibility are evaluated by the same database as
-- profile text. The Edge handler revalidates the canonical profile before following its blobs.
create function public.my_visible_odp_owner_media(p_household_id text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with viewer as (select private.my_person() as id)
  select jsonb_build_object('did', l.did, 'space_uri', l.space_uri)
  from viewer v, public.odp_profile_links l
  join public.households h on h.id = l.household_id and not h.example
  where v.id is not null and l.household_id = p_household_id and l.active and l.space_uri is not null
    and private.odp_profile_active(l.household_id) and private.sees_household(v.id, l.household_id)
$$;
revoke all on function public.my_visible_odp_owner_media(text) from public, anon;
grant execute on function public.my_visible_odp_owner_media(text) to authenticated;

-- A delayed sweep of the old shared Space must never purge the newly relinked owner profile.
create function public.inactivate_odp_profile_if_current(p_household_id text, p_listing_uri text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.odp_profile_links where household_id = p_household_id
    and listing_uri = p_listing_uri for update;
  if found then perform public.inactivate_odp_profile(p_household_id); end if;
end
$$;
revoke all on function public.inactivate_odp_profile_if_current(text, text) from public, anon, authenticated;
grant execute on function public.inactivate_odp_profile_if_current(text, text) to service_role;

-- Existing pointers change only after the target Space, profile, listing and gallery have been
-- read back. This preserves the app's household, listing, likes and chat IDs.
create function public.relink_odp_owner_space(
  p_household_id text, p_user_id uuid, p_did text, p_old_profile text, p_old_listing text,
  p_space text, p_listing text
) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.odp_profile_links set
    space_uri = p_space, legacy_profile_uri = p_old_profile, legacy_listing_uri = p_old_listing,
    profile_uri = p_space || '/' || p_did || '/com.opendatingprotocol.profile/self',
    listing_uri = p_listing, last_seen_at = now()
  where household_id = p_household_id and author_user_id = p_user_id and did = p_did
    and space_uri is null and profile_uri = p_old_profile and listing_uri = p_old_listing
    and exists (
      select 1 from public.odp_managed_accounts m where m.user_id = p_user_id and m.did = p_did
    )
    and not exists (
      select 1 from public.odp_sample_sources s where s.household_id = p_household_id
    );
  return found;
end
$$;
revoke all on function public.relink_odp_owner_space(text, uuid, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.relink_odp_owner_space(text, uuid, text, text, text, text, text)
  to service_role;

create function public.claim_odp_owner_migration(p_user_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare claimed uuid := gen_random_uuid();
begin
  update public.odp_managed_accounts set migration_claim_id = claimed,
    migration_claim_until = now() + interval '3 minutes'
  where user_id = p_user_id
    and (migration_claim_until is null or migration_claim_until < now());
  if found then return claimed; end if;
  return null;
end
$$;
revoke all on function public.claim_odp_owner_migration(uuid) from public, anon, authenticated;
grant execute on function public.claim_odp_owner_migration(uuid) to service_role;

create function public.finish_odp_owner_migration(p_user_id uuid, p_claimed uuid) returns void
language sql security definer set search_path = '' as $$
  update public.odp_managed_accounts set migration_claim_id = null, migration_claim_until = null
  where user_id = p_user_id and migration_claim_id = p_claimed
$$;
revoke all on function public.finish_odp_owner_migration(uuid, uuid) from public, anon, authenticated;
grant execute on function public.finish_odp_owner_migration(uuid, uuid) to service_role;

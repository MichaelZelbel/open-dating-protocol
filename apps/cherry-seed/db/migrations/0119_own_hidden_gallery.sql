-- "Hide from Browse" hides a profile from others, never from the people it belongs to. Both functions below
-- gave the link of a profile only while it was visible (0036, 0052), so for its own people a hidden profile
-- had no picture and no gallery, and the editor could not save it. What others get stays as it was.

create or replace function private.odp_links_for_viewer(viewer text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'household_id', link.household_id, 'did', link.did, 'profile_uri', link.profile_uri,
    'listing_uri', link.listing_uri, 'space_uri', link.space_uri, 'cover_revision', link.cover_revision,
    'cover_kind', link.cover_kind, 'imported', link.source_home is not null
  ) order by link.household_id), '[]'::jsonb)
  from public.odp_profile_links link
  where viewer is not null and private.sees_household(viewer, link.household_id)
    -- a hidden profile that is still in the shared Space is left out: the app reads those another way
    and (link.active or (link.space_uri is not null and link.household_id = private.household_of(viewer)))
$$;

create or replace function public.my_visible_odp_owner_media(p_household_id text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with viewer as (select private.my_person() as id)
  select jsonb_build_object('did', l.did, 'space_uri', l.space_uri, 'source_home', l.source_home,
    'is_owner', private.household_of(v.id) is not distinct from l.household_id)
  from viewer v, public.odp_profile_links l
  join public.households h on h.id = l.household_id and (not h.example or l.source_home is not null)
  where v.id is not null and l.household_id = p_household_id and l.space_uri is not null
    and (private.household_of(v.id) is not distinct from l.household_id
      or (l.active and private.odp_profile_active(l.household_id) and private.sees_household(v.id, l.household_id)))
$$;

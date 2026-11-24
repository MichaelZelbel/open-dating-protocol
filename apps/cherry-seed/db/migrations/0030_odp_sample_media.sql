-- The shape of each fictional sample's gallery, so a visitor knows what to ask for (2026-11-16).
--
-- No picture and no video is copied here, and none ever will be. This table holds only what the
-- owner-held Space record says its gallery has: how many pictures and videos, at which index, of
-- which kind, with which alt text and how long a video runs. The Edge projector
-- (supabase/functions/odp-bind) writes it from the record it has just read, and the public media
-- reader uses it to answer "what does sample 03 have" without reading ten Space accounts for every
-- visitor. Every byte a visitor sees still comes from a fresh read of that sample's own record.
--
-- Rows live only as long as the sample does: the table hangs off the allowlist, so retiring a
-- sample takes its index with it, and the purge path that clears a departed profile's copied
-- fields clears this index on the same call.

create table public.odp_sample_media (
  household_id text not null references public.odp_sample_sources(household_id) on delete cascade,
  kind text not null check (kind in ('image', 'video')),
  position smallint not null check (position between 0 and 11),
  picture_kind text not null default 'photo'
    check (picture_kind in ('photo', 'avatar', 'game_character')),
  alt text not null default '' check (length(alt) <= 300),
  duration_ms integer check (duration_ms is null or duration_ms between 1 and 30000),
  primary key (household_id, kind, position),
  check ((kind = 'image' and duration_ms is null) or (kind = 'video' and duration_ms is not null)),
  check (kind = 'image' or position between 0 and 2)
);
alter table public.odp_sample_media enable row level security;
revoke all on public.odp_sample_media from public, anon, authenticated;

-- Written by the projector, for an allowlisted sample and nothing else. The whole index is
-- replaced in one call, so a picture the owner removed from the Space record disappears here with
-- the same read that noticed it was gone.
create function public.set_odp_sample_media(p_household_id text, p_items jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.odp_sample_sources s where s.household_id = p_household_id) then
    raise exception 'Only a fictional sample on the allowlist has a Space media index';
  end if;
  if p_items is not null and jsonb_typeof(p_items) <> 'array' then
    raise exception 'A Space media index is a list of pictures and videos';
  end if;
  delete from public.odp_sample_media where household_id = p_household_id;
  insert into public.odp_sample_media (household_id, kind, position, picture_kind, alt, duration_ms)
  select p_household_id,
         item->>'kind',
         (item->>'position')::smallint,
         coalesce(nullif(item->>'picture_kind', ''), 'photo'),
         left(coalesce(item->>'alt', ''), 300),
         nullif(item->>'duration_ms', '')::integer
  from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) as item;
end
$$;
revoke all on function public.set_odp_sample_media(text, jsonb) from public, anon, authenticated;
grant execute on function public.set_odp_sample_media(text, jsonb) to service_role;

-- The purge path, now with the media index on it. A profile whose owner-held source stopped
-- reading keeps nothing that would let a visitor ask for its pictures.
create or replace function public.inactivate_odp_profile(p_household_id text) returns void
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
  delete from public.odp_sample_media where household_id = p_household_id;
end
$$;
revoke all on function public.inactivate_odp_profile(text) from public, anon, authenticated;
grant execute on function public.inactivate_odp_profile(text) to service_role;

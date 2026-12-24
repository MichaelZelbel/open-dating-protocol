-- Release 0078, the open half (Cherishly's own rules are in 0078_closed_checked_media_only.sql).
--
-- 1. The picture gate also answers for videos. odp-bind served a member's video whenever its poster
--    could be seen, and the poster is the member's own picture, so a harmless poster let any video
--    through. odp-bind now asks about each video itself (kind "video", the video's own cid) and
--    serves a video only when both the video and its poster may be seen. The hook of 0052 still
--    shows everything; the closed gate decides what Cherishly shows.
-- 2. A member's request to rescan the shared dating Space (odp-bind, operation "sync") is taken once
--    a minute per household, whether the rescan then works or fails, so a loop cannot keep it
--    rescanning.

-- As 0052, with "video" among the kinds.
create or replace function public.gate_owner_pictures(
  p_household_id text, p_items jsonb, p_complete boolean default false, p_owner boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_household_id is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 40
     or exists (select 1 from jsonb_array_elements(p_items) i
                where jsonb_typeof(i) is distinct from 'object' or jsonb_typeof(i -> 'cid') is distinct from 'string'
                   or (i ->> 'cid') !~ '^[A-Za-z0-9:._-]{1,200}$' -- null cid already refused above
                   or coalesce(i ->> 'kind', '') not in ('image', 'poster', 'video')
                   or jsonb_typeof(i -> 'position') is distinct from 'number') then
    perform private.fail('bad_input', 'The pictures are not in the form we know.');
  end if;
  return private.ext_picture_gate(p_household_id, p_items, coalesce(p_complete, false), coalesce(p_owner, false));
end
$$;
revoke all on function public.gate_owner_pictures(text, jsonb, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.gate_owner_pictures(text, jsonb, boolean, boolean) to service_role;

-- When each household last asked for a rescan.
create table private.odp_member_syncs (
  household_id text primary key references public.households (id) on delete cascade,
  asked_at timestamptz not null default now()
);
alter table private.odp_member_syncs enable row level security;

-- True when this household may rescan now (and the minute starts again), false within a minute of
-- its last try.
create function public.claim_member_odp_sync(p_household_id text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  taken integer;
begin
  if p_household_id is null or not exists (select 1 from public.households h where h.id = p_household_id) then
    return false;
  end if;
  insert into private.odp_member_syncs as s (household_id, asked_at) values (p_household_id, now())
  on conflict (household_id) do update set asked_at = excluded.asked_at
  where s.asked_at <= now() - interval '60 seconds';
  get diagnostics taken = row_count;
  return taken > 0;
end
$$;
revoke all on function public.claim_member_odp_sync(text) from public, anon, authenticated;
grant execute on function public.claim_member_odp_sync(text) to service_role;

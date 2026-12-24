-- The picture gate (issue #108). A member's pictures live in their Open Dating Space, so the media
-- endpoint (odp-bind, ownerMedia) asks the database which pictures others may see. The question goes
-- through one neutral hook, private.ext_picture_gate, which shows everything here and is replaced by
-- the closed 0053_closed_picture_check.sql:
--   ext_picture_gate(hh, items, complete, owner)
--     items: [{"cid", "kind": "image"|"poster", "position"}], answers one {"cid", "visible", "not_shown"}
--     per item. It notes pictures it has not seen; complete drops what the record no longer names.
-- The only caller is the service role, and it passes ids and positions only, never bytes or text.

create function private.ext_picture_gate(hh text, items jsonb, complete boolean, owner boolean)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('cid', i ->> 'cid', 'visible', true, 'not_shown', null)
                            order by n), '[]'::jsonb)
  from jsonb_array_elements(items) with ordinality as t(i, n)
$$;
revoke all on function private.ext_picture_gate(text, jsonb, boolean, boolean) from public;

-- The first-publication guard (empty here): a profile whose gallery may still be coming is hidden from
-- others for up to 30 seconds. It is filled and read only by the closed 0053 migration.
create table private.publish_guards (
  household_id text primary key references public.households (id) on delete cascade,
  started_at timestamptz not null default now()
);
alter table private.publish_guards enable row level security;

create function public.gate_owner_pictures(
  p_household_id text, p_items jsonb, p_complete boolean default false, p_owner boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_household_id is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 40
     or exists (select 1 from jsonb_array_elements(p_items) i
                where jsonb_typeof(i) is distinct from 'object' or jsonb_typeof(i -> 'cid') is distinct from 'string'
                   or (i ->> 'cid') !~ '^[A-Za-z0-9:._-]{1,200}$' -- null cid already refused above
                   or coalesce(i ->> 'kind', '') not in ('image', 'poster')
                   or jsonb_typeof(i -> 'position') is distinct from 'number') then
    perform private.fail('bad_input', 'The pictures are not in the form we know.');
  end if;
  return private.ext_picture_gate(p_household_id, p_items, coalesce(p_complete, false), coalesce(p_owner, false));
end
$$;
revoke all on function public.gate_owner_pictures(text, jsonb, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.gate_owner_pictures(text, jsonb, boolean, boolean) to service_role;

-- As 0036, with one more key: is_owner, true when the viewer's household is the profile's.
create or replace function public.my_visible_odp_owner_media(p_household_id text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with viewer as (select private.my_person() as id)
  select jsonb_build_object('did', l.did, 'space_uri', l.space_uri, 'source_home', l.source_home,
    'is_owner', private.household_of(v.id) is not distinct from l.household_id)
  from viewer v, public.odp_profile_links l
  join public.households h on h.id = l.household_id and (not h.example or l.source_home is not null)
  where v.id is not null and l.household_id = p_household_id and l.active and l.space_uri is not null
    and private.odp_profile_active(l.household_id) and private.sees_household(v.id, l.household_id)
$$;

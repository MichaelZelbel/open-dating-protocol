-- One account, one profile (Michael, 2026-11-16: "one account, one clear profile"). A couple or a
-- group is one account with one profile too.
--
-- 1. lights.retired_at. An extra profile is put away, never deleted, so the likes, matches and
--    chats that point at it stay intact. A retired profile is off, never in Browse, cannot be
--    changed or shown again, and is listed only to the two sides of a like that points at it.
-- 2. The extras there are: the two example accounts keep the profile demo-data.ts keeps; a real
--    account keeps the profile with a match, else the one with likes, else the newest.
-- 3. At most one profile per account that is not retired (a unique index). turn_on_light refuses
--    a second one in plain words; the profile is changed with edit_light, through either door.
-- 4. The profile editor saves everything in one call: finish_wizard with a profile to change also
--    takes the account's people (kind, partners, genders, ages), "about" and home base
--    (private.update_household). A new profile can carry "about" and home base too.
--
-- The site that is live until the new build is published keeps working: it calls the same
-- functions with the same arguments. Its "Create another profile" is refused in plain words, and
-- a put-away profile it still lists is refused when it tries to change or show it.

alter table public.lights add column retired_at timestamptz;
comment on column public.lights.retired_at is
  'An extra profile put away when an account got one profile (2026-11-16); kept for the likes and chats that point at it.';

-- 2. put the extras away -------------------------------------------------------------------------

update public.lights set status = 'off', retired_at = now()
where id in ('li_sa_old', 'li_mara_jonas_2') and retired_at is null
  and household_id in (select h.id from public.households h where h.example);

with ranked as (
  select l.id, row_number() over (
           partition by l.household_id
           order by exists (select 1 from public.knocks k
                            where k.light_id = l.id and k.status = 'door_open') desc,
                    exists (select 1 from public.knocks k where k.light_id = l.id) desc,
                    l.created_at desc, l.id desc) as n
  from public.lights l
  where l.retired_at is null
)
update public.lights l set status = 'off', retired_at = now()
from ranked r
where r.id = l.id and r.n > 1;

-- 3. one profile per account ----------------------------------------------------------------------

create unique index lights_one_per_household on public.lights (household_id) where retired_at is null;

create or replace function private.is_live(l public.lights) returns boolean
language sql stable security definer set search_path = '' as $$
  select l.status = 'on' and l.retired_at is null and not private.is_expired(l)
$$;

create or replace function private.light_json(l public.lights) returns jsonb
language sql immutable set search_path = '' as $$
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
$$;

-- Changing, hiding or showing a profile: only the account's own, and never one that was put away.
create or replace function private.own_light(hh text, light_id text) returns public.lights
language plpgsql stable security definer set search_path = '' as $$
declare
  l public.lights;
begin
  select * into l from public.lights where id = light_id;
  if not found then perform private.fail('not_found', 'There is no light ' || coalesce(light_id, '') || '.'); end if;
  if l.household_id <> hh then perform private.fail('not_yours', 'That light belongs to someone else.'); end if;
  if l.retired_at is not null then
    perform private.fail('retired', 'An account has one profile now, and this older one was put away. Change your profile instead.');
  end if;
  return l;
end
$$;

-- Their own (a retired one only when a like points at it), one in Browse for them, or the profile
-- of a like their account sent.
create or replace function private.sees_light(viewer text, light_id text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  l public.lights;
  vh text := private.household_of(viewer);
begin
  select * into l from public.lights where id = light_id;
  if not found then return false; end if;
  if vh is not null and l.household_id = vh then
    return l.retired_at is null or exists (select 1 from public.knocks k where k.light_id = l.id);
  end if;
  if vh is not null and private.blocked_between(vh, l.household_id) then return false; end if;
  if private.light_visible(viewer, l) then return true; end if;
  if vh is null then return false; end if;
  return exists (select 1 from public.knocks k where k.light_id = l.id and k.from_household_id = vh);
end
$$;

create or replace function private.view_for(viewer text, full_view boolean default true) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  vh text := private.household_of(viewer);
begin
  return jsonb_build_object(
    'version', 2,
    'households', coalesce((
      select jsonb_agg(private.household_json(h) order by h.created_at, h.id)
      from public.households h
      where case when full_view then private.sees_household(viewer, h.id) else h.id = vh end), '[]'),
    'lights', coalesce((
      select jsonb_agg(private.light_json(l) order by l.created_at desc, l.id)
      from public.lights l
      where case when full_view then private.sees_light(viewer, l.id)
                 else l.household_id = vh
                      and (l.retired_at is null
                           or exists (select 1 from public.knocks k where k.light_id = l.id)) end), '[]'),
    'knocks', coalesce((
      select jsonb_agg(private.knock_json(k) order by k.created_at desc, k.id)
      from public.knocks k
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
      from public.knocks k
      where vh is not null and k.from_household_id = vh and k.script is not null
        and k.status = 'waiting'), '{}'));
end
$$;

-- A profile for an account that has none. An account with a profile changes it (edit_light).
create or replace function public.turn_on_light(p_light jsonb, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  hh public.households;
  l public.lights;
begin
  perform private.require_may(a, 'post_lights', 'turn on lights');
  me := private.mine(a.person_id);
  select * into hh from public.households where id = me.household_id;
  -- two calls at once from one account wait for each other, so the check below sees the first
  perform pg_advisory_xact_lock(hashtext('cherishly:profile:' || hh.id));
  if exists (select 1 from public.lights x where x.household_id = hh.id and x.retired_at is null) then
    perform private.fail('has_profile', 'Your account already has a profile, and an account has one. Change that one instead of creating another.');
  end if;
  l := private.validate_light(p_light, hh);
  l.id := private.uid('li');
  l.household_id := hh.id;
  l.status := 'on';
  l.written_by := me.id;
  l.posted_via := a.door;
  l.created_at := now();
  l.last_confirmed_at := now();
  insert into public.lights values (l.*);
  perform private.log(hh.id, me.id, a.door, 'Turned on a light: ' || l.headline || '.');
  return private.light_json(l);
end
$$;

-- The assistant changes the account's one profile (MCP change_profile) through the same function
-- as the app, with its key, like turn_on_light: anon may call it, and without a key it refuses.
grant execute on function public.edit_light(text, jsonb, text) to anon;

-- 4. the profile editor ---------------------------------------------------------------------------

-- "About" and home base, each only when it is given.
create or replace function private.set_household_words(hh text, input jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v text;
begin
  if jsonb_typeof(input -> 'about') = 'string' then
    v := private.trim(input ->> 'about');
    if char_length(v) > 600 then
      perform private.fail('bad_input', 'Keep "about you" under 600 characters.');
    end if;
    update public.households set about = v where id = hh;
  end if;
  if jsonb_typeof(input -> 'home_base') = 'string' then
    v := left(private.trim(input ->> 'home_base'), 60);
    update public.households set home_base = nullif(v, '') where id = hh;
  end if;
end
$$;

-- The account's people, as the profile editor sends them: the kind, the person's own words, and
-- the partners. A partner with an id is someone already in the account; one without is new; one
-- left out is removed. A partner with a login of their own keeps their details (they change them
-- themselves) and can only leave by deleting their own account. Everyone keeps their place in the
-- name; new people come after.
create or replace function private.update_household(a private.actor, input jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.people;
  hh text;
  v_kind text := input ->> 'kind';
  partners jsonb := coalesce(input -> 'partners', '[]');
  n integer;
  pr jsonb;
  pid text;
  p public.people;
  keep text[] := '{}';
  pos integer;
  pname text;
begin
  perform private.require_person(a, 'change who is in a profile');
  me := private.mine(a.person_id);
  hh := me.household_id;
  perform pg_advisory_xact_lock(hashtext('cherishly:profile:' || hh));
  if v_kind is null or not (v_kind = any (array['single', 'couple', 'group'])) then
    perform private.fail('bad_input', 'Choose who is coming.');
  end if;
  if jsonb_typeof(partners) <> 'array' then perform private.fail('bad_input', 'Choose who is coming.'); end if;
  n := jsonb_array_length(partners);
  if v_kind = 'single' and n <> 0 then perform private.fail('bad_input', 'Just you: no partners.'); end if;
  if v_kind = 'couple' and n <> 1 then perform private.fail('bad_input', 'A couple is you and one partner.'); end if;
  if v_kind = 'group' and (n < 2 or n > 5) then
    perform private.fail('bad_input', 'A group is you and two to five more people.');
  end if;
  if input ? 'me' then
    update public.people set genders = private.genders_from(input -> 'me') where id = me.id;
  end if;
  select coalesce(max(x.position), 0) + 1 into pos from public.people x where x.household_id = hh;
  for pr in select e from jsonb_array_elements(partners) e loop
    if jsonb_typeof(pr) <> 'object' then perform private.fail('bad_input', 'Choose who is coming.'); end if;
    pid := nullif(pr ->> 'id', '');
    if pid is not null then
      select * into p from public.people x where x.id = pid and x.household_id = hh;
      if not found or p.id = me.id or pid = any (keep) then
        perform private.fail('not_found', 'There is no such person in your profile.');
      end if;
      keep := keep || pid;
      continue when p.joined;
      pname := left(private.trim(pr ->> 'name'), 40);
      if pname = '' then perform private.fail('bad_input', 'Every partner needs a name.'); end if;
      update public.people set name = pname, genders = private.genders_from(pr),
        age = private.partner_age(pr -> 'age')
      where id = p.id;
    else
      pname := left(private.trim(pr ->> 'name'), 40);
      if pname = '' then perform private.fail('bad_input', 'Every partner needs a name.'); end if;
      pid := private.uid('p');
      insert into public.people (id, household_id, position, name, age, genders, joined)
      values (pid, hh, pos, pname, private.partner_age(pr -> 'age'), private.genders_from(pr), false);
      keep := keep || pid;
      pos := pos + 1;
    end if;
  end loop;
  for p in select * from public.people x
           where x.household_id = hh and x.id <> me.id and not (x.id = any (keep)) loop
    if p.joined then
      perform private.fail('has_login', p.name || ' has a login of their own, so only they can leave the profile, by deleting their account.');
    end if;
    -- their invite link goes with them
    delete from public.people where id = p.id;
  end loop;
  update public.households set kind = v_kind where id = hh;
  perform private.set_household_words(hh, input);
  perform private.refresh_household(hh);
  perform private.log(hh, me.id, a.door, me.name || ' changed who is in the profile.');
end
$$;

create or replace function public.finish_wizard(
  p_household jsonb default null, p_light jsonb default null, p_edit_light_id text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  hh text;
begin
  perform private.settle();
  hh := private.household_of(a.person_id);
  if hh is null then
    if p_household is null or jsonb_typeof(p_household) <> 'object' then
      perform private.fail('no_household', 'Say who is coming to the porch first.');
    end if;
    hh := private.setup_household(a, p_household);
    perform private.set_household_words(hh, p_household);
  elsif p_edit_light_id is not null and jsonb_typeof(p_household) = 'object' then
    -- the profile editor: the people and words of the account change with the profile, in one go
    perform private.update_household(a, p_household);
  end if;
  if p_edit_light_id is not null then
    return public.edit_light(p_edit_light_id, p_light);
  end if;
  return public.turn_on_light(p_light);
end
$$;

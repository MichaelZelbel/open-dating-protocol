-- Who may see what (SPEC.md §3 rule 5, §9 "nobody is shown or committed without their own yes"),
-- written once in SQL and used twice: by the row policies, so a direct read of a table returns only
-- what the reader may see, and by private.view_for, which assembles what the app and the assistant
-- door read. The rules are the same as src/protocol/rules.ts and matching.ts:
--
-- - A light is on the street only when it is on, every person of its household said yes to it, it
--   was confirmed in the last 28 days and its time has not passed.
-- - Signed out (or without a porch) you see only the example households. With a porch you see a
--   light when it fits you (both ways once you have a light of your own, one way before).
-- - Your own household, its lights (approved or not), knocks, permissions and activity: only you
--   and the people on your porch. Your mandate: only you.
-- - Contact handles: only your own household, and households with an open door to it.
--
-- Every function here that reads a table is SECURITY DEFINER with an empty search path, so the
-- policies can call it without recursing into themselves.

create type private.fit as (fits boolean, why text, reason text);

-- ---------------------------------------------------------------------------------------------
-- small helpers

create function private.iso(t timestamptz) returns text
language sql immutable set search_path = '' as $$
  select to_char(t at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;

create function private.uid(prefix text) returns text
language sql volatile set search_path = '' as $$
  select prefix || '_' || translate(encode(extensions.gen_random_bytes(9), 'base64'), '+/', '-_')
$$;

create function private.trim(s text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(coalesce(s, ''), '^\s+|\s+$', '', 'g')
$$;

create function private.join_list(items text[]) returns text
language sql immutable set search_path = '' as $$
  select case
    when coalesce(cardinality(items), 0) <= 1 then coalesce(array_to_string(items, ''), '')
    else array_to_string(items[1:cardinality(items) - 1], ', ') || ' and ' || items[cardinality(items)]
  end
$$;

-- Raises a refusal the app and the assistant door show as it is: the message in plain words, the
-- code (as in the protocol's ProtocolError) in the hint.
create function private.fail(code text, msg text) returns void
language plpgsql set search_path = '' as $$
begin
  raise exception using errcode = 'P0001', message = msg, hint = code;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- who is looking

create function private.my_person() returns text
language sql stable security definer set search_path = '' as $$
  select a.person_id from public.accounts a where a.user_id = auth.uid()
$$;

create function private.household_of(person text) returns text
language sql stable security definer set search_path = '' as $$
  select p.household_id from public.people p where p.id = person
$$;

create function private.my_household() returns text
language sql stable security definer set search_path = '' as $$
  select private.household_of(private.my_person())
$$;

-- ---------------------------------------------------------------------------------------------
-- a light on the street

create function private.is_approved(l public.lights) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.people p where p.household_id = l.household_id)
     and not exists (
       select 1 from public.people p
       where p.household_id = l.household_id and coalesce(l.approvals ->> p.id, '') <> 'yes'
     )
$$;

create function private.is_stale(l public.lights) returns boolean
language sql stable set search_path = '' as $$
  select now() - l.last_confirmed_at > interval '28 days'
$$;

create function private.is_expired(l public.lights) returns boolean
language sql stable set search_path = '' as $$
  select case l.timing ->> 'kind'
    when 'now' then (l.timing ->> 'until')::timestamptz < now()
    when 'window' then (l.timing ->> 'to')::timestamptz < now()
    else false
  end
$$;

create function private.is_live(l public.lights) returns boolean
language sql stable security definer set search_path = '' as $$
  select l.status = 'on' and private.is_approved(l) and not private.is_stale(l)
     and not private.is_expired(l)
$$;

-- newest first, as the protocol keeps them
create function private.live_lights_of(hh text) returns setof public.lights
language sql stable security definer set search_path = '' as $$
  select l.* from public.lights l
  where l.household_id = hh and private.is_live(l)
  order by l.created_at desc, l.id
$$;

-- ---------------------------------------------------------------------------------------------
-- reciprocal matching (src/protocol/matching.ts)

create function private.meet_of_gender(g text) returns text
language sql immutable set search_path = '' as $$
  select case g when 'woman' then 'women' when 'man' then 'men' else 'nonbinary' end
$$;

create function private.couple_mix_of(hh text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when count(*) <> 2 then null
    when min(p.gender) = 'man' and max(p.gender) = 'woman' then 'woman_man'
    when min(p.gender) = 'woman' and max(p.gender) = 'woman' then 'two_women'
    when min(p.gender) = 'man' and max(p.gender) = 'man' then 'two_men'
  end
  from public.people p where p.household_id = hh
$$;

-- Does the light's "who to meet" include this household?
create function private.light_welcomes(l public.lights, viewer text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  k text;
  g text;
  mix text;
begin
  select h.kind into k from public.households h where h.id = viewer;
  if k is null then return false; end if;
  if k = 'single' then
    select p.gender into g from public.people p
    where p.household_id = viewer order by p.position, p.id limit 1;
    return g is not null and private.meet_of_gender(g) = any (l.meet);
  elsif k = 'group' then
    return 'groups' = any (l.meet);
  end if;
  if not ('couples' = any (l.meet)) then return false; end if;
  if coalesce(cardinality(l.couple_mix), 0) = 0 then return true; end if;
  mix := private.couple_mix_of(viewer);
  return mix is not null and mix = any (l.couple_mix);
end
$$;

-- Places both lights name. In person counts only in the same city.
create function private.shared_places(a public.lights, b public.lights) returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(t.p order by t.o), '{}')
  from unnest(a.places) with ordinality as t(p, o)
  where t.p = any (b.places)
    and (t.p <> 'in_person'
         or (private.trim(a.city) <> '' and lower(private.trim(a.city)) = lower(private.trim(b.city))))
$$;

create function private.overlap(a text[], b text[], within text[]) returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(t.x order by t.o), '{}')
  from unnest(within) with ordinality as t(x, o)
  where t.x = any (a) and t.x = any (b)
$$;

-- What both sides are open to, or null when it does not fit.
create function private.open_to_fit(a public.lights, akind text, b public.lights, bkind text)
returns text[]
language plpgsql immutable set search_path = '' as $$
declare
  single_open constant text[] := array['friendship', 'talk_flirt', 'dating', 'casual', 'serious'];
  household_open constant text[] :=
    array['social', 'friendship', 'flirting', 'soft_swap', 'full_swap', 'same_room'];
  o text[];
  s public.lights;
  h public.lights;
  hk text;
  wants text;
begin
  if akind = 'single' and bkind = 'single' then
    o := private.overlap(a.open_to, b.open_to, single_open);
    return case when cardinality(o) > 0 then o end;
  end if;
  if akind <> 'single' and bkind <> 'single' then
    o := private.overlap(a.open_to, b.open_to, household_open);
    return case when cardinality(o) > 0 then o end;
  end if;
  if akind = 'single' then s := a; h := b; hk := bkind; else s := b; h := a; hk := akind; end if;
  wants := case when hk = 'group' then 'group_fun' else 'meet_couple' end;
  if wants = any (s.open_to) and 'invite_single' = any (h.open_to) then
    return array[wants, 'invite_single'];
  end if;
  if 'friendship' = any (s.open_to)
     and ('friendship' = any (h.open_to) or 'social' = any (h.open_to)) then
    return array['friendship'];
  end if;
  return null;
end
$$;

-- Pairs of boundaries that cannot both hold.
create function private.boundary_clash(a text[], b text[]) returns text
language sql immutable set search_path = '' as $$
  select c.x || ' / ' || c.y
  from (values
    (1, 'full swap', 'soft swap at most'),
    (2, 'full swap', 'no swapping'),
    (3, 'voice on', 'no voice on first date'),
    (4, 'same room', 'separate rooms')
  ) as c(n, x, y),
  lateral (select array(select lower(s) from unnest(a) s) as la,
                  array(select lower(s) from unnest(b) s) as lb) as l
  where (c.x = any (l.la) and c.y = any (l.lb)) or (c.y = any (l.la) and c.x = any (l.lb))
  order by c.n
  limit 1
$$;

create function private.household_boundaries(hh text) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(u.b order by p.position, p.id, u.o), '{}')
  from public.people p, unnest(p.boundaries) with ordinality as u(b, o)
  where p.household_id = hh
$$;

create function private.open_to_label(o text) returns text
language sql immutable set search_path = '' as $$
  select case o
    when 'friendship' then 'Friendship' when 'talk_flirt' then 'Talk and flirt'
    when 'dating' then 'Dating' when 'casual' then 'Something casual'
    when 'serious' then 'Something serious' when 'meet_couple' then 'Meeting a couple'
    when 'group_fun' then 'Group fun' when 'social' then 'Social first'
    when 'flirting' then 'Flirting' when 'soft_swap' then 'Soft swap'
    when 'full_swap' then 'Full swap' when 'same_room' then 'Same room'
    when 'invite_single' then 'Inviting a single' else o
  end
$$;

create function private.place_phrase(l public.lights, p text) returns text
language sql immutable set search_path = '' as $$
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
$$;

-- Does `light` fit `mine`, both ways?
create function private.lights_match(light public.lights, mine public.lights) returns private.fit
language plpgsql stable security definer set search_path = '' as $$
declare
  owner_kind text;
  viewer_kind text;
  places text[];
  o text[];
  clash text;
begin
  if light.household_id = mine.household_id then
    return row(false, null, 'Your own light.')::private.fit;
  end if;
  if not private.light_welcomes(light, mine.household_id) then
    return row(false, null, 'Their light is for someone else.')::private.fit;
  end if;
  if not private.light_welcomes(mine, light.household_id) then
    return row(false, null, 'Your light is for someone else.')::private.fit;
  end if;
  places := private.shared_places(light, mine);
  if cardinality(places) = 0 then
    return row(false, null, 'No place in common.')::private.fit;
  end if;
  select h.kind into owner_kind from public.households h where h.id = light.household_id;
  select h.kind into viewer_kind from public.households h where h.id = mine.household_id;
  o := private.open_to_fit(light, owner_kind, mine, viewer_kind);
  if o is null then
    return row(false, null, 'What you are open to does not fit together.')::private.fit;
  end if;
  clash := private.boundary_clash(
    light.boundaries || private.household_boundaries(light.household_id),
    mine.boundaries || private.household_boundaries(mine.household_id));
  if clash is not null then
    return row(false, null, 'Boundaries clash (' || clash || ').')::private.fit;
  end if;
  return row(true,
    'You would like to meet each other, you can meet '
      || private.join_list(array(select private.place_phrase(light, t.p)
                                 from unnest(places) with ordinality as t(p, n) order by t.n))
      || ', and what you are open to fits: '
      || array_to_string(array(select lower(private.open_to_label(t.x))
                               from unnest(o) with ordinality as t(x, n) order by t.n), ', ')
      || '.',
    null)::private.fit;
end
$$;

-- Does `light` fit the viewer's household, given its own live lights? With no light of its own
-- the viewer only needs to be welcome (one way).
create function private.fits_viewer(light public.lights, viewer text) returns private.fit
language plpgsql stable security definer set search_path = '' as $$
declare
  m public.lights;
  f private.fit;
  last private.fit := row(false, null, 'No light of yours fits.')::private.fit;
  any_light boolean := false;
begin
  if light.household_id = viewer then
    return row(false, null, 'Your own light.')::private.fit;
  end if;
  for m in select * from private.live_lights_of(viewer) loop
    any_light := true;
    f := private.lights_match(light, m);
    if f.fits then return f; end if;
    last := f;
  end loop;
  if not any_light then
    if private.light_welcomes(light, viewer) then
      return row(true, 'Their light welcomes a household like yours.', null)::private.fit;
    end if;
    return row(false, null, 'Their light is for someone else.')::private.fit;
  end if;
  return last;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- the consent rules, for one viewer (a person id, or null when signed out)

-- Is the light on the street for this viewer? (ops.ts lightVisibleTo)
create function private.light_visible(viewer text, l public.lights) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  vh text := private.household_of(viewer);
begin
  if not private.is_live(l) then return false; end if;
  if vh is not null and vh = l.household_id then return true; end if;
  if vh is null then
    return coalesce((select h.example from public.households h where h.id = l.household_id), false);
  end if;
  return (private.fits_viewer(l, vh)).fits;
end
$$;

-- May the viewer read this light at all? Their own (any state), one on the street for them, or the
-- light of a knock their household sent while everyone on its porch approved it.
create function private.sees_light(viewer text, light_id text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  l public.lights;
  vh text := private.household_of(viewer);
begin
  select * into l from public.lights where id = light_id;
  if not found then return false; end if;
  if vh is not null and l.household_id = vh then return true; end if;
  if private.light_visible(viewer, l) then return true; end if;
  if vh is null then return false; end if;
  return exists (select 1 from public.knocks k where k.light_id = l.id and k.from_household_id = vh)
     and private.is_approved(l);
end
$$;

-- Their own household, a household they knocked on or that knocked on them, or one with a light
-- they may see.
create function private.sees_household(viewer text, hh text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  vh text := private.household_of(viewer);
begin
  if vh is not null and (hh = vh or exists (
    select 1 from public.knocks k
    where (k.from_household_id = vh and k.to_household_id = hh)
       or (k.to_household_id = vh and k.from_household_id = hh))) then
    return true;
  end if;
  return exists (select 1 from public.lights l
                 where l.household_id = hh and private.sees_light(viewer, l.id));
end
$$;

-- Rule 5: contact only for their own household and households with an open door to it.
create function private.sees_contact(viewer text, hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.household_of(viewer) is not null and (
    hh = private.household_of(viewer) or exists (
      select 1 from public.knocks k
      where k.status = 'door_open'
        and ((k.from_household_id = private.household_of(viewer) and k.to_household_id = hh)
          or (k.to_household_id = private.household_of(viewer) and k.from_household_id = hh))))
$$;

-- ---------------------------------------------------------------------------------------------
-- row policies: read only, default deny

create policy households_read on public.households for select to anon, authenticated
  using (private.sees_household((select private.my_person()), id));

create policy people_read on public.people for select to anon, authenticated
  using (private.sees_household((select private.my_person()), household_id));

create policy contacts_read on public.household_contacts for select to authenticated
  using (private.sees_contact((select private.my_person()), household_id));

create policy lights_read on public.lights for select to anon, authenticated
  using (private.sees_light((select private.my_person()), id));

create policy knocks_read on public.knocks for select to authenticated
  using ((select private.my_household()) in (from_household_id, to_household_id));

create policy permissions_read on public.standing_permissions for select to authenticated
  using (private.household_of(person_id) = (select private.my_household()));

create policy mandates_read on public.mandates for select to authenticated
  using (person_id = (select private.my_person()));

create policy activity_read on public.activity for select to authenticated
  using (household_id = (select private.my_household()));

create policy accounts_read on public.accounts for select to authenticated
  using (user_id = (select auth.uid()));

create policy invites_read on public.invites for select to authenticated
  using (household_id = (select private.my_household()));

-- public.assistant_keys: no policy, no grant. Nobody reads it, not even its owner.

-- ---------------------------------------------------------------------------------------------
-- the same rules, assembled into the protocol's State for one viewer (src/protocol/types.ts)

create function private.person_json(p public.people) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', p.id, 'name', p.name, 'age', p.age, 'gender', p.gender, 'gender_word', p.gender_word,
    'pronouns', p.pronouns, 'orientation', p.orientation, 'boundaries', to_jsonb(p.boundaries),
    'interests', to_jsonb(p.interests), 'joined', p.joined, 'verified', p.verified))
$$;

create function private.household_json(h public.households, with_contact boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', h.id, 'kind', h.kind, 'display_name', h.display_name,
    'people', coalesce((select jsonb_agg(private.person_json(p) order by p.position, p.id)
                        from public.people p where p.household_id = h.id), '[]'),
    'home_base', h.home_base, 'about', h.about, 'picture', h.picture,
    'picture_kind', h.picture_kind, 'verified', h.verified,
    'last_active', private.iso(h.last_active),
    'example', case when h.example then true end,
    'contact', case when with_contact then (
      select jsonb_strip_nulls(jsonb_build_object('discord', c.discord, 'text', c.text))
      from public.household_contacts c where c.household_id = h.id) end))
$$;

create function private.light_json(l public.lights) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', l.id, 'household_id', l.household_id, 'meet', to_jsonb(l.meet),
    'couple_mix', case when cardinality(l.couple_mix) > 0 then to_jsonb(l.couple_mix) end,
    'open_to', to_jsonb(l.open_to), 'where', to_jsonb(l.places), 'city', l.city,
    'radius_km', l.radius_km, 'other_vr', l.other_vr, 'game', l.game,
    'headline', l.headline, 'note', l.note, 'boundaries', to_jsonb(l.boundaries),
    'when', l.timing, 'status', l.status, 'approvals', l.approvals,
    'written_by', l.written_by, 'posted_via', l.posted_via,
    'created_at', private.iso(l.created_at), 'last_confirmed_at', private.iso(l.last_confirmed_at)))
$$;

create function private.knock_json(k public.knocks) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', k.id, 'light_id', k.light_id, 'from_household_id', k.from_household_id,
    'to_household_id', k.to_household_id, 'reason', k.reason, 'sent_via', k.sent_via,
    'sent_by', k.sent_by, 'created_at', private.iso(k.created_at), 'answers', k.answers,
    'answered_by', k.answered_by, 'answered_at', k.answered_at, 'status', k.status))
$$;

create function private.permission_json(s public.standing_permissions) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', s.id, 'person_id', s.person_id, 'description', s.description, 'match', s.match,
    'goes_with', s.goes_with))
$$;

create function private.mandate_of(person text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'person_id', coalesce(person, ''),
    'may', jsonb_build_object(
      'browse', coalesce(m.browse, false), 'post_lights', coalesce(m.post_lights, false),
      'send_knocks', coalesce(m.send_knocks, false),
      'answer_knocks', coalesce(m.answer_knocks, false)),
    'knocks_per_day', coalesce(m.knocks_per_day, 10))
  from (select 1) as one left join public.mandates m on m.person_id = person
$$;

-- What leaves the database for one viewer. `full` false is the assistant without "browse": only
-- its own porch, mandate and knocks.
create function private.view_for(viewer text, full_view boolean default true) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  vh text := private.household_of(viewer);
begin
  return jsonb_build_object(
    'version', 2,
    'households', coalesce((
      select jsonb_agg(private.household_json(h, private.sees_contact(viewer, h.id))
                       order by h.created_at, h.id)
      from public.households h
      where case when full_view then private.sees_household(viewer, h.id) else h.id = vh end), '[]'),
    'lights', coalesce((
      select jsonb_agg(private.light_json(l) order by l.created_at desc, l.id)
      from public.lights l
      where case when full_view then private.sees_light(viewer, l.id)
                 else l.household_id = vh end), '[]'),
    'knocks', coalesce((
      select jsonb_agg(private.knock_json(k) order by k.created_at desc, k.id)
      from public.knocks k
      where vh is not null and vh in (k.from_household_id, k.to_household_id)), '[]'),
    'permissions', coalesce((
      select jsonb_agg(private.permission_json(s) order by s.created_at, s.id)
      from public.standing_permissions s
      where vh is not null and private.household_of(s.person_id) = vh), '[]'),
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
      where vh is not null and vh in (k.from_household_id, k.to_household_id)
        and k.script is not null), '{}'));
end
$$;

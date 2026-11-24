-- Fixes from the independent review of 2026-11-13.
--
-- 1. send_knock: knocks sent at the same moment (two assistant calls, or the app and the assistant)
--    could each pass the daily limit and the "already knocked" check. The sending household is now
--    locked for the rest of the transaction before anything is checked, so its knocks queue up.
-- 2. Verification: "verify yourself" was one click, and a "verified only" standing permission
--    honoured it, so a stranger could give themselves someone else's automatic yes. Until there is
--    a real identity check, nobody can mark themselves verified. (The fictional example households
--    stay marked as verified: they are part of the demo, not people.)
-- 4. Delete account removes what the person wrote, not only the person: the household's contact
--    handle when they wrote it, the words of their lights, and the reasons of their knocks.
-- 6. A standing permission's match is checked on the way in, so a malformed one cannot break
--    knocks later.

-- ---- 4: who wrote the contact handle ------------------------------------------------------------

alter table public.household_contacts add column written_by text;

create or replace function public.update_profile(
  p_gender text default null, p_gender_word text default null, p_contact text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  g text;
  c text;
begin
  if p_gender is not null then
    g := private.valid_gender(p_gender);
    update public.people set gender = g, gender_word = private.clean_word(g, p_gender_word)
    where id = me.id;
  end if;
  if p_contact is not null then
    c := left(private.trim(p_contact), 120);
    insert into public.household_contacts (household_id, discord, text, written_by)
    values (me.household_id, null, nullif(c, ''), me.id)
    on conflict (household_id) do update
      set discord = null, text = excluded.text, written_by = excluded.written_by;
  end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' changed the porch.');
  return jsonb_build_object('ok', true);
end
$$;

create or replace function private.remove_person(person text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  hh text := private.household_of(person);
  left_people integer;
begin
  if hh is null then return; end if;
  delete from public.people where id = person;
  -- what they wrote goes with them; the records stay, so the others' history still makes sense
  delete from public.household_contacts where household_id = hh and written_by = person;
  update public.lights l set
    headline = 'Written by someone who left', note = '', boundaries = '{}', written_by = null
  where l.household_id = hh and l.written_by = person;
  update public.knocks k set reason = 'Written by someone who has left the street.'
  where k.sent_by = person;
  update public.lights l set
    status = 'off',
    approvals = coalesce((select jsonb_object_agg(e.key, 'waiting')
                          from jsonb_each(l.approvals - person) e), '{}')
  where l.household_id = hh;
  update public.knocks k set
    answers = k.answers - person, answered_by = k.answered_by - person,
    answered_at = k.answered_at - person
  where k.answers ? person;
  update public.knocks k set status = 'withdrawn', script = null
  where k.status = 'waiting' and hh in (k.from_household_id, k.to_household_id);
  delete from public.activity where person_id = person;
  select count(*) into left_people from public.people p where p.household_id = hh and p.joined;
  if left_people = 0 then
    delete from public.households where id = hh;
    return;
  end if;
  update public.households h set
    kind = case (select count(*) from public.people p where p.household_id = hh)
             when 1 then 'single' when 2 then 'couple' else 'group' end
  where h.id = hh;
  perform private.refresh_household(hh);
  perform private.log(hh, null, 'person', 'Someone left the porch. Your lights are off.');
end
$$;

-- ---- 2: no self-claimed verification ------------------------------------------------------------

create or replace function public.verify_person() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
begin
  perform private.mine(a.person_id);
  perform private.fail('not_available',
    'Verification needs a real identity check, which Porchlight does not have yet. Until then nobody can mark themselves verified.');
  return null;
end
$$;

-- ---- 6: a standing permission's match, checked -------------------------------------------------

create or replace function private.valid_match(m jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  k text;
  out jsonb := '{}';
begin
  if m is null or jsonb_typeof(m) = 'null' then return '{}'; end if;
  if jsonb_typeof(m) <> 'object' then
    perform private.fail('bad_input', 'match must be an object with kinds, where and verified_only.');
  end if;
  for k in select jsonb_object_keys(m) loop
    if not (k = any (array['kinds', 'where', 'verified_only'])) then
      perform private.fail('bad_input', 'match may only say kinds, where and verified_only.');
    end if;
  end loop;
  if m ? 'kinds' and jsonb_typeof(m -> 'kinds') <> 'null' then
    out := out || jsonb_build_object('kinds', to_jsonb(
      private.enum_list(m -> 'kinds', array['single', 'couple', 'group'], 'match.kinds')));
  end if;
  if m ? 'where' and jsonb_typeof(m -> 'where') <> 'null' then
    out := out || jsonb_build_object('where', to_jsonb(private.enum_list(m -> 'where',
      array['in_person', 'vrchat', 'resonite', 'chilloutvr', 'second_life', 'other_vr', 'game', 'call'],
      'match.where')));
  end if;
  if m ? 'verified_only' and jsonb_typeof(m -> 'verified_only') <> 'null' then
    if jsonb_typeof(m -> 'verified_only') <> 'boolean' then
      perform private.fail('bad_input', 'match.verified_only must be true or false.');
    end if;
    if (m ->> 'verified_only')::boolean then
      out := out || '{"verified_only": true}';
    end if;
  end if;
  return out;
end
$$;

create or replace function public.add_standing_permission(
  p_description text default null, p_match jsonb default null, p_goes_with text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  partner public.people;
  s public.standing_permissions;
  d text;
begin
  s.id := private.uid('sp');
  s.person_id := me.id;
  s.created_at := now();
  if p_goes_with is not null and p_goes_with <> '' then
    select * into partner from public.people where id = p_goes_with and household_id = me.household_id;
    if not found or partner.id = me.id then
      perform private.fail('bad_input', 'Your yes can only go with a partner on your own porch.');
    end if;
    if exists (select 1 from public.standing_permissions x where x.person_id = me.id and x.goes_with = partner.id) then
      perform private.fail('bad_input', 'Your yes already goes with ' || partner.name || '''s.');
    end if;
    s.goes_with := partner.id;
    s.description := 'My yes goes with ' || partner.name || '''s yes for knocks that fit our light.';
  else
    d := private.trim(p_description);
    if d = '' then perform private.fail('bad_input', 'Describe the permission in a few words.'); end if;
    s.description := left(d, 140);
    s.match := private.valid_match(p_match);
  end if;
  insert into public.standing_permissions values (s.*);
  perform private.log(me.household_id, me.id, a.door, me.name || ' added a standing permission.');
  return private.permission_json(s);
end
$$;

-- ---- 1: one knock at a time per household --------------------------------------------------------

create or replace function public.send_knock(p_light_id text, p_reason text, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
  src public.households;
  dst public.households;
  l public.lights;
  k public.knocks;
  reason text;
  fit private.fit;
  per_day integer;
  p public.people;
  i integer := 0;
  script jsonb := '{}';
begin
  perform private.settle();
  a := private.actor(p_key);
  perform private.require_may(a, 'send_knocks', 'send knocks');
  reason := private.validate_reason(p_reason);
  me := private.mine(a.person_id);
  select * into src from public.households where id = me.household_id;
  -- every knock of this household waits here for the one before it, so the daily limit and the
  -- "already knocked" check below see each other's knocks (an advisory lock, not a row lock, so it
  -- never waits on the activity log's update of a household)
  perform pg_advisory_xact_lock(hashtext('porchlight:knock:' || src.id));
  select * into l from public.lights where id = p_light_id;
  if found then select * into dst from public.households where id = l.household_id; end if;
  if l.id is null or dst.id is null then
    perform private.fail('not_found', 'There is no light ' || coalesce(p_light_id, '') || '.');
  end if;
  if dst.id = src.id then perform private.fail('own_light', 'You cannot knock on your own light.'); end if;
  if not private.is_live(l) then
    perform private.fail('light_not_live', case when private.is_stale(l)
      then 'That light has gone quiet and is waiting to be confirmed.'
      else 'That light is not on the street.' end);
  end if;
  -- Knocking shows the knocking household to the other side, so it needs a light of its own that
  -- everyone on the porch approved: nobody is shown without their own yes.
  if not exists (select 1 from private.live_lights_of(src.id)) then
    perform private.fail('no_light', case when (select count(*) from public.people x where x.household_id = src.id) > 1
      then 'Your porch needs a light on the street before it can knock, approved by everyone on it.'
      else 'Turn on a light of your own first: knocking shows you to the other side.' end);
  end if;
  fit := private.fits_viewer(l, src.id);
  if not fit.fits then
    perform private.fail('does_not_fit', 'This light does not fit you: ' || fit.reason);
  end if;
  if exists (select 1 from public.knocks x where x.light_id = l.id and x.from_household_id = src.id
             and x.status in ('waiting', 'door_open')) then
    perform private.fail('already_knocked', 'Your household already knocked on this light.');
  end if;
  per_day := coalesce((select m.knocks_per_day from public.mandates m where m.person_id = me.id), 10);
  if private.knocks_left(src.id, me.id) <= 0 then
    perform private.fail('daily_limit', 'The daily limit of ' || per_day
      || ' knocks is used up. The limit counts knocks through the app and through the assistant together.');
  end if;

  k.id := private.uid('kn');
  k.light_id := l.id;
  k.from_household_id := src.id;
  k.to_household_id := dst.id;
  k.reason := reason;
  k.sent_via := a.door;
  k.sent_by := me.id;
  k.created_at := now();
  k.answers := (select jsonb_object_agg(x.id, 'waiting') from public.people x
                where x.household_id in (src.id, dst.id));
  k.answered_by := '{}';
  k.answered_at := '{}';
  k.status := 'waiting';
  -- Through the app, whoever presses Knock gives their own yes, and only theirs. An assistant gives
  -- none: a person must say yes (rule 3), unless a standing permission covers it.
  if a.door = 'person' then k := private.set_answer(k, me.id, 'yes', 'person', now()); end if;
  for p in select * from public.people x where x.household_id = src.id order by x.position, x.id loop
    if k.answers ->> p.id = 'waiting' and private.permission_covers(p.id, dst.id, l) is not null then
      k := private.set_answer(k, p.id, 'yes', 'standing_permission', now());
    end if;
  end loop;
  for p in select * from public.people x where x.household_id = dst.id order by x.position, x.id loop
    if private.permission_covers(p.id, src.id, l) is not null then
      k := private.set_answer(k, p.id, 'yes', 'standing_permission', now());
    end if;
  end loop;
  k := private.apply_goes_with(k);
  -- Example households answer a few seconds after the knocking side is done.
  if dst.example then
    for p in select * from public.people x where x.household_id = dst.id order by x.position, x.id loop
      if k.answers ->> p.id = 'waiting' then
        script := script || jsonb_build_object(p.id, jsonb_build_object(
          'answer', coalesce(dst.example_reply, 'yes'), 'after_ms', 2500 + i * 1500));
        i := i + 1;
      end if;
    end loop;
    if script <> '{}'::jsonb then k.script := script; end if;
  end if;
  insert into public.knocks values (k.*);
  perform private.log(src.id, me.id, a.door, me.name || ' knocked on ' || dst.display_name || '''s light.');
  if not dst.example then
    perform private.log(dst.id, null, a.door, src.display_name || ' knocked.');
  end if;
  return private.knock_json(k);
end
$$;

-- create or replace keeps the grants of 0005; the new helper is internal only
revoke all on function private.valid_match(jsonb) from public, anon, authenticated;

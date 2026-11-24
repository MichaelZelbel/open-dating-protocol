-- Every action of the protocol, once, in the database (the SQL twin of src/protocol/ops.ts).
--
-- Each public function acts for exactly one person: the signed-in person (door "person"), or, when
-- it takes `p_key` and one is given, the person whose assistant key that is (door "assistant").
-- The app and the MCP server call the same functions, so the two doors cannot drift apart: same
-- checks, same limits, same records. The three things only a person can do (verify, change the
-- mandate, give a final yes without a standing permission) and everything that belongs to a
-- person's own account have no `p_key` at all.
--
-- The functions are SECURITY DEFINER (they write tables nobody may write directly) with an empty
-- search path, and check everything themselves.

create type private.actor as (person_id text, door text, user_id uuid);

-- ---------------------------------------------------------------------------------------------
-- who acts

create function private.key_hash(k text) returns text
language sql immutable set search_path = '' as $$
  select encode(extensions.digest(k, 'sha256'), 'hex')
$$;

create function private.actor(p_key text) returns private.actor
language plpgsql stable security definer set search_path = '' as $$
declare
  a private.actor;
begin
  if p_key is not null and p_key <> '' then
    if char_length(p_key) > 200 then
      perform private.fail('bad_key', 'This assistant address does not work (any more). Make a new one on Your porch in the app.');
    end if;
    select ac.person_id, 'assistant', ac.user_id into a
    from public.assistant_keys k join public.accounts ac on ac.user_id = k.user_id
    where k.key_hash = private.key_hash(p_key);
    if a.person_id is null then
      perform private.fail('bad_key', 'This assistant address does not work (any more). Make a new one on Your porch in the app.');
    end if;
    return a;
  end if;
  select ac.person_id, 'person', ac.user_id into a
  from public.accounts ac where ac.user_id = auth.uid();
  if a.person_id is null then
    perform private.fail('not_signed_in', 'Sign in first. Your session may have ended.');
  end if;
  return a;
end
$$;

-- The acting person, who must have a porch.
create function private.mine(person text) returns public.people
language plpgsql stable security definer set search_path = '' as $$
declare
  p public.people;
begin
  select * into p from public.people where id = person;
  if not found then
    perform private.fail('no_household', 'You have no porch yet. Turn on your first light to set one up.');
  end if;
  return p;
end
$$;

create function private.require_may(a private.actor, what text, label text) returns void
language plpgsql stable security definer set search_path = '' as $$
declare
  allowed boolean;
begin
  if a.door <> 'assistant' then return; end if;
  select case what
           when 'browse' then m.browse when 'post_lights' then m.post_lights
           when 'send_knocks' then m.send_knocks when 'answer_knocks' then m.answer_knocks
         end
    into allowed
  from public.mandates m where m.person_id = a.person_id;
  if not coalesce(allowed, false) then
    perform private.fail('not_permitted', 'Your person has not allowed the assistant to ' || label
      || '. Only they can change that, on Your porch in the app.');
  end if;
end
$$;

create function private.require_person(a private.actor, what text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if a.door = 'assistant' then
    perform private.fail('only_a_person', 'Only a person can ' || what || '. Ask your person to do it in the app.');
  end if;
end
$$;

create function private.log(hh text, person text, door text, msg text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.activity (id, door, household_id, person_id, text)
  values (private.uid('act'), door, hh, person, msg);
  delete from public.activity a
  where a.household_id = hh
    and a.id not in (select x.id from public.activity x where x.household_id = hh
                     order by x.at desc, x.seq desc limit 40);
  update public.households set last_active = now() where id = hh;
end
$$;

create function private.display_name(hh text) returns text
language sql stable security definer set search_path = '' as $$
  select private.join_list(array(select p.name from public.people p
                                 where p.household_id = hh order by p.position, p.id))
$$;

-- every person joined and verified
create function private.refresh_household(hh text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.households h set
    verified = not exists (select 1 from public.people p
                           where p.household_id = hh and not (p.joined and p.verified)),
    display_name = case when h.example then h.display_name else private.display_name(hh) end
  where h.id = hh;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- answers

create function private.evaluate(answers jsonb, status text) returns text
language sql immutable set search_path = '' as $$
  select case
    when status = 'withdrawn' then status
    when exists (select 1 from jsonb_each_text(answers) e where e.value = 'no') then 'declined'
    when exists (select 1 from jsonb_each_text(answers))
         and not exists (select 1 from jsonb_each_text(answers) e where e.value <> 'yes')
      then 'door_open'
    else 'waiting'
  end
$$;

create function private.set_answer(k public.knocks, person text, answer text, by text, at timestamptz)
returns public.knocks
language plpgsql immutable set search_path = '' as $$
begin
  k.answers := k.answers || jsonb_build_object(person, answer);
  k.answered_by := k.answered_by || jsonb_build_object(person, by);
  k.answered_at := k.answered_at || jsonb_build_object(person, private.iso(at));
  k.status := private.evaluate(k.answers, k.status);
  return k;
end
$$;

-- A person's v1 standing permission that covers a knock with `other` on light `l`, or null.
create function private.permission_covers(person text, other text, l public.lights) returns text
language sql stable security definer set search_path = '' as $$
  select s.id
  from public.standing_permissions s join public.households o on o.id = other
  where s.person_id = person and s.match is not null
    and (jsonb_typeof(s.match -> 'kinds') is distinct from 'array'
         or o.kind in (select jsonb_array_elements_text(s.match -> 'kinds')))
    and (jsonb_typeof(s.match -> 'where') is distinct from 'array'
         or exists (select 1 from jsonb_array_elements_text(s.match -> 'where') w
                    where w = any (l.places)))
    and (coalesce((s.match ->> 'verified_only')::boolean, false) = false or o.verified)
  order by s.created_at, s.id
  limit 1
$$;

-- "For knocks that fit our light": a knock on our own light, or our knock on a light that fits one
-- of our live lights both ways.
create function private.knock_fits_our_light(k public.knocks, hh text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  l public.lights;
begin
  select * into l from public.lights where id = k.light_id;
  if not found then return false; end if;
  if k.to_household_id = hh then return l.household_id = hh; end if;
  if k.from_household_id <> hh then return false; end if;
  return exists (select 1 from private.live_lights_of(hh) m where (private.lights_match(l, m)).fits);
end
$$;

-- A person's own "my yes goes with X's yes" answers for them once X said yes. Runs until nothing
-- changes, so chains settle too. Only ever for the person who set it.
create function private.apply_goes_with(k public.knocks) returns public.knocks
language plpgsql stable security definer set search_path = '' as $$
declare
  s public.standing_permissions;
  hh text;
  changed boolean;
begin
  loop
    exit when k.status <> 'waiting';
    changed := false;
    for s in select * from public.standing_permissions x
             where x.goes_with is not null and k.answers ? x.person_id
             order by x.created_at, x.id loop
      continue when coalesce(k.answers ->> s.person_id, '') <> 'waiting'
                 or coalesce(k.answers ->> s.goes_with, '') <> 'yes';
      hh := private.household_of(s.person_id);
      continue when hh is null or private.household_of(s.goes_with) is distinct from hh;
      continue when not private.knock_fits_our_light(k, hh);
      k := private.set_answer(k, s.person_id, 'yes', 'goes_with:' || s.goes_with, now());
      changed := true;
      exit when k.status <> 'waiting';
    end loop;
    exit when not changed;
  end loop;
  return k;
end
$$;

create function private.save_answers(k public.knocks) returns void
language sql security definer set search_path = '' as $$
  update public.knocks set answers = k.answers, answered_by = k.answered_by,
    answered_at = k.answered_at, status = k.status, script = k.script
  where id = k.id
$$;

-- Scripted replies of example households whose time has come (once everyone on the knocking side
-- said yes). Called before every read, so both doors see the same, settled street.
create function private.settle() returns void
language plpgsql security definer set search_path = '' as $$
declare
  k public.knocks;
  side text[];
  done_at timestamptz;
  pid text;
  reply jsonb;
  due timestamptz;
  changed boolean;
  script jsonb;
begin
  for k in select * from public.knocks x where x.script is not null and x.status = 'waiting'
           for update skip locked loop
    side := array(select p.id from public.people p
                  where p.household_id = k.from_household_id and k.answers ? p.id);
    continue when cardinality(side) = 0
      or exists (select 1 from unnest(side) s where k.answers ->> s <> 'yes');
    done_at := (select max(coalesce((k.answered_at ->> s)::timestamptz, k.created_at))
                from unnest(side) s);
    changed := false;
    script := k.script;
    for pid, reply in select e.key, e.value from jsonb_each(k.script) e loop
      if coalesce(k.answers ->> pid, '') <> 'waiting' then
        script := script - pid;
        changed := true;
        continue;
      end if;
      due := done_at + ((reply ->> 'after_ms')::integer * interval '1 millisecond');
      if due <= now() then
        k := private.set_answer(k, pid, reply ->> 'answer', 'person', due);
        script := script - pid;
        changed := true;
      end if;
    end loop;
    if changed then
      k.script := case when script = '{}'::jsonb then null else script end;
      perform private.save_answers(k);
    end if;
  end loop;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- checking what people type

create function private.try_ts(s text) returns timestamptz
language plpgsql immutable set search_path = '' as $$
begin
  return s::timestamptz;
exception when others then
  return null;
end
$$;

create function private.enum_list(v jsonb, allowed text[], name text) returns text[]
language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(v) is distinct from 'array' or jsonb_array_length(v) = 0
     or exists (select 1 from jsonb_array_elements(v) e
                where jsonb_typeof(e) <> 'string' or not ((e #>> '{}') = any (allowed))) then
    perform private.fail('bad_input', name || ' needs at least one of ' || array_to_string(allowed, ', ') || '.');
  end if;
  return array(select t.x from (select e #>> '{}' as x, min(o) as o
                                from jsonb_array_elements(v) with ordinality as u(e, o)
                                group by e #>> '{}') t order by t.o);
end
$$;

create function private.validate_when(w jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  a timestamptz;
  b timestamptz;
begin
  if w is null or jsonb_typeof(w) = 'null' then return '{"kind":"open"}'; end if;
  if jsonb_typeof(w) <> 'object' then
    perform private.fail('bad_input', 'when.kind must be "open", "window" or "now".');
  end if;
  if w ->> 'kind' = 'open' then return '{"kind":"open"}'; end if;
  if w ->> 'kind' = 'now' then
    a := private.try_ts(w ->> 'until');
    if a is null or a <= now() then
      perform private.fail('bad_input', 'when.until must be a time in the future.');
    end if;
    return jsonb_build_object('kind', 'now', 'until', private.iso(a));
  end if;
  if w ->> 'kind' = 'window' then
    a := private.try_ts(w ->> 'from');
    b := private.try_ts(w ->> 'to');
    if a is null or b is null or b <= a then
      perform private.fail('bad_input', 'A window needs a start and a later end (ISO dates).');
    end if;
    if b <= now() then perform private.fail('bad_input', 'The window has already ended.'); end if;
    return jsonb_build_object('kind', 'window', 'from', private.iso(a), 'to', private.iso(b));
  end if;
  perform private.fail('bad_input', 'when.kind must be "open", "window" or "now".');
  return null;
end
$$;

-- The "open to" choices that make sense for this household and this "who to meet".
create function private.open_to_choices(kind text, meet text[]) returns text[]
language sql immutable set search_path = '' as $$
  select case when kind = 'single' then
    array(select o from unnest(array['friendship', 'talk_flirt', 'dating', 'casual', 'serious',
                                     'meet_couple', 'group_fun']) with ordinality as t(o, n)
          where (o <> 'meet_couple' or 'couples' = any (meet))
            and (o <> 'group_fun' or 'groups' = any (meet))
          order by n)
  else
    array(select o from unnest(array['social', 'friendship', 'flirting', 'soft_swap', 'full_swap',
                                     'same_room', 'invite_single']) with ordinality as t(o, n)
          where o <> 'invite_single' or meet && array['women', 'men', 'nonbinary']
          order by n)
  end
$$;

-- A light's fields from what was typed, or a refusal in plain words.
create function private.validate_light(input jsonb, hh public.households) returns public.lights
language plpgsql stable set search_path = '' as $$
declare
  l public.lights;
  allowed text[];
  v text;
begin
  if jsonb_typeof(input) is distinct from 'object' then
    perform private.fail('bad_input', 'A light needs who to meet, what you are open to, where and a headline.');
  end if;
  l.meet := private.enum_list(input -> 'meet', array['women', 'men', 'nonbinary', 'couples', 'groups'], 'meet');
  allowed := private.open_to_choices(hh.kind, l.meet);
  if jsonb_typeof(input -> 'open_to') is distinct from 'array'
     or jsonb_array_length(input -> 'open_to') = 0
     or exists (select 1 from jsonb_array_elements(input -> 'open_to') e
                where jsonb_typeof(e) <> 'string' or not ((e #>> '{}') = any (allowed))) then
    perform private.fail('bad_input', 'open_to needs at least one of ' || array_to_string(allowed, ', ')
      || ' (for a ' || hh.kind || ' household meeting ' || array_to_string(l.meet, ', ') || ').');
  end if;
  l.open_to := private.enum_list(input -> 'open_to', allowed, 'open_to');
  l.places := private.enum_list(input -> 'where',
    array['in_person', 'vrchat', 'resonite', 'chilloutvr', 'second_life', 'other_vr', 'game', 'call'],
    'where');
  l.headline := private.trim(input ->> 'headline');
  if char_length(l.headline) < 3 then perform private.fail('bad_input', 'Give your light a headline.'); end if;
  if char_length(l.headline) > 80 then
    perform private.fail('bad_input', 'Keep the headline under 80 characters.');
  end if;
  l.note := private.trim(input ->> 'note');
  if char_length(l.note) > 400 then
    perform private.fail('bad_input', 'Keep the few lines under 400 characters.');
  end if;
  l.boundaries := case when jsonb_typeof(input -> 'boundaries') = 'array' then
    array(select b from (select left(private.trim(e #>> '{}'), 60) as b, o
                         from jsonb_array_elements(input -> 'boundaries') with ordinality as u(e, o)) t
          where b <> '' order by o limit 12)
    else '{}' end;
  l.timing := private.validate_when(input -> 'when');
  if 'couples' = any (l.meet) and jsonb_typeof(input -> 'couple_mix') = 'array'
     and jsonb_array_length(input -> 'couple_mix') > 0 then
    l.couple_mix := private.enum_list(input -> 'couple_mix', array['woman_man', 'two_women', 'two_men'], 'couple_mix');
  end if;
  if 'in_person' = any (l.places) then
    v := left(private.trim(input ->> 'city'), 80);
    if v = '' then perform private.fail('bad_input', 'Meeting in person needs a city.'); end if;
    l.city := v;
    if jsonb_typeof(input -> 'radius_km') = 'number' then
      l.radius_km := greatest(1, least(500, round((input ->> 'radius_km')::numeric)));
    end if;
  end if;
  if 'other_vr' = any (l.places) then
    v := left(private.trim(input ->> 'other_vr'), 80);
    if v = '' then perform private.fail('bad_input', 'Name the other VR world.'); end if;
    l.other_vr := v;
  end if;
  if 'game' = any (l.places) then
    v := left(private.trim(input ->> 'game'), 100);
    if v = '' then perform private.fail('bad_input', 'Say which game, and which server or world.'); end if;
    l.game := v;
  end if;
  return l;
end
$$;

create function private.validate_reason(reason text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  r text := private.trim(reason);
  n integer := char_length(private.trim(reason));
begin
  if n = 0 then
    perform private.fail('reason_required', 'A knock needs a reason: say in your own words why you are knocking.');
  end if;
  if n < 20 then
    perform private.fail('reason_too_short', 'Give a bit more: the reason needs at least 20 characters (it has ' || n || ').');
  end if;
  if n > 280 then
    perform private.fail('reason_too_long', 'Keep it shorter: the reason can have at most 280 characters (it has ' || n || ').');
  end if;
  return r;
end
$$;

create function private.valid_gender(g text) returns text
language plpgsql immutable set search_path = '' as $$
begin
  if g is null or not (g = any (array['woman', 'man', 'nonbinary', 'other'])) then
    perform private.fail('bad_input', 'gender must be one of woman, man, nonbinary, other.');
  end if;
  return g;
end
$$;

create function private.clean_word(g text, word text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  w text := left(private.trim(word), 40);
begin
  if g <> 'other' then return null; end if;
  if w = '' then perform private.fail('bad_input', 'Say the word you use for yourself.'); end if;
  return w;
end
$$;

create function private.knocks_left(hh text, person text) returns integer
language sql stable security definer set search_path = '' as $$
  select greatest(0, coalesce((select m.knocks_per_day from public.mandates m where m.person_id = person), 10)
    - (select count(*)::integer from public.knocks k
       where k.from_household_id = hh and k.created_at > now() - interval '1 day'))
$$;

-- ---------------------------------------------------------------------------------------------
-- households

create function private.approvals_for(hh text, writer text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(p.id, case when p.id = writer then 'yes' else 'waiting' end), '{}')
  from public.people p where p.household_id = hh
$$;

create function private.ensure_invites(hh text, inviter text) returns void
language sql security definer set search_path = '' as $$
  insert into public.invites (person_id, token, household_id, invited_by)
  select p.id,
         translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/', '-_'),
         hh, inviter
  from public.people p
  where p.household_id = hh and not p.joined
  on conflict (person_id) do nothing
$$;

-- Makes the acting person's household. Partners are invited, not joined: they show as "invited,
-- not joined yet" until they open their invite link and make their own login.
create function private.setup_household(a private.actor, input jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  acc public.accounts;
  kind text := input ->> 'kind';
  partners jsonb := coalesce(input -> 'partners', '[]');
  n integer;
  g text;
  hh text := private.uid('hh');
  pr jsonb;
  pos integer := 1;
  pname text;
  pg text;
begin
  perform private.require_person(a, 'set up a household');
  if private.household_of(a.person_id) is not null then
    perform private.fail('has_household', 'You already have a porch. Change it on Your porch.');
  end if;
  if kind is null or not (kind = any (array['single', 'couple', 'group'])) then
    perform private.fail('bad_input', 'Choose who is coming.');
  end if;
  if jsonb_typeof(partners) <> 'array' then perform private.fail('bad_input', 'Choose who is coming.'); end if;
  n := jsonb_array_length(partners);
  if kind = 'single' and n <> 0 then perform private.fail('bad_input', 'Just you: no partners.'); end if;
  if kind = 'couple' and n <> 1 then perform private.fail('bad_input', 'A couple is you and one partner.'); end if;
  if kind = 'group' and (n < 2 or n > 5) then
    perform private.fail('bad_input', 'A group is you and two to five more people.');
  end if;
  g := private.valid_gender(input -> 'me' ->> 'gender');
  select * into acc from public.accounts where person_id = a.person_id;
  insert into public.households (id, kind, display_name) values (hh, kind, acc.name);
  insert into public.people (id, household_id, position, name, age, gender, gender_word, joined)
  values (a.person_id, hh, 0, acc.name, acc.age, g,
          private.clean_word(g, input -> 'me' ->> 'gender_word'), true);
  for pr in select e from jsonb_array_elements(partners) e loop
    pname := left(private.trim(pr ->> 'name'), 40);
    if pname = '' then perform private.fail('bad_input', 'Every partner needs a name.'); end if;
    pg := private.valid_gender(pr ->> 'gender');
    insert into public.people (id, household_id, position, name, age, gender, gender_word, joined)
    values (private.uid('p'), hh, pos, pname, 0, pg, private.clean_word(pg, pr ->> 'gender_word'), false);
    pos := pos + 1;
  end loop;
  perform private.refresh_household(hh);
  perform private.ensure_invites(hh, a.person_id);
  perform private.log(hh, a.person_id, a.door, 'Set up the porch.');
  return hh;
end
$$;

-- Delete account: the person goes; the household carries on with whoever is left. Its lights go
-- off and ask the people left again; its waiting knocks are withdrawn, because the people who
-- agreed to them changed.
create function private.remove_person(person text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  hh text := private.household_of(person);
  left_people integer;
begin
  if hh is null then return; end if;
  delete from public.people where id = person;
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

-- ---------------------------------------------------------------------------------------------
-- public: lights (both doors where the MCP server offers them)

create function public.turn_on_light(p_light jsonb, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  hh public.households;
  l public.lights;
  n integer;
begin
  perform private.require_may(a, 'post_lights', 'turn on lights');
  me := private.mine(a.person_id);
  select * into hh from public.households where id = me.household_id;
  l := private.validate_light(p_light, hh);
  l.id := private.uid('li');
  l.household_id := hh.id;
  l.status := 'on';
  l.approvals := private.approvals_for(hh.id, me.id);
  l.written_by := me.id;
  l.posted_via := a.door;
  l.created_at := now();
  l.last_confirmed_at := now();
  insert into public.lights values (l.*);
  select count(*) into n from public.people p where p.household_id = hh.id;
  perform private.log(hh.id, me.id, a.door, case when n > 1
    then me.name || ' wrote a light: ' || l.headline || '. It waits for everyone''s yes.'
    else 'Turned on a light: ' || l.headline || '.' end);
  return private.light_json(l);
end
$$;

create function private.own_light(hh text, light_id text) returns public.lights
language plpgsql stable security definer set search_path = '' as $$
declare
  l public.lights;
begin
  select * into l from public.lights where id = light_id;
  if not found then perform private.fail('not_found', 'There is no light ' || coalesce(light_id, '') || '.'); end if;
  if l.household_id <> hh then perform private.fail('not_yours', 'That light belongs to someone else.'); end if;
  return l;
end
$$;

-- A change by one person needs everyone else's yes again.
create function public.edit_light(p_light_id text, p_light jsonb, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  hh public.households;
  l public.lights;
  n public.lights;
begin
  perform private.require_may(a, 'post_lights', 'change lights');
  me := private.mine(a.person_id);
  select * into hh from public.households where id = me.household_id;
  l := private.own_light(hh.id, p_light_id);
  n := private.validate_light(p_light, hh);
  update public.lights set
    meet = n.meet, couple_mix = n.couple_mix, open_to = n.open_to, places = n.places,
    city = n.city, radius_km = n.radius_km, other_vr = n.other_vr, game = n.game,
    headline = n.headline, note = n.note, boundaries = n.boundaries, timing = n.timing,
    approvals = private.approvals_for(hh.id, me.id), written_by = me.id, posted_via = a.door,
    last_confirmed_at = now()
  where id = l.id
  returning * into l;
  perform private.log(hh.id, me.id, a.door, me.name || ' changed a light: ' || l.headline || '.');
  return private.light_json(l);
end
$$;

-- Approving a light a partner wrote: a person's own yes, never an assistant's.
create function public.answer_light(p_light_id text, p_answer text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people;
  l public.lights;
begin
  if p_answer is null or not (p_answer = any (array['yes', 'no'])) then
    perform private.fail('bad_input', 'answer must be "yes" or "no".');
  end if;
  me := private.mine(a.person_id);
  l := private.own_light(me.household_id, p_light_id);
  update public.lights set approvals = approvals || jsonb_build_object(me.id, p_answer)
  where id = l.id returning * into l;
  perform private.log(me.household_id, me.id, a.door, case when p_answer = 'yes'
    then me.name || ' approved a light: ' || l.headline || '.'
    else me.name || ' said no to a light: ' || l.headline || '.' end);
  return private.light_json(l);
end
$$;

create function private.light_switch(p_key text, light_id text, what text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  l public.lights;
begin
  perform private.require_may(a, 'post_lights', case what when 'off' then 'turn off lights'
    when 'on' then 'turn on lights' else 'confirm lights' end);
  me := private.mine(a.person_id);
  l := private.own_light(me.household_id, light_id);
  if what = 'off' then
    update public.lights set status = 'off' where id = l.id returning * into l;
    perform private.log(me.household_id, me.id, a.door, 'Turned off a light: ' || l.headline || '.');
  elsif what = 'on' then
    update public.lights set status = 'on', last_confirmed_at = now() where id = l.id returning * into l;
    perform private.log(me.household_id, me.id, a.door, 'Turned a light back on: ' || l.headline || '.');
  else
    update public.lights set last_confirmed_at = now() where id = l.id returning * into l;
    perform private.log(me.household_id, me.id, a.door, 'Confirmed a light is still on: ' || l.headline || '.');
  end if;
  return private.light_json(l);
end
$$;

create function public.turn_off_light(p_light_id text, p_key text default null) returns jsonb
language sql security definer set search_path = '' as $$
  select private.light_switch(p_key, p_light_id, 'off')
$$;

create function public.turn_back_on(p_light_id text, p_key text default null) returns jsonb
language sql security definer set search_path = '' as $$
  select private.light_switch(p_key, p_light_id, 'on')
$$;

create function public.confirm_light(p_light_id text, p_key text default null) returns jsonb
language sql security definer set search_path = '' as $$
  select private.light_switch(p_key, p_light_id, 'confirm')
$$;

-- ---------------------------------------------------------------------------------------------
-- public: knocks

create function public.send_knock(p_light_id text, p_reason text, p_key text default null) returns jsonb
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

create function public.answer_knock(
  p_knock_id text, p_answer text, p_person_id text default null, p_key text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
  k public.knocks;
  l public.lights;
  other text;
  covering text;
begin
  perform private.settle();
  a := private.actor(p_key);
  perform private.require_may(a, 'answer_knocks', 'answer knocks');
  if p_answer is null or not (p_answer = any (array['yes', 'no'])) then
    perform private.fail('bad_input', 'answer must be "yes" or "no".');
  end if;
  if p_person_id is not null and p_person_id <> a.person_id then
    perform private.fail('not_your_person', case when a.door = 'assistant'
      then 'An assistant acts for exactly one person and can only give that person''s answer. Everyone else answers for themselves.'
      else 'You can only answer for yourself. Everyone else answers for themselves.' end);
  end if;
  me := private.mine(a.person_id);
  select * into k from public.knocks where id = p_knock_id for update;
  if not found then perform private.fail('not_found', 'There is no knock ' || coalesce(p_knock_id, '') || '.'); end if;
  if not (k.answers ? me.id) then perform private.fail('not_in_knock', 'You are not part of this knock.'); end if;
  if k.status <> 'waiting' then
    perform private.fail('not_waiting', 'This knock is already ' || replace(k.status, '_', ' ') || '.');
  end if;
  if k.answers ->> me.id <> 'waiting' then
    perform private.fail('already_answered', me.name || ' already answered.');
  end if;
  other := case when k.from_household_id = me.household_id then k.to_household_id else k.from_household_id end;
  select * into l from public.lights where id = k.light_id;
  if found then covering := private.permission_covers(me.id, other, l); end if;
  if a.door = 'assistant' and p_answer = 'yes' and covering is null then
    perform private.fail('only_a_person', 'Only ' || me.name || ' can give this yes, because no standing permission covers it. Ask '
      || me.name || ' to answer in the app. A no is always fine to give.');
  end if;
  k := private.set_answer(k, me.id, p_answer,
    case when a.door = 'person' then 'person' else 'standing_permission' end, now());
  if p_answer = 'yes' then k := private.apply_goes_with(k); end if;
  perform private.save_answers(k);
  perform private.log(me.household_id, me.id, a.door, case when p_answer = 'yes'
    then me.name || ' said yes to a knock' || case when a.door = 'assistant' then ' (standing permission)' else '' end || '.'
    else me.name || ' said not this time to a knock.' end);
  return private.knock_json(k);
end
$$;

create function public.withdraw_knock(p_knock_id text, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
  k public.knocks;
begin
  perform private.settle();
  a := private.actor(p_key);
  perform private.require_may(a, 'send_knocks', 'withdraw knocks');
  me := private.mine(a.person_id);
  select * into k from public.knocks where id = p_knock_id and from_household_id = me.household_id for update;
  if not found then perform private.fail('not_found', 'There is no knock of yours with that id.'); end if;
  if k.status <> 'waiting' then perform private.fail('not_waiting', 'Only a waiting knock can be withdrawn.'); end if;
  update public.knocks set status = 'withdrawn', script = null where id = k.id returning * into k;
  perform private.log(me.household_id, me.id, a.door, 'Withdrew a knock.');
  return private.knock_json(k);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- public: only a person can do these, and only for themselves (no p_key)

create function public.set_mandate(p_may jsonb default null, p_knocks_per_day numeric default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  b boolean;
begin
  insert into public.mandates (person_id) values (me.id) on conflict (person_id) do nothing;
  if jsonb_typeof(p_may) = 'object' then
    update public.mandates m set
      browse = case when jsonb_typeof(p_may -> 'browse') = 'boolean' then (p_may ->> 'browse')::boolean else m.browse end,
      post_lights = case when jsonb_typeof(p_may -> 'post_lights') = 'boolean' then (p_may ->> 'post_lights')::boolean else m.post_lights end,
      send_knocks = case when jsonb_typeof(p_may -> 'send_knocks') = 'boolean' then (p_may ->> 'send_knocks')::boolean else m.send_knocks end,
      answer_knocks = case when jsonb_typeof(p_may -> 'answer_knocks') = 'boolean' then (p_may ->> 'answer_knocks')::boolean else m.answer_knocks end
    where m.person_id = me.id;
  end if;
  if p_knocks_per_day is not null then
    update public.mandates set knocks_per_day = greatest(0, least(50, round(p_knocks_per_day)))
    where person_id = me.id;
  end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' changed what their assistant may do.');
  return private.mandate_of(me.id);
end
$$;

create function public.verify_person() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
begin
  update public.people set verified = true where id = me.id;
  perform private.refresh_household(me.household_id);
  perform private.log(me.household_id, me.id, a.door, me.name || ' verified (demo).');
  return jsonb_build_object('ok', true);
end
$$;

create function public.add_standing_permission(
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
    s.match := case when jsonb_typeof(p_match) = 'object' then p_match else '{}'::jsonb end;
  end if;
  insert into public.standing_permissions values (s.*);
  perform private.log(me.household_id, me.id, a.door, me.name || ' added a standing permission.');
  return private.permission_json(s);
end
$$;

create function public.remove_standing_permission(p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
begin
  delete from public.standing_permissions where id = p_id and person_id = me.id;
  if not found then
    perform private.fail('not_found', 'You have no such permission. Only its owner can remove one.');
  end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' removed a standing permission.');
  return jsonb_build_object('ok', true);
end
$$;

-- A person changes their own "I am", and the household's contact for open doors.
create function public.update_profile(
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
    insert into public.household_contacts (household_id, discord, text)
    values (me.household_id, null, nullif(c, ''))
    on conflict (household_id) do update set discord = null, text = excluded.text;
  end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' changed the porch.');
  return jsonb_build_object('ok', true);
end
$$;

-- The wizard's last step: set up the household if the person has none, then write the light (or
-- change the one being edited). One transaction: a refused light leaves no half-made household.
create function public.finish_wizard(
  p_household jsonb default null, p_light jsonb default null, p_edit_light_id text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
begin
  perform private.settle();
  if private.household_of(a.person_id) is null then
    if p_household is null or jsonb_typeof(p_household) <> 'object' then
      perform private.fail('no_household', 'Say who is coming to the porch first.');
    end if;
    perform private.setup_household(a, p_household);
  end if;
  if p_edit_light_id is not null then
    return public.edit_light(p_edit_light_id, p_light);
  end if;
  return public.turn_on_light(p_light);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- public: account, invites and the assistant key

create function public.my_account() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'person_id', a.person_id, 'name', a.name, 'email', u.email, 'age', a.age,
    'household_id', private.household_of(a.person_id),
    'has_assistant_key', exists (select 1 from public.assistant_keys k where k.user_id = a.user_id))
  from public.accounts a join auth.users u on u.id = a.user_id
  where a.user_id = auth.uid()
$$;

-- One personal invite link per partner who has not joined yet (made here when missing).
create function public.my_invites() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  hh text := private.household_of(a.person_id);
begin
  if hh is null then return '[]'; end if;
  perform private.ensure_invites(hh, a.person_id);
  return coalesce((
    select jsonb_agg(jsonb_build_object('person_id', p.id, 'name', p.name, 'token', i.token)
                     order by p.position, p.id)
    from public.people p join public.invites i on i.person_id = p.id
    where p.household_id = hh and not p.joined), '[]');
end
$$;

create function private.dead_invite() returns void
language sql set search_path = '' as $$
  select private.fail('invite_used', 'This invite link does not work any more. It may have been used already. Ask for a new one.')
$$;

-- What an invite link says, for whoever holds it (signed in or not).
create function public.invite_info(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  i public.invites;
  p public.people;
  hh public.households;
begin
  select * into i from public.invites where token = p_token;
  if not found then perform private.dead_invite(); end if;
  select * into p from public.people where id = i.person_id;
  if not found or p.joined then perform private.dead_invite(); end if;
  select * into hh from public.households where id = p.household_id;
  return jsonb_build_object(
    'name', p.name, 'household', hh.display_name,
    'invited_by', coalesce((select x.name from public.people x
                            where x.id = i.invited_by and x.household_id = hh.id), 'Your partner'),
    'people', (select jsonb_agg(x.name order by x.position, x.id) from public.people x
               where x.household_id = hh.id));
end
$$;

-- A partner joins with their own login: their account becomes the invited person. Single use.
create function public.accept_invite(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  acc public.accounts;
  i public.invites;
  p public.people;
begin
  if private.household_of(a.person_id) is not null then
    perform private.fail('has_household', 'You already have a porch. One login is one person: to accept this invite as someone else, sign out first, then open the link again.');
  end if;
  select * into i from public.invites where token = p_token for update;
  if not found then perform private.dead_invite(); end if;
  select * into p from public.people where id = i.person_id for update;
  if not found or p.joined then perform private.dead_invite(); end if;
  select * into acc from public.accounts where user_id = a.user_id;
  update public.accounts set person_id = p.id where user_id = a.user_id;
  update public.people set joined = true, name = acc.name, age = acc.age where id = p.id;
  delete from public.invites where person_id = p.id;
  perform private.refresh_household(p.household_id);
  perform private.log(p.household_id, p.id, 'person', acc.name || ' joined the porch.');
  return jsonb_build_object('household',
    (select h.display_name from public.households h where h.id = p.household_id));
end
$$;

-- A new personal assistant address. The key is returned once; only its hash is kept, and the old
-- one stops working at once.
create function public.rotate_assistant_key() returns text
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  k text := 'plk_' || replace(translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/', '-_'), '=', '');
begin
  insert into public.assistant_keys (user_id, key_hash) values (a.user_id, private.key_hash(k))
  on conflict (user_id) do update set key_hash = excluded.key_hash, created_at = now();
  return k;
end
$$;

-- Delete account: the person leaves the street, then the login and everything kept with it.
create function public.delete_my_account() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
begin
  perform private.remove_person(a.person_id);
  delete from auth.users where id = a.user_id;
  return jsonb_build_object('ok', true);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- public: reading

-- The street as the signed-in person (or a signed-out visitor) may see it, and who they are.
create function public.street_view() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.refresh_examples();
  perform private.settle();
  return jsonb_build_object('state', private.view_for(private.my_person()), 'me', public.my_account());
end
$$;

-- The assistant door's read: the street as the key's person sees it. Without "browse", only their
-- own porch.
create function public.assistant_view(p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  browse boolean;
begin
  if p_key is null or p_key = '' then perform private.fail('bad_key', 'No assistant key.'); end if;
  perform private.refresh_examples();
  perform private.settle();
  a := private.actor(p_key);
  select m.browse into browse from public.mandates m where m.person_id = a.person_id;
  return jsonb_build_object('person_id', a.person_id,
    'state', private.view_for(a.person_id, coalesce(browse, false)));
end
$$;

-- Does this key belong to anybody? (The MCP route answers 401 when not.)
create function public.assistant_key_ok(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_key is not null and char_length(p_key) <= 200
     and exists (select 1 from public.assistant_keys k where k.key_hash = private.key_hash(p_key))
$$;

-- ---------------------------------------------------------------------------------------------
-- the account row, made when Supabase Auth makes the user

-- Sign-up sends name, age, "I am 18 or older" and the explicit consent as user metadata. The app
-- checks them first; this refuses an account without them however the sign-up was sent.
create function private.on_auth_user_created() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}');
  n text := left(private.trim(m ->> 'name'), 41);
  ag integer;
begin
  begin
    ag := (m ->> 'age')::integer;
  exception when others then
    ag := null;
  end;
  if n = '' or char_length(n) > 40 then
    raise exception 'Tell us your first name (at most 40 characters).';
  end if;
  if ag is null or ag < 18 then raise exception 'Porchlight is for adults: you need to be 18 or older.'; end if;
  if ag > 120 then raise exception 'Check your age.'; end if;
  if coalesce(m ->> 'adult', '') <> 'true' then raise exception 'Confirm that you are 18 or older.'; end if;
  if coalesce(m ->> 'consent', '') <> 'true' then
    raise exception 'Porchlight needs your consent to store what you share about your sex life and orientation.';
  end if;
  insert into public.accounts (user_id, person_id, name, age, adult_confirmed_at, consent_at)
  values (new.id, private.uid('p'), n, ag, now(), now());
  return new;
end
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.on_auth_user_created();

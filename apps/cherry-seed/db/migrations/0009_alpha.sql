-- The alpha (decided with Michael on 2026-11-13). Cherishly is no longer a prototype but the alpha
-- of a dating service for everyone, and real people walk through it end to end.
--
-- 1. One account per household, the simple way. A household says what it is (single, couple,
--    group) and whoever runs the account speaks for it. A light is on the street as soon as it is
--    written; a knock is answered once, by the household it was sent to, and a yes opens the door.
--    Partner logins (invite links) stay optional: any member who is signed in has the same powers.
--    Gone: per-person answers on knocks, approvals of lights, standing permissions ("goes with"
--    and the v1 kind), and the contact handle revealed at an open door.
-- 2. A text chat per pair of households, opened by the door. Text only, links allowed, a length
--    and a rate limit, unread counts. The assistant may read and write with the new "chat"
--    permission, and every message records whether a person or their assistant wrote it.
-- 3. Block (hides both households from each other and closes their chat) and report (kept, and
--    mailed to support@cherishly.love).
-- 4. A picture of one's own (Supabase Storage, bucket "pictures", images only, 1 MB at most).
-- 5. Emails that bring people back (a new knock, a door that opened, a new message at most once an
--    hour per chat), sent through Resend by pg_net with the key from Supabase Vault
--    ("resend_send_key"), each switchable off in the account. They are queued in the transaction,
--    so a rolled-back test sends nothing.

create extension if not exists pg_net;

-- ---------------------------------------------------------------------------------------------
-- 1. one household, one voice

drop function public.answer_light(text, text);
drop function public.add_standing_permission(text, jsonb, text);
drop function public.remove_standing_permission(text);
drop function public.answer_knock(text, text, text, text);
drop function public.update_profile(text, text, text);
drop function private.apply_goes_with(public.knocks);
drop function private.knock_fits_our_light(public.knocks, text);
drop function private.permission_covers(text, text, public.lights);
drop function private.save_answers(public.knocks);
drop function private.set_answer(public.knocks, text, text, text, timestamptz);
drop function private.evaluate(jsonb, text);
drop function private.valid_match(jsonb);
drop function private.view_for(text, boolean);
drop function private.household_json(public.households, boolean);
drop function private.permission_json(public.standing_permissions);
drop table public.standing_permissions;
drop table public.household_contacts;
drop function private.sees_contact(text, text);

alter table public.knocks
  drop column answers, drop column answered_by, drop column answered_at,
  add column answered_by text,
  add column answered_via text check (answered_via in ('person', 'assistant')),
  add column answered_at timestamptz;
-- scripted reply of an example household: {"answer": "yes" | "no", "after_ms": n}
comment on column public.knocks.script is 'Scripted reply of an example household: {answer, after_ms}.';

alter table public.lights drop column approvals;
alter table public.mandates add column chat boolean not null default false;
alter table public.accounts add column email_notifications boolean not null default true;

-- a light is on the street when it is on, fresh and not past its time
create or replace function private.is_live(l public.lights) returns boolean
language sql stable security definer set search_path = '' as $$
  select l.status = 'on' and not private.is_stale(l) and not private.is_expired(l)
$$;
drop function private.is_approved(public.lights);
drop function private.approvals_for(text, text);

-- ---------------------------------------------------------------------------------------------
-- blocks (before the visibility rules, which use them)

create table public.blocks (
  household_id text not null references public.households (id) on delete cascade,
  blocked_household_id text not null references public.households (id) on delete cascade,
  blocked_by text,
  created_at timestamptz not null default now(),
  primary key (household_id, blocked_household_id),
  check (household_id <> blocked_household_id)
);
create index blocks_blocked on public.blocks (blocked_household_id);

create function private.blocked_between(a text, b text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.blocks x
                 where (x.household_id = a and x.blocked_household_id = b)
                    or (x.household_id = b and x.blocked_household_id = a))
$$;

-- ---------------------------------------------------------------------------------------------
-- who may see what, now with blocks and without approvals

create or replace function private.light_visible(viewer text, l public.lights) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  vh text := private.household_of(viewer);
begin
  if not private.is_live(l) then return false; end if;
  if vh is not null and vh = l.household_id then return true; end if;
  if vh is null then
    return coalesce((select h.example from public.households h where h.id = l.household_id), false);
  end if;
  if private.blocked_between(vh, l.household_id) then return false; end if;
  return (private.fits_viewer(l, vh)).fits;
end
$$;

-- Their own (any state), one on the street for them, or the light of a knock their household sent.
create or replace function private.sees_light(viewer text, light_id text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  l public.lights;
  vh text := private.household_of(viewer);
begin
  select * into l from public.lights where id = light_id;
  if not found then return false; end if;
  if vh is not null and l.household_id = vh then return true; end if;
  if vh is not null and private.blocked_between(vh, l.household_id) then return false; end if;
  if private.light_visible(viewer, l) then return true; end if;
  if vh is null then return false; end if;
  return exists (select 1 from public.knocks k where k.light_id = l.id and k.from_household_id = vh);
end
$$;

create or replace function private.sees_household(viewer text, hh text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  vh text := private.household_of(viewer);
begin
  if vh is not null and hh = vh then return true; end if;
  if vh is not null and private.blocked_between(vh, hh) then return false; end if;
  if vh is not null and exists (
    select 1 from public.knocks k
    where (k.from_household_id = vh and k.to_household_id = hh)
       or (k.to_household_id = vh and k.from_household_id = hh)) then
    return true;
  end if;
  return exists (select 1 from public.lights l
                 where l.household_id = hh and private.sees_light(viewer, l.id));
end
$$;

drop policy knocks_read on public.knocks;
create policy knocks_read on public.knocks for select to authenticated
  using ((select private.my_household()) in (from_household_id, to_household_id)
         and not private.blocked_between(from_household_id, to_household_id));

-- ---------------------------------------------------------------------------------------------
-- what leaves the database

create function private.household_json(h public.households) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', h.id, 'kind', h.kind, 'display_name', h.display_name,
    'people', coalesce((select jsonb_agg(private.person_json(p) order by p.position, p.id)
                        from public.people p where p.household_id = h.id), '[]'),
    'home_base', h.home_base, 'about', h.about, 'picture', h.picture,
    'picture_kind', h.picture_kind, 'verified', h.verified,
    'last_active', private.iso(h.last_active),
    'example', case when h.example then true end))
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
    'written_by', l.written_by, 'posted_via', l.posted_via,
    'created_at', private.iso(l.created_at), 'last_confirmed_at', private.iso(l.last_confirmed_at)))
$$;

create or replace function private.knock_json(k public.knocks) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', k.id, 'light_id', k.light_id, 'from_household_id', k.from_household_id,
    'to_household_id', k.to_household_id, 'reason', k.reason, 'sent_via', k.sent_via,
    'sent_by', k.sent_by, 'created_at', private.iso(k.created_at), 'status', k.status,
    'answered_by', k.answered_by, 'answered_via', k.answered_via,
    'answered_at', private.iso(k.answered_at)))
$$;

create or replace function private.mandate_of(person text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'person_id', coalesce(person, ''),
    'may', jsonb_build_object(
      'browse', coalesce(m.browse, false), 'post_lights', coalesce(m.post_lights, false),
      'send_knocks', coalesce(m.send_knocks, false),
      'answer_knocks', coalesce(m.answer_knocks, false), 'chat', coalesce(m.chat, false)),
    'knocks_per_day', coalesce(m.knocks_per_day, 10))
  from (select 1) as one left join public.mandates m on m.person_id = person
$$;

-- What leaves the database for one viewer. `full_view` false is the assistant without "browse":
-- only its own porch, mandate and knocks.
create function private.view_for(viewer text, full_view boolean default true) returns jsonb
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
                 else l.household_id = vh end), '[]'),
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

-- ---------------------------------------------------------------------------------------------
-- the assistant's permissions, with "chat"

create or replace function private.require_may(a private.actor, what text, label text) returns void
language plpgsql stable security definer set search_path = '' as $$
declare
  allowed boolean;
begin
  if a.door <> 'assistant' then return; end if;
  select case what
           when 'browse' then m.browse when 'post_lights' then m.post_lights
           when 'send_knocks' then m.send_knocks when 'answer_knocks' then m.answer_knocks
           when 'chat' then m.chat
         end
    into allowed
  from public.mandates m where m.person_id = a.person_id;
  if not coalesce(allowed, false) then
    perform private.fail('not_permitted', 'Your person has not allowed the assistant to ' || label
      || '. Only they can change that, on Your porch in the app.');
  end if;
end
$$;

create or replace function public.set_mandate(p_may jsonb default null, p_knocks_per_day numeric default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  flag text;
begin
  insert into public.mandates (person_id) values (me.id) on conflict (person_id) do nothing;
  if jsonb_typeof(p_may) = 'object' then
    foreach flag in array array['browse', 'post_lights', 'send_knocks', 'answer_knocks', 'chat'] loop
      continue when jsonb_typeof(p_may -> flag) is distinct from 'boolean';
      execute format('update public.mandates set %I = $1 where person_id = $2', flag)
        using (p_may ->> flag)::boolean, me.id;
    end loop;
  end if;
  if p_knocks_per_day is not null then
    update public.mandates set knocks_per_day = greatest(0, least(50, round(p_knocks_per_day)))
    where person_id = me.id;
  end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' changed what their assistant may do.');
  return private.mandate_of(me.id);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- households: partners are part of the profile; their own login is optional

create or replace function private.setup_household(a private.actor, input jsonb) returns text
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
  page integer;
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
    page := private.partner_age(pr -> 'age');
    insert into public.people (id, household_id, position, name, age, gender, gender_word, joined)
    values (private.uid('p'), hh, pos, pname, page, pg, private.clean_word(pg, pr ->> 'gender_word'), false);
    pos := pos + 1;
  end loop;
  perform private.refresh_household(hh);
  perform private.log(hh, a.person_id, a.door, 'Set up the porch.');
  return hh;
end
$$;

-- A partner's age, optional (0 = not given). Everyone on Cherishly is 18 or older.
create function private.partner_age(v jsonb) returns integer
language plpgsql immutable set search_path = '' as $$
declare
  n integer;
begin
  if v is null or jsonb_typeof(v) = 'null' or v #>> '{}' in ('', '0') then
    return 0;
  end if;
  begin
    n := (v #>> '{}')::integer;
  exception when others then
    perform private.fail('bad_input', 'An age is a number.');
  end;
  if n < 18 then perform private.fail('bad_input', 'Everyone on Cherishly is 18 or older.'); end if;
  if n > 120 then perform private.fail('bad_input', 'Check the age.'); end if;
  return n;
end
$$;

-- Delete account: the person goes, with what they wrote; the household carries on with whoever is
-- signed in (its lights go off, since the household changed), or goes when nobody is left.
create or replace function private.remove_person(person text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  hh text := private.household_of(person);
  left_people integer;
begin
  if hh is null then return; end if;
  delete from public.people where id = person;
  update public.lights l set
    headline = 'Written by someone who left', note = '', boundaries = '{}', written_by = null
  where l.household_id = hh and l.written_by = person;
  update public.knocks k set reason = 'Written by someone who has left Cherishly.'
  where k.sent_by = person;
  delete from public.messages where person_id = person;
  delete from public.activity where person_id = person;
  select count(*) into left_people from public.people p where p.household_id = hh and p.joined;
  if left_people = 0 then
    delete from public.households where id = hh;
    return;
  end if;
  update public.lights set status = 'off' where household_id = hh;
  update public.households h set
    kind = case (select count(*) from public.people p where p.household_id = hh)
             when 1 then 'single' when 2 then 'couple' else 'group' end
  where h.id = hh;
  perform private.refresh_household(hh);
  perform private.log(hh, null, 'person', 'Someone left the porch. Your lights are off.');
end
$$;

-- A person changes their own "I am", and the household's words: about and home base.
create function public.update_profile(
  p_gender text default null, p_gender_word text default null,
  p_about text default null, p_home_base text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  g text;
  v text;
begin
  if p_gender is not null then
    g := private.valid_gender(p_gender);
    update public.people set gender = g, gender_word = private.clean_word(g, p_gender_word)
    where id = me.id;
  end if;
  if p_about is not null then
    v := private.trim(p_about);
    if char_length(v) > 600 then perform private.fail('bad_input', 'Keep "about you" under 600 characters.'); end if;
    update public.households set about = v where id = me.household_id;
  end if;
  if p_home_base is not null then
    v := left(private.trim(p_home_base), 60);
    update public.households set home_base = nullif(v, '') where id = me.household_id;
  end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' changed the porch.');
  return jsonb_build_object('ok', true);
end
$$;

-- Whoever runs the account fills in the partners who have no login of their own.
create function public.update_partner(
  p_person_id text, p_name text default null, p_age jsonb default null,
  p_gender text default null, p_gender_word text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  p public.people;
  v text;
  g text;
begin
  select * into p from public.people where id = p_person_id and household_id = me.household_id;
  if not found then perform private.fail('not_found', 'There is no such person on your porch.'); end if;
  if p.joined and p.id <> me.id then
    perform private.fail('has_login', p.name || ' has a login of their own and changes this themselves.');
  end if;
  if p_name is not null and p.id <> me.id then
    v := left(private.trim(p_name), 40);
    if v = '' then perform private.fail('bad_input', 'Every partner needs a name.'); end if;
    update public.people set name = v where id = p.id;
  end if;
  if p_age is not null and p.id <> me.id then
    update public.people set age = private.partner_age(p_age) where id = p.id;
  end if;
  if p_gender is not null then
    g := private.valid_gender(p_gender);
    update public.people set gender = g, gender_word = private.clean_word(g, p_gender_word) where id = p.id;
  end if;
  perform private.refresh_household(me.household_id);
  perform private.log(me.household_id, me.id, a.door, me.name || ' changed the porch.');
  return jsonb_build_object('ok', true);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- lights: on the street as soon as they are written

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

create or replace function public.edit_light(p_light_id text, p_light jsonb, p_key text default null) returns jsonb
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
    written_by = me.id, posted_via = a.door, last_confirmed_at = now()
  where id = l.id
  returning * into l;
  perform private.log(hh.id, me.id, a.door, me.name || ' changed a light: ' || l.headline || '.');
  return private.light_json(l);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- knocks: the knock is the sending household's yes; the other household answers once

-- Scripted replies of example households whose time has come. Called before every read, so both
-- doors see the same, settled street.
create or replace function private.settle() returns void
language plpgsql security definer set search_path = '' as $$
declare
  k public.knocks;
  due timestamptz;
begin
  for k in select * from public.knocks x where x.script is not null and x.status = 'waiting'
           for update skip locked loop
    due := k.created_at + (coalesce((k.script ->> 'after_ms')::integer, 0) * interval '1 millisecond');
    continue when due > now();
    update public.knocks set
      status = case when k.script ->> 'answer' = 'no' then 'declined' else 'door_open' end,
      answered_via = 'person', answered_at = due, script = null
    where id = k.id;
  end loop;
end
$$;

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
begin
  perform private.settle();
  a := private.actor(p_key);
  perform private.require_may(a, 'send_knocks', 'send knocks');
  reason := private.validate_reason(p_reason);
  me := private.mine(a.person_id);
  select * into src from public.households where id = me.household_id;
  -- every knock of this household waits here for the one before it, so the daily limit and the
  -- "already knocked" check below see each other's knocks
  perform pg_advisory_xact_lock(hashtext('porchlight:knock:' || src.id));
  select * into l from public.lights where id = p_light_id;
  if found then select * into dst from public.households where id = l.household_id; end if;
  if l.id is null or dst.id is null or private.blocked_between(src.id, dst.id) then
    perform private.fail('not_found', 'There is no light ' || coalesce(p_light_id, '') || '.');
  end if;
  if dst.id = src.id then perform private.fail('own_light', 'You cannot knock on your own light.'); end if;
  if not private.is_live(l) then
    perform private.fail('light_not_live', case when private.is_stale(l)
      then 'That light has gone quiet and is waiting to be confirmed.'
      else 'That light is not on the street.' end);
  end if;
  -- knocking shows the knocking household to the other side, so it needs a light of its own
  if not exists (select 1 from private.live_lights_of(src.id)) then
    perform private.fail('no_light', 'Turn on a light of your own first: knocking shows you to the other side.');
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
  k.status := 'waiting';
  -- example households answer a few seconds later, so a lone tester still sees a door open
  if dst.example then
    k.script := jsonb_build_object('answer', coalesce(dst.example_reply, 'yes'), 'after_ms', 2500);
  end if;
  insert into public.knocks values (k.*);
  perform private.log(src.id, me.id, a.door, me.name || ' knocked on ' || dst.display_name || '''s light.');
  if not dst.example then
    perform private.log(dst.id, null, a.door, src.display_name || ' knocked.');
  end if;
  return private.knock_json(k);
end
$$;

-- The household a knock was sent to answers it, once. Any of its people may, and so may an
-- assistant whose person allowed "answer knocks".
create function public.answer_knock(p_knock_id text, p_answer text, p_key text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
  k public.knocks;
  other public.households;
begin
  perform private.settle();
  a := private.actor(p_key);
  perform private.require_may(a, 'answer_knocks', 'answer knocks');
  if p_answer is null or not (p_answer = any (array['yes', 'no'])) then
    perform private.fail('bad_input', 'answer must be "yes" or "no".');
  end if;
  me := private.mine(a.person_id);
  select * into k from public.knocks where id = p_knock_id for update;
  if not found or private.blocked_between(k.from_household_id, k.to_household_id)
     or me.household_id not in (k.from_household_id, k.to_household_id) then
    perform private.fail('not_found', 'There is no knock ' || coalesce(p_knock_id, '') || '.');
  end if;
  if k.to_household_id <> me.household_id then
    perform private.fail('theirs_to_answer', 'The household you knocked on answers this one. You will see it here as soon as they do.');
  end if;
  if k.status <> 'waiting' then
    perform private.fail('not_waiting', 'This knock is already ' || replace(k.status, '_', ' ') || '.');
  end if;
  update public.knocks set
    status = case when p_answer = 'yes' then 'door_open' else 'declined' end,
    answered_by = me.id, answered_via = a.door, answered_at = now(), script = null
  where id = k.id
  returning * into k;
  select * into other from public.households where id = k.from_household_id;
  perform private.log(me.household_id, me.id, a.door, case when p_answer = 'yes'
    then me.name || ' said yes to ' || other.display_name || '. Your chat is open.'
    else me.name || ' said not this time to ' || other.display_name || '.' end);
  return private.knock_json(k);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. chat

create table public.conversations (
  id text primary key,
  household_a text not null references public.households (id) on delete cascade,
  household_b text not null references public.households (id) on delete cascade,
  knock_id text references public.knocks (id) on delete set null,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  check (household_a < household_b),
  unique (household_a, household_b)
);
create index conversations_b on public.conversations (household_b);
create index conversations_knock on public.conversations (knock_id);

-- per household of a conversation: what it has read, and when it was last emailed about it
create table public.conversation_members (
  conversation_id text not null references public.conversations (id) on delete cascade,
  household_id text not null references public.households (id) on delete cascade,
  last_read_at timestamptz,
  last_emailed_at timestamptz,
  primary key (conversation_id, household_id)
);
create index conversation_members_household on public.conversation_members (household_id);

create table public.messages (
  id text primary key,
  seq bigserial,
  conversation_id text not null references public.conversations (id) on delete cascade,
  household_id text not null references public.households (id) on delete cascade,
  person_id text,
  via text not null check (via in ('person', 'assistant')),
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index messages_conversation on public.messages (conversation_id, seq desc);
create index messages_household on public.messages (household_id, created_at desc);

create function private.in_conversation(hh text, c public.conversations) returns boolean
language sql stable security definer set search_path = '' as $$
  select hh is not null and hh in (c.household_a, c.household_b)
     and not private.blocked_between(c.household_a, c.household_b)
$$;

create function private.other_side(c public.conversations, hh text) returns text
language sql immutable set search_path = '' as $$
  select case when c.household_a = hh then c.household_b else c.household_a end
$$;

-- The conversation the acting household may use, or a refusal.
create function private.my_conversation(hh text, cid text) returns public.conversations
language plpgsql stable security definer set search_path = '' as $$
declare
  c public.conversations;
begin
  select * into c from public.conversations where id = cid;
  if not found or not private.in_conversation(hh, c) then
    perform private.fail('not_found', 'There is no conversation ' || coalesce(cid, '') || '.');
  end if;
  return c;
end
$$;

create function private.unread_in(c public.conversations, hh text) returns integer
language sql stable security definer set search_path = '' as $$
  select count(*)::integer from public.messages m
  where m.conversation_id = c.id and m.household_id <> hh
    and m.created_at > coalesce((select cm.last_read_at from public.conversation_members cm
                                 where cm.conversation_id = c.id and cm.household_id = hh),
                                '-infinity'::timestamptz)
$$;

create function private.message_json(m public.messages, hh text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', m.id, 'seq', m.seq, 'conversation_id', m.conversation_id,
    'household_id', m.household_id, 'mine', m.household_id = hh,
    'author', coalesce((select p.name from public.people p where p.id = m.person_id),
                       (select h.display_name from public.households h where h.id = m.household_id)),
    'person_id', m.person_id, 'via', m.via, 'text', m.body, 'at', private.iso(m.created_at)))
$$;

create function private.conversation_json(c public.conversations, hh text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', c.id, 'knock_id', c.knock_id, 'created_at', private.iso(c.created_at),
    'closed', c.closed_at is not null,
    'other', (select jsonb_strip_nulls(jsonb_build_object(
                'id', h.id, 'display_name', h.display_name, 'kind', h.kind, 'picture', h.picture,
                'picture_kind', h.picture_kind, 'example', case when h.example then true end))
              from public.households h where h.id = private.other_side(c, hh)),
    'last_message', (select private.message_json(m, hh) from public.messages m
                     where m.conversation_id = c.id order by m.seq desc limit 1),
    'unread', private.unread_in(c, hh)))
$$;

create function public.list_conversations(p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
begin
  perform private.settle();
  a := private.actor(p_key);
  perform private.require_may(a, 'chat', 'read and write messages');
  me := private.mine(a.person_id);
  return coalesce((
    select jsonb_agg(private.conversation_json(c, me.household_id)
                     order by coalesce((select max(m.created_at) from public.messages m
                                        where m.conversation_id = c.id), c.created_at) desc, c.id)
    from public.conversations c
    where private.in_conversation(me.household_id, c)), '[]');
end
$$;

-- Messages oldest first: the newest `p_limit`, or those before or after a message (paging and
-- polling).
create function public.read_messages(
  p_conversation_id text, p_before text default null, p_after text default null,
  p_limit integer default 50, p_key text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
  c public.conversations;
  lim integer := greatest(1, least(coalesce(p_limit, 50), 200));
  before_seq bigint;
  after_seq bigint;
begin
  a := private.actor(p_key);
  perform private.require_may(a, 'chat', 'read and write messages');
  me := private.mine(a.person_id);
  c := private.my_conversation(me.household_id, p_conversation_id);
  if p_before is not null then
    select m.seq into before_seq from public.messages m where m.id = p_before and m.conversation_id = c.id;
  end if;
  if p_after is not null then
    select m.seq into after_seq from public.messages m where m.id = p_after and m.conversation_id = c.id;
  end if;
  return jsonb_build_object(
    'conversation', private.conversation_json(c, me.household_id),
    'messages', coalesce((
      select jsonb_agg(private.message_json(x, me.household_id) order by x.seq)
      from (select * from public.messages m
            where m.conversation_id = c.id
              and (before_seq is null or m.seq < before_seq)
              and (after_seq is null or m.seq > after_seq)
            order by m.seq desc limit lim) x), '[]'));
end
$$;

create function public.send_message(p_conversation_id text, p_text text, p_key text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
  c public.conversations;
  body text;
  m public.messages;
begin
  a := private.actor(p_key);
  perform private.require_may(a, 'chat', 'read and write messages');
  me := private.mine(a.person_id);
  c := private.my_conversation(me.household_id, p_conversation_id);
  if c.closed_at is not null then
    perform private.fail('closed', 'This conversation is closed.');
  end if;
  -- text only: control characters other than line breaks and tabs are dropped
  body := private.trim(regexp_replace(coalesce(p_text, ''), '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g'));
  if body = '' then perform private.fail('empty', 'Write something first.'); end if;
  if char_length(body) > 2000 then
    perform private.fail('too_long', 'Keep a message under 2000 characters (it has ' || char_length(body) || ').');
  end if;
  perform pg_advisory_xact_lock(hashtext('cherishly:message:' || me.household_id));
  if (select count(*) from public.messages x where x.household_id = me.household_id
      and x.created_at > now() - interval '1 minute') >= 20 then
    perform private.fail('slow_down', 'That is a lot of messages in a minute. Wait a moment, then send again.');
  end if;
  if (select count(*) from public.messages x where x.household_id = me.household_id
      and x.created_at > now() - interval '1 day') >= 500 then
    perform private.fail('daily_limit', 'Your porch has sent 500 messages today, the most for one day. Try again tomorrow.');
  end if;
  insert into public.messages (id, conversation_id, household_id, person_id, via, body)
  values (private.uid('msg'), c.id, me.household_id, me.id, a.door, body)
  returning * into m;
  -- writing in the app means the person has the chat open: read up to here (an assistant's
  -- message does not, the person may not have seen the chat yet)
  if a.door = 'person' then
    insert into public.conversation_members (conversation_id, household_id, last_read_at)
    values (c.id, me.household_id, now())
    on conflict (conversation_id, household_id) do update set last_read_at = now();
  end if;
  update public.households set last_active = now() where id = me.household_id;
  return private.message_json(m, me.household_id);
end
$$;

-- The app marks a conversation read when the person has it open. (The assistant reading does not.)
create function public.mark_conversation_read(p_conversation_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  c public.conversations := private.my_conversation(me.household_id, p_conversation_id);
begin
  insert into public.conversation_members (conversation_id, household_id, last_read_at)
  values (c.id, me.household_id, now())
  on conflict (conversation_id, household_id) do update set last_read_at = now();
  return jsonb_build_object('ok', true);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. emails, through Resend, queued by pg_net (sent only once the transaction commits)

create table private.email_log (
  id bigserial primary key,
  kind text not null,
  household_id text,
  ref text,
  recipients integer not null default 0,
  request_id bigint,
  created_at timestamptz not null default now()
);
alter table private.email_log enable row level security;

create function private.html(s text) returns text
language sql immutable set search_path = '' as $$
  select replace(replace(replace(replace(replace(coalesce(s, ''), '&', '&amp;'), '<', '&lt;'),
                 '>', '&gt;'), '"', '&quot;'), '''', '&#39;')
$$;

-- The same look as the sign-in emails (set in the Supabase dashboard).
create function private.email_html(heading text, body text, button text, url text, footer text)
returns text
language sql immutable set search_path = '' as $$
  select '<div style="font-family:Georgia,serif;max-width:520px;margin:0 auto;padding:32px 24px;color:#3b2a2a">'
    || '<p style="font-size:22px;margin:0 0 16px">Cherishly</p>'
    || '<h1 style="font-size:20px;font-weight:normal;margin:0 0 12px">' || private.html(heading) || '</h1>'
    || '<p style="font-size:16px;line-height:1.5">' || private.html(body) || '</p>'
    || '<p style="margin:28px 0"><a href="' || private.html(url) || '" style="background:#c2185b;color:#fff;padding:12px 22px;border-radius:24px;text-decoration:none;font-family:Arial,sans-serif">'
    || private.html(button) || '</a></p>'
    || '<p style="font-size:13px;color:#8a7272">' || private.html(footer) || '</p></div>'
$$;

-- Sends one email; returns pg_net's request id, or null when no key is set.
create function private.send_email(p_to text, p_subject text, p_html text, p_text text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  k text;
begin
  select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'resend_send_key';
  if k is null or p_to is null or p_to = '' then return null; end if;
  return net.http_post(
    url := 'https://api.resend.com/emails',
    body := jsonb_build_object('from', 'Cherishly <no-reply@cherishly.love>',
                               'to', jsonb_build_array(p_to), 'subject', p_subject,
                               'html', p_html, 'text', p_text),
    headers := jsonb_build_object('Authorization', 'Bearer ' || k,
                                  'Content-Type', 'application/json'),
    timeout_milliseconds := 10000);
end
$$;

-- One email to every signed-up person of a household who has emails on.
create function private.notify_household(
  hh text, kind text, ref text, subject text, heading text, body text, button text, path text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  n integer := 0;
  url text := 'https://cherishly.love' || path;
  footer text := 'You get this because email notifications are on for your Cherishly account. You can turn them off at https://cherishly.love/home under Your account. Questions? Write to support@cherishly.love.';
  req bigint;
begin
  if coalesce((select h.example from public.households h where h.id = hh), true) then return; end if;
  for r in select u.email from public.accounts ac
           join public.people p on p.id = ac.person_id
           join auth.users u on u.id = ac.user_id
           where p.household_id = hh and ac.email_notifications
             and u.email_confirmed_at is not null and u.email is not null loop
    req := private.send_email(r.email, subject, private.email_html(heading, body, button, url, footer),
                              heading || E'\n\n' || body || E'\n\n' || button || ': ' || url || E'\n\n' || footer);
    n := n + 1;
  end loop;
  insert into private.email_log (kind, household_id, ref, recipients, request_id)
  values (kind, hh, ref, n, req);
end
$$;

create function private.on_knock_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  src text := (select h.display_name from public.households h where h.id = new.from_household_id);
  headline text := (select l.headline from public.lights l where l.id = new.light_id);
begin
  perform private.notify_household(new.to_household_id, 'knock', new.id,
    src || ' knocked on your light',
    'Someone knocked on your light',
    src || ' knocked on your light "' || coalesce(headline, '') || '" and said why. Open Cherishly to read it and answer.',
    'See the knock', '/knocks');
  return null;
end
$$;

create trigger knock_inserted after insert on public.knocks
  for each row execute function private.on_knock_insert();

-- A door opens: both households get one conversation (the same one when they already have one),
-- and the household that knocked gets an email. An example household says hello and that it is
-- fictional, so a tester is not left waiting for an answer that never comes.
create function private.on_knock_opened() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  ha text := least(new.from_household_id, new.to_household_id);
  hb text := greatest(new.from_household_id, new.to_household_id);
  c public.conversations;
  dst public.households;
begin
  select * into c from public.conversations where household_a = ha and household_b = hb;
  if not found then
    insert into public.conversations (id, household_a, household_b, knock_id)
    values (private.uid('cv'), ha, hb, new.id)
    returning * into c;
  elsif c.closed_at is not null then
    update public.conversations set closed_at = null where id = c.id returning * into c;
  end if;
  -- the email about the open door also covers the first message
  insert into public.conversation_members (conversation_id, household_id, last_emailed_at)
  values (c.id, new.from_household_id, now())
  on conflict (conversation_id, household_id) do update set last_emailed_at = now();
  insert into public.conversation_members (conversation_id, household_id, last_read_at)
  values (c.id, new.to_household_id, now())
  on conflict (conversation_id, household_id) do nothing;
  select * into dst from public.households where id = new.to_household_id;
  if dst.example then
    insert into public.messages (id, conversation_id, household_id, person_id, via, body)
    values (private.uid('msg'), c.id, dst.id, null, 'person',
      'Hello from ' || dst.display_name || '! We are one of Cherishly''s example households, made up so the street is never empty, so nobody will write back here. When a real household says yes to you, you talk with them right here, just like this.');
  end if;
  perform private.notify_household(new.from_household_id, 'door_open', new.id,
    dst.display_name || ' said yes',
    'A door is open',
    dst.display_name || ' said yes to your knock. You can write to each other on Cherishly now.',
    'Say hello', '/chats/' || c.id);
  return null;
end
$$;

create trigger knock_opened after update of status on public.knocks
  for each row when (old.status <> 'door_open' and new.status = 'door_open')
  execute function private.on_knock_opened();

-- A new message: one email to the other household, at most once an hour per conversation, and
-- not while it has the conversation open.
create function private.on_message_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  c public.conversations;
  other text;
  cm public.conversation_members;
  src text := (select h.display_name from public.households h where h.id = new.household_id);
begin
  select * into c from public.conversations where id = new.conversation_id;
  other := private.other_side(c, new.household_id);
  insert into public.conversation_members (conversation_id, household_id)
  values (c.id, other) on conflict (conversation_id, household_id) do nothing;
  select * into cm from public.conversation_members
  where conversation_id = c.id and household_id = other for update;
  if cm.last_emailed_at > now() - interval '1 hour' then return null; end if;
  if cm.last_read_at > now() - interval '2 minutes' then return null; end if;
  update public.conversation_members set last_emailed_at = now()
  where conversation_id = c.id and household_id = other;
  perform private.notify_household(other, 'message', c.id,
    'New message from ' || src,
    src || ' wrote to you',
    'You have a new message from ' || src || ' on Cherishly. Open it to read and answer.',
    'Read it', '/chats/' || c.id);
  return null;
end
$$;

create trigger message_inserted after insert on public.messages
  for each row execute function private.on_message_insert();

create function public.set_email_notifications(p_on boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
begin
  if p_on is null then perform private.fail('bad_input', 'Say on or off.'); end if;
  update public.accounts set email_notifications = p_on where user_id = a.user_id;
  return jsonb_build_object('email_notifications', p_on);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. block and report

create table public.reports (
  id text primary key,
  household_id text references public.households (id) on delete set null,
  reported_by text,
  reported_household_id text references public.households (id) on delete set null,
  reported_name text,
  conversation_id text references public.conversations (id) on delete set null,
  reason text not null check (char_length(reason) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index reports_household on public.reports (household_id, created_at desc);
create index reports_reported on public.reports (reported_household_id);
create index reports_conversation on public.reports (conversation_id);

-- May this household block or report that one? Only one it can see or has a conversation with.
create function private.knows_household(hh text, other text) returns boolean
language sql stable security definer set search_path = '' as $$
  select other <> hh and (
    exists (select 1 from public.conversations c
            where (c.household_a = hh and c.household_b = other)
               or (c.household_b = hh and c.household_a = other))
    or exists (select 1 from public.knocks k
               where (k.from_household_id = hh and k.to_household_id = other)
                  or (k.to_household_id = hh and k.from_household_id = other))
    or exists (select 1 from public.blocks b where b.household_id = hh and b.blocked_household_id = other)
    or exists (select 1 from public.lights l, public.people p
               where l.household_id = other and p.household_id = hh
                 and private.light_visible(p.id, l)))
$$;

create function public.block_household(p_household_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  name text := (select h.display_name from public.households h where h.id = p_household_id);
begin
  if name is null or not private.knows_household(me.household_id, p_household_id) then
    perform private.fail('not_found', 'There is no such household.');
  end if;
  insert into public.blocks (household_id, blocked_household_id, blocked_by)
  values (me.household_id, p_household_id, me.id)
  on conflict do nothing;
  update public.conversations set closed_at = now()
  where household_a = least(me.household_id, p_household_id)
    and household_b = greatest(me.household_id, p_household_id) and closed_at is null;
  update public.knocks set status = 'withdrawn', script = null
  where status = 'waiting'
    and ((from_household_id = me.household_id and to_household_id = p_household_id)
      or (to_household_id = me.household_id and from_household_id = p_household_id));
  perform private.log(me.household_id, me.id, a.door, me.name || ' blocked ' || name || '.');
  return jsonb_build_object('ok', true);
end
$$;

create function public.unblock_household(p_household_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  name text := (select h.display_name from public.households h where h.id = p_household_id);
begin
  delete from public.blocks where household_id = me.household_id and blocked_household_id = p_household_id;
  if not found then perform private.fail('not_found', 'You have not blocked that household.'); end if;
  if not private.blocked_between(me.household_id, p_household_id) then
    update public.conversations set closed_at = null
    where household_a = least(me.household_id, p_household_id)
      and household_b = greatest(me.household_id, p_household_id);
  end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' unblocked ' || coalesce(name, 'a household') || '.');
  return jsonb_build_object('ok', true);
end
$$;

create function public.my_blocks() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  hh text := private.household_of(a.person_id);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('household_id', b.blocked_household_id,
                                        'display_name', h.display_name, 'at', private.iso(b.created_at))
                     order by b.created_at desc)
    from public.blocks b join public.households h on h.id = b.blocked_household_id
    where b.household_id = hh), '[]');
end
$$;

-- A report is kept and mailed to support. With p_block the household is blocked as well.
create function public.report_household(
  p_household_id text, p_reason text, p_conversation_id text default null, p_block boolean default false
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  mine_h public.households;
  them public.households;
  reason text := private.trim(p_reason);
  cid text;
  rid text := private.uid('rp');
  req bigint;
  body text;
begin
  select * into mine_h from public.households where id = me.household_id;
  select * into them from public.households where id = p_household_id;
  if not found or not private.knows_household(me.household_id, p_household_id) then
    perform private.fail('not_found', 'There is no such household.');
  end if;
  if reason = '' then perform private.fail('bad_input', 'Say in a few words what happened.'); end if;
  if char_length(reason) > 1000 then perform private.fail('bad_input', 'Keep the report under 1000 characters.'); end if;
  if (select count(*) from public.reports r where r.household_id = me.household_id
      and r.created_at > now() - interval '1 day') >= 10 then
    perform private.fail('daily_limit', 'You sent 10 reports today. Write to support@cherishly.love if there is more.');
  end if;
  if p_conversation_id is not null then
    select c.id into cid from public.conversations c
    where c.id = p_conversation_id and me.household_id in (c.household_a, c.household_b);
  end if;
  insert into public.reports (id, household_id, reported_by, reported_household_id, reported_name, conversation_id, reason)
  values (rid, me.household_id, me.id, them.id, them.display_name, cid, reason);
  body := 'Report ' || rid || E'\n'
    || 'From: ' || mine_h.display_name || ' (household ' || mine_h.id || ', person ' || me.id || ')' || E'\n'
    || 'About: ' || them.display_name || ' (household ' || them.id || ')' || E'\n'
    || 'Conversation: ' || coalesce(cid, 'none') || E'\n'
    || 'Blocked as well: ' || case when coalesce(p_block, false) then 'yes' else 'no' end || E'\n\n'
    || reason;
  req := private.send_email('support@cherishly.love',
    'Report: ' || mine_h.display_name || ' reported ' || them.display_name,
    '<pre style="font-family:Arial,sans-serif;white-space:pre-wrap">' || private.html(body) || '</pre>',
    body);
  insert into private.email_log (kind, household_id, ref, recipients, request_id)
  values ('report', me.household_id, rid, 1, req);
  if coalesce(p_block, false) then perform public.block_household(them.id); end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' reported ' || them.display_name || '.');
  return jsonb_build_object('ok', true, 'id', rid);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. a picture of one's own: pictures/<household id>/picture.webp, written by the household only

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pictures', 'pictures', true, 1048576, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy pictures_read_own on storage.objects for select to authenticated
  using (bucket_id = 'pictures' and (storage.foldername(name))[1] = (select private.my_household()));
create policy pictures_insert_own on storage.objects for insert to authenticated
  with check (bucket_id = 'pictures' and (storage.foldername(name))[1] = (select private.my_household()));
create policy pictures_update_own on storage.objects for update to authenticated
  using (bucket_id = 'pictures' and (storage.foldername(name))[1] = (select private.my_household()))
  with check (bucket_id = 'pictures' and (storage.foldername(name))[1] = (select private.my_household()));
create policy pictures_delete_own on storage.objects for delete to authenticated
  using (bucket_id = 'pictures' and (storage.foldername(name))[1] = (select private.my_household()));

-- After an upload: the household's picture is its file (a fresh address, so no old copy shows).
-- Without a file, or with p_remove, the household has no picture.
create function public.set_picture(p_kind text default null, p_remove boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  path text := me.household_id || '/picture.webp';
  pkind text := coalesce(p_kind, 'photo');
  url text;
  base text;
begin
  if coalesce(p_remove, false) then
    update public.households set picture = '', picture_kind = 'none' where id = me.household_id;
    perform private.log(me.household_id, me.id, a.door, me.name || ' removed the picture.');
    return jsonb_build_object('picture', '', 'picture_kind', 'none');
  end if;
  if not (pkind = any (array['photo', 'avatar', 'game_character'])) then
    perform private.fail('bad_input', 'A picture is a photo, an avatar or a game character.');
  end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'pictures' and o.name = path) then
    perform private.fail('no_picture', 'Upload a picture first.');
  end if;
  base := rtrim(coalesce(current_setting('app.storage_url', true), ''), '/');
  if base = '' then
    perform private.fail('bad_input', 'Pictures are not set up here: set app.storage_url to the storage address of this project.');
  end if;
  url := base || '/object/public/pictures/' || path
    || '?v=' || (extract(epoch from clock_timestamp()) * 1000)::bigint;
  update public.households set picture = url, picture_kind = pkind where id = me.household_id;
  perform private.log(me.household_id, me.id, a.door, me.name || ' changed the picture.');
  return jsonb_build_object('picture', url, 'picture_kind', pkind);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- the account, with emails on or off and the unread count (the app reads this on every refresh)

create or replace function public.my_account() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'person_id', a.person_id, 'name', a.name, 'email', u.email, 'age', a.age,
    'household_id', private.household_of(a.person_id),
    'has_assistant_key', exists (select 1 from public.assistant_keys k where k.user_id = a.user_id),
    'email_notifications', a.email_notifications,
    'unread', coalesce((select sum(private.unread_in(c, private.household_of(a.person_id)))::integer
                        from public.conversations c
                        where private.in_conversation(private.household_of(a.person_id), c)), 0))
  from public.accounts a join auth.users u on u.id = a.user_id
  where a.user_id = auth.uid()
$$;

-- ---------------------------------------------------------------------------------------------
-- row policies of the new tables: reading only, the two households of a conversation

alter table public.conversations enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages enable row level security;
alter table public.blocks enable row level security;
alter table public.reports enable row level security;

create policy conversations_read on public.conversations for select to authenticated
  using ((select private.my_household()) in (household_a, household_b)
         and not private.blocked_between(household_a, household_b));
-- a message is readable exactly when its conversation is (the policy above)
create policy messages_read on public.messages for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = conversation_id));
create policy blocks_read on public.blocks for select to authenticated
  using (household_id = (select private.my_household()));
-- conversation_members and reports: no policy, no grant

-- ---------------------------------------------------------------------------------------------
-- who may read and call what, stated whole again: new tables and functions in public start with
-- grants for everyone (Supabase's defaults, and PUBLIC's execute on functions), so everything is
-- revoked here and exactly the doors the app and the MCP server use are opened again.

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
grant select on
  public.households, public.people, public.lights, public.knocks, public.mandates,
  public.activity, public.accounts, public.invites
  to anon, authenticated;
grant select on public.conversations, public.messages, public.blocks to authenticated;
-- assistant_keys, conversation_members, reports: no grant at all

revoke all on all functions in schema public from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;

-- the row policies call these as the reader
grant execute on function
  private.my_person(), private.my_household(), private.household_of(text),
  private.sees_household(text, text), private.sees_light(text, text),
  private.blocked_between(text, text)
  to anon, authenticated;

-- open to everyone: reading the street, an invite link, and the assistant door (the key decides)
grant execute on function
  public.street_view(), public.invite_info(text),
  public.assistant_view(text), public.assistant_key_ok(text),
  public.turn_on_light(jsonb, text), public.turn_off_light(text, text),
  public.confirm_light(text, text), public.send_knock(text, text, text),
  public.answer_knock(text, text, text),
  public.list_conversations(text), public.read_messages(text, text, text, integer, text),
  public.send_message(text, text, text)
  to anon, authenticated;

-- a signed-in person only
grant execute on function
  public.my_account(), public.my_invites(), public.accept_invite(text),
  public.finish_wizard(jsonb, jsonb, text), public.edit_light(text, jsonb, text),
  public.turn_back_on(text, text), public.withdraw_knock(text, text),
  public.set_mandate(jsonb, numeric), public.verify_person(),
  public.update_profile(text, text, text, text),
  public.update_partner(text, text, jsonb, text, text),
  public.rotate_assistant_key(), public.delete_my_account(),
  public.mark_conversation_read(text), public.set_email_notifications(boolean),
  public.block_household(text), public.unblock_household(text), public.my_blocks(),
  public.report_household(text, text, text, boolean), public.set_picture(text, boolean)
  to authenticated;

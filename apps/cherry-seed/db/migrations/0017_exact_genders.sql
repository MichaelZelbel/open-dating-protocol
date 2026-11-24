-- Exact gender words, no hidden groups (Michael, 2026-11-14). A person stores the word or words
-- they chose for themselves (people.genders). "Who would you like to meet" (lights.meet) holds the
-- same words. Matching is an overlap of exact words, in both directions; nothing is grouped.
--
-- Free text: a person's own word ("Another word" in the app) is stored as typed. For matching it
-- counts as the token 'Another word', so a seeker finds such people by ticking "Another word" (or
-- "Anyone", which ticks every word and "Another word").
--
-- Old data: a person keeps the specific word they had; a row with only a group becomes the plain
-- word (woman -> Woman, man -> Man, nonbinary -> Non-binary, other -> Another word, which only
-- happens when no word was stored). A seeker's old group choices are mapped one to one
-- (women -> Woman, men -> Man, nonbinary -> Non-binary) and are editable; nothing is guessed.

create function private.gender_words() returns text[]
language sql immutable set search_path = '' as $$
  select array['Woman', 'Man', 'Trans woman', 'Trans man', 'Non-binary', 'Genderqueer',
               'Genderfluid', 'Agender', 'Bigender', 'Two-spirit', 'Femboy', 'Tomboy', 'Demigirl',
               'Demiboy', 'Questioning']
$$;

-- What a stored word counts as when matching: itself, or 'Another word' for a person's own word.
create function private.gender_token(w text) returns text
language sql immutable set search_path = '' as $$
  select case when w = any (private.gender_words()) then w else 'Another word' end
$$;

-- The listed word that w spells (any case; "nonbinary" too), else w trimmed as typed.
create function private.canon_word(w text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(
    (select x from unnest(private.gender_words()) x where lower(x) = lower(private.trim(w))),
    case lower(private.trim(w)) when 'nonbinary' then 'Non-binary' when 'non binary' then 'Non-binary'
                                else private.trim(w) end)
$$;

-- A person's words from a JSON list: 1 to 6 words, each at most 40 characters. A listed word is
-- stored as spelled in the list, any other word as typed.
create function private.clean_genders(v jsonb) returns text[]
language plpgsql immutable set search_path = '' as $$
declare
  res text[] := '{}';
  e jsonb;
  w text;
begin
  if jsonb_typeof(v) is distinct from 'array' or jsonb_array_length(v) = 0 then
    perform private.fail('bad_input', 'Say what you are: choose at least one word.');
  end if;
  for e in select x from jsonb_array_elements(v) x loop
    if jsonb_typeof(e) <> 'string' then perform private.fail('bad_input', 'Each word is text.'); end if;
    w := left(private.canon_word(e #>> '{}'), 40);
    if w = '' or w = 'Another word' then
      perform private.fail('bad_input', 'Say the word you use for yourself.');
    end if;
    if not (w = any (res)) then res := res || w; end if;
  end loop;
  if cardinality(res) > 6 then perform private.fail('bad_input', 'Choose at most 6 words.'); end if;
  return res;
end
$$;

-- The old two-field form (a group, and a word that only "other" needed), kept working as an alias.
create function private.genders_legacy(g text, word text) returns text[]
language plpgsql immutable set search_path = '' as $$
declare
  w text := private.trim(word);
begin
  if g is null or not (g = any (array['woman', 'man', 'nonbinary', 'other'])) then
    perform private.fail('bad_input', 'Say what you are: choose at least one word.');
  end if;
  if w <> '' then return private.clean_genders(jsonb_build_array(w)); end if;
  if g = 'other' then perform private.fail('bad_input', 'Say the word you use for yourself.'); end if;
  return array[case g when 'woman' then 'Woman' when 'man' then 'Man' else 'Non-binary' end];
end
$$;

-- A person's words from {"genders": [...]}, or from the old {"gender": ..., "gender_word": ...}.
create function private.genders_from(o jsonb) returns text[]
language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(o) is distinct from 'object' then
    perform private.fail('bad_input', 'Say what you are: choose at least one word.');
  end if;
  if o ? 'genders' then return private.clean_genders(o -> 'genders'); end if;
  return private.genders_legacy(o ->> 'gender', o ->> 'gender_word');
end
$$;

-- One entry of "who would you like to meet": a listed word (any case), 'Another word', couples,
-- groups, or an old group name. Null when it is none of them.
create function private.norm_meet(m text) returns text
language sql immutable set search_path = '' as $$
  select case lower(private.trim(m))
    when 'women' then 'Woman' when 'men' then 'Man' when 'nonbinary' then 'Non-binary'
    when 'another word' then 'Another word' when 'couples' then 'couples' when 'groups' then 'groups'
    else (select x from unnest(private.gender_words()) x where lower(x) = lower(private.trim(m)))
  end
$$;

create function private.meet_list(v jsonb) returns text[]
language plpgsql immutable set search_path = '' as $$
declare
  res text[] := '{}';
  e jsonb;
  w text;
begin
  if jsonb_typeof(v) is distinct from 'array' or jsonb_array_length(v) = 0 then
    perform private.fail('bad_input', 'meet needs at least one of '
      || array_to_string(private.gender_words(), ', ') || ', Another word, couples, groups.');
  end if;
  for e in select x from jsonb_array_elements(v) x loop
    w := case when jsonb_typeof(e) = 'string' then private.norm_meet(e #>> '{}') end;
    if w is null then
      perform private.fail('bad_input', 'meet needs at least one of '
        || array_to_string(private.gender_words(), ', ') || ', Another word, couples, groups.');
    end if;
    if not (w = any (res)) then res := res || w; end if;
  end loop;
  return res;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- the data

alter table public.people add column genders text[];
update public.people set genders = array[
  case when nullif(private.trim(gender_word), '') is not null then private.canon_word(gender_word)
       when gender = 'woman' then 'Woman' when gender = 'man' then 'Man'
       when gender = 'nonbinary' then 'Non-binary' else 'Another word' end];
alter table public.people alter column genders set not null;
alter table public.people add constraint people_genders_check
  check (cardinality(genders) between 1 and 6);
alter table public.people drop constraint people_gender_check;
alter table public.people drop constraint people_gender_word_check;
alter table public.people drop column gender;
alter table public.people drop column gender_word;

update public.lights set meet = array(
  select case m when 'women' then 'Woman' when 'men' then 'Man' when 'nonbinary' then 'Non-binary' else m end
  from unnest(meet) with ordinality as t(m, n) order by n);
alter table public.lights add constraint lights_meet_check check (
  cardinality(meet) between 1 and 18
  and meet <@ array['Woman', 'Man', 'Trans woman', 'Trans man', 'Non-binary', 'Genderqueer',
                    'Genderfluid', 'Agender', 'Bigender', 'Two-spirit', 'Femboy', 'Tomboy',
                    'Demigirl', 'Demiboy', 'Questioning', 'Another word', 'couples', 'groups']);

-- ---------------------------------------------------------------------------------------------
-- matching

create function private.couple_mixes_of(hh text) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select array_remove(array[
      case when (a.g @> array['Woman'] and b.g @> array['Man'])
             or (a.g @> array['Man'] and b.g @> array['Woman']) then 'woman_man' end,
      case when a.g @> array['Woman'] and b.g @> array['Woman'] then 'two_women' end,
      case when a.g @> array['Man'] and b.g @> array['Man'] then 'two_men' end], null)
    from (select p.genders g from public.people p where p.household_id = hh
          order by p.position, p.id limit 1) a,
         (select p.genders g from public.people p where p.household_id = hh
          order by p.position, p.id offset 1 limit 1) b
    where (select count(*) from public.people p where p.household_id = hh) = 2
  ), '{}'::text[])
$$;

create or replace function private.light_welcomes(l public.lights, viewer text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  k text;
  toks text[];
  mix text[];
begin
  select h.kind into k from public.households h where h.id = viewer;
  if k is null then return false; end if;
  if k = 'single' then
    select array(select private.gender_token(w) from unnest(p.genders) w) into toks
    from public.people p where p.household_id = viewer order by p.position, p.id limit 1;
    return toks is not null and toks && l.meet;
  elsif k = 'group' then
    return 'groups' = any (l.meet);
  end if;
  if not ('couples' = any (l.meet)) then return false; end if;
  if coalesce(cardinality(l.couple_mix), 0) = 0 then return true; end if;
  mix := private.couple_mixes_of(viewer);
  return mix && l.couple_mix;
end
$$;

drop function private.couple_mix_of(text);
drop function private.meet_of_gender(text);

create or replace function private.open_to_choices(kind text, meet text[]) returns text[]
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
          where o <> 'invite_single'
             or exists (select 1 from unnest(meet) m where m not in ('couples', 'groups'))
          order by n)
  end
$$;

-- ---------------------------------------------------------------------------------------------
-- reading and writing a person's words

create or replace function private.person_json(p public.people) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', p.id, 'name', p.name, 'age', p.age, 'genders', to_jsonb(p.genders),
    'pronouns', p.pronouns, 'orientation', p.orientation, 'boundaries', to_jsonb(p.boundaries),
    'interests', to_jsonb(p.interests), 'joined', p.joined, 'verified', p.verified))
$$;

create or replace function private.setup_household(a private.actor, input jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  acc public.accounts;
  kind text := input ->> 'kind';
  partners jsonb := coalesce(input -> 'partners', '[]');
  n integer;
  gs text[];
  hh text := private.uid('hh');
  pr jsonb;
  pos integer := 1;
  pname text;
  pgs text[];
  page integer;
begin
  perform private.require_person(a, 'set up a profile');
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
  gs := private.genders_from(input -> 'me');
  select * into acc from public.accounts where person_id = a.person_id;
  insert into public.households (id, kind, display_name) values (hh, kind, acc.name);
  insert into public.people (id, household_id, position, name, age, genders, joined)
  values (a.person_id, hh, 0, acc.name, acc.age, gs, true);
  for pr in select e from jsonb_array_elements(partners) e loop
    pname := left(private.trim(pr ->> 'name'), 40);
    if pname = '' then perform private.fail('bad_input', 'Every partner needs a name.'); end if;
    pgs := private.genders_from(pr);
    page := private.partner_age(pr -> 'age');
    insert into public.people (id, household_id, position, name, age, genders, joined)
    values (private.uid('p'), hh, pos, pname, page, pgs, false);
    pos := pos + 1;
  end loop;
  perform private.refresh_household(hh);
  perform private.log(hh, a.person_id, a.door, 'Set up the porch.');
  return hh;
end
$$;

drop function public.update_partner(text, text, jsonb, text, text);
create function public.update_partner(
  p_person_id text, p_name text default null, p_age jsonb default null,
  p_genders jsonb default null, p_gender text default null, p_gender_word text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  p public.people;
  v text;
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
  if p_genders is not null then
    update public.people set genders = private.clean_genders(p_genders) where id = p.id;
  elsif p_gender is not null then
    update public.people set genders = private.genders_legacy(p_gender, p_gender_word) where id = p.id;
  end if;
  perform private.refresh_household(me.household_id);
  perform private.log(me.household_id, me.id, a.door, me.name || ' changed the porch.');
  return jsonb_build_object('ok', true);
end
$$;

drop function public.update_profile(text, text, text, text);
create function public.update_profile(
  p_genders jsonb default null, p_gender text default null, p_gender_word text default null,
  p_about text default null, p_home_base text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  v text;
begin
  if p_genders is not null then
    update public.people set genders = private.clean_genders(p_genders) where id = me.id;
  elsif p_gender is not null then
    update public.people set genders = private.genders_legacy(p_gender, p_gender_word) where id = me.id;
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

grant execute on function
  public.update_partner(text, text, jsonb, jsonb, text, text),
  public.update_profile(jsonb, text, text, text, text)
  to authenticated;

drop function private.valid_gender(text);
drop function private.clean_word(text, text);

create or replace function private.validate_light(input jsonb, hh public.households) returns public.lights
language plpgsql stable set search_path = '' as $$
declare
  l public.lights;
  allowed text[];
  v text;
begin
  if jsonb_typeof(input) is distinct from 'object' then
    perform private.fail('bad_input', 'A profile needs who to meet, what you are open to, where and a headline.');
  end if;
  l.meet := private.meet_list(input -> 'meet');
  allowed := private.open_to_choices(hh.kind, l.meet);
  if jsonb_typeof(input -> 'open_to') is distinct from 'array'
     or jsonb_array_length(input -> 'open_to') = 0
     or exists (select 1 from jsonb_array_elements(input -> 'open_to') e
                where jsonb_typeof(e) <> 'string' or not ((e #>> '{}') = any (allowed))) then
    perform private.fail('bad_input', 'open_to needs at least one of ' || array_to_string(allowed, ', ')
      || ' (for a ' || hh.kind || ' profile meeting ' || array_to_string(l.meet, ', ') || ').');
  end if;
  l.open_to := private.enum_list(input -> 'open_to', allowed, 'open_to');
  l.places := private.enum_list(input -> 'where',
    array['in_person', 'vrchat', 'resonite', 'chilloutvr', 'second_life', 'other_vr', 'game', 'call'],
    'where');
  l.headline := private.trim(input ->> 'headline');
  if char_length(l.headline) < 3 then perform private.fail('bad_input', 'Give your profile a headline.'); end if;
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

-- Massage and tantra (exchange, never paid): one more "open to" value, offered to every single,
-- couple and group whoever they would like to meet, matching only itself across all kinds. The
-- boundary words "Clothed" and "Nude is fine" clash between two profiles like the older pairs, and
-- one profile cannot save both. Only create-or-replace: existing profiles and matches are unchanged.

create or replace function private.open_to_choices(kind text, meet text[]) returns text[]
language sql immutable set search_path = '' as $$
  select case when kind = 'single' then
    array(select o from unnest(array['friendship', 'talk_flirt', 'dating', 'casual', 'serious',
                                     'meet_couple', 'group_fun', 'massage_tantra']) with ordinality as t(o, n)
          where (o <> 'meet_couple' or 'couples' = any (meet))
            and (o <> 'group_fun' or 'groups' = any (meet))
          order by n)
  else
    array(select o from unnest(array['social', 'friendship', 'flirting', 'soft_swap', 'full_swap',
                                     'same_room', 'invite_single', 'massage_tantra']) with ordinality as t(o, n)
          where o <> 'invite_single'
             or exists (select 1 from unnest(meet) m where m not in ('couples', 'groups'))
          order by n)
  end
$$;

create or replace function private.open_to_fit(a public.lights, akind text, b public.lights, bkind text)
returns text[]
language plpgsql immutable set search_path = '' as $$
declare
  single_open constant text[] := array['friendship', 'talk_flirt', 'dating', 'casual', 'serious'];
  household_open constant text[] :=
    array['social', 'friendship', 'flirting', 'soft_swap', 'full_swap', 'same_room'];
  everyone_open constant text[] := array['massage_tantra'];
  o text[] := '{}';
  s public.lights;
  h public.lights;
  hk text;
  wants text;
begin
  if akind = 'single' and bkind = 'single' then
    o := private.overlap(a.open_to, b.open_to, single_open);
  elsif akind <> 'single' and bkind <> 'single' then
    o := private.overlap(a.open_to, b.open_to, household_open);
  else
    if akind = 'single' then s := a; h := b; hk := bkind; else s := b; h := a; hk := akind; end if;
    wants := case when hk = 'group' then 'group_fun' else 'meet_couple' end;
    if wants = any (s.open_to) and 'invite_single' = any (h.open_to) then
      o := array[wants, 'invite_single'];
    elsif 'friendship' = any (s.open_to)
       and ('friendship' = any (h.open_to) or 'social' = any (h.open_to)) then
      o := array['friendship'];
    end if;
  end if;
  o := o || private.overlap(a.open_to, b.open_to, everyone_open);
  return case when cardinality(o) > 0 then o end;
end
$$;

create or replace function private.open_to_label(o text) returns text
language sql immutable set search_path = '' as $$
  select case o
    when 'friendship' then 'Friendship' when 'talk_flirt' then 'Talk and flirt'
    when 'dating' then 'Dating' when 'casual' then 'Something casual'
    when 'serious' then 'Something serious' when 'meet_couple' then 'Meeting a couple'
    when 'group_fun' then 'Group fun' when 'social' then 'Social first'
    when 'flirting' then 'Flirting' when 'soft_swap' then 'Soft swap'
    when 'full_swap' then 'Full swap' when 'same_room' then 'Same room'
    when 'invite_single' then 'Inviting a single'
    when 'massage_tantra' then 'Massage and tantra (exchange, never paid)' else o
  end
$$;

create or replace function private.boundary_clash(a text[], b text[]) returns text
language sql immutable set search_path = '' as $$
  select c.x || ' / ' || c.y
  from (values
    (1, 'full swap', 'soft swap at most'),
    (2, 'full swap', 'no swapping'),
    (3, 'voice on', 'no voice on first date'),
    (4, 'same room', 'separate rooms'),
    (5, 'clothed', 'nude is fine')
  ) as c(n, x, y),
  lateral (select array(select lower(s) from unnest(a) s) as la,
                  array(select lower(s) from unnest(b) s) as lb) as l
  where (c.x = any (l.la) and c.y = any (l.lb)) or (c.y = any (l.la) and c.x = any (l.lb))
  order by c.n
  limit 1
$$;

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
  if 'clothed' = any (array(select lower(b) from unnest(l.boundaries) b))
     and 'nude is fine' = any (array(select lower(b) from unnest(l.boundaries) b)) then
    perform private.fail('bad_input', 'Choose "Clothed" or "Nude is fine", not both: they clash.');
  end if;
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

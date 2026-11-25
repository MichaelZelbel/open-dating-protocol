-- Purpose as a setting, part 2: the offered "open to" values (one list from the settings), what can
-- be chosen, matched, shown and saved follows it. It has a migration. With no key set every function
-- returns what it did before (0039, 0041).
--
-- Presets (purpose): dating and unset = every value; friends = friendship, social; walking =
-- friendship; hangouts = friendship, social, group_fun. An open_to setting wins over the preset.
-- A term the instance does not offer never makes a match, and a profile keeps the ones it holds when
-- it is edited.

create function private.offered_open_to() returns text[]
language sql stable set search_path = '' as $$
  select case
    when private.app_setting('open_to') is not null
      then array(select jsonb_array_elements_text(private.app_setting('open_to')))
    when private.app_setting_text('purpose') = 'friends' then array['friendship', 'social']
    when private.app_setting_text('purpose') = 'walking' then array['friendship']
    when private.app_setting_text('purpose') = 'hangouts' then array['friendship', 'social', 'group_fun']
    else array['friendship', 'talk_flirt', 'dating', 'casual', 'serious', 'meet_couple', 'group_fun',
               'massage_tantra', 'social', 'flirting', 'soft_swap', 'full_swap', 'same_room', 'invite_single']
  end
$$;

-- Today's lists of values per kind of profile (0039), before the instance's own list is applied.
create function private.open_to_base(kind text, meet text[]) returns text[]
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

create or replace function private.open_to_choices(kind text, meet text[]) returns text[]
language sql stable set search_path = '' as $$
  select array(select o from unnest(private.open_to_base(kind, meet)) with ordinality as t(o, n)
               where o = any (private.offered_open_to()) order by n)
$$;

-- Each side's values count only when the instance offers them.
create or replace function private.open_to_fit(a public.lights, akind text, b public.lights, bkind text)
returns text[]
language plpgsql stable set search_path = '' as $$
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
  offered constant text[] := private.offered_open_to();
begin
  a.open_to := array(select x from unnest(a.open_to) x where x = any (offered));
  b.open_to := array(select x from unnest(b.open_to) x where x = any (offered));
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

create or replace function private.open_to_friends(l public.lights, hkind text) returns boolean
language sql stable set search_path = '' as $$
  select ('friendship' = any (l.open_to) and 'friendship' = any (private.offered_open_to()))
      or (hkind <> 'single' and 'social' = any (l.open_to) and 'social' = any (private.offered_open_to()))
$$;

create or replace function private.like_kinds_for(a public.lights, akind text, b public.lights, bkind text)
returns text[]
language sql stable set search_path = '' as $$
  select coalesce(array_agg(t.k order by t.o), '{}')
  from (values
    (1, 'date', exists (select 1 from unnest(coalesce(private.open_to_fit(a, akind, b, bkind), '{}')) x
                        where x not in ('friendship', 'social'))),
    (2, 'friends', private.open_to_friends(a, akind) and private.open_to_friends(b, bkind))
  ) as t(o, k, fits)
  where t.fits
$$;

-- True when the instance offers any "open to" value that is about dating or intimacy. Without one
-- (walking, friends, hangouts) there are no massage and tantra boundary words, no intimate tags and
-- no date like: the database refuses them, whichever door they come through.
create function private.intimate_offered() returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from unnest(private.offered_open_to()) o
                 where o not in ('friendship', 'social', 'group_fun'))
$$;

-- Under the walking purpose friendship reads "Walking partner".
create or replace function private.open_to_label(o text) returns text
language sql stable set search_path = '' as $$
  select case o
    when 'friendship' then case when private.app_setting_text('purpose') = 'walking'
                                then 'Walking partner' else 'Friendship' end
    when 'talk_flirt' then 'Talk and flirt'
    when 'dating' then 'Dating' when 'casual' then 'Something casual'
    when 'serious' then 'Something serious' when 'meet_couple' then 'Meeting a couple'
    when 'group_fun' then 'Group fun' when 'social' then 'Social first'
    when 'flirting' then 'Flirting' when 'soft_swap' then 'Soft swap'
    when 'full_swap' then 'Full swap' when 'same_room' then 'Same room'
    when 'invite_single' then 'Inviting a single'
    when 'massage_tantra' then 'Massage and tantra (exchange, never paid)' else o
  end
$$;

-- kept: the values the profile already holds, which a save may keep even when no longer offered.
create or replace function private.validate_light(input jsonb, hh public.households, kept text[] default '{}') returns public.lights
language plpgsql stable set search_path = '' as $$
declare
  l public.lights;
  allowed text[];
  permitted text[];
  v text;
begin
  if jsonb_typeof(input) is distinct from 'object' then
    perform private.fail('bad_input', 'A profile needs who to meet, what you are open to, where and a headline.');
  end if;
  l.meet := private.meet_list(input -> 'meet');
  allowed := private.open_to_choices(hh.kind, l.meet);
  permitted := allowed || array(select k from unnest(kept) k
                                where k = any (private.open_to_base(hh.kind, l.meet)) and k <> all (allowed));
  if jsonb_typeof(input -> 'open_to') is distinct from 'array'
     or jsonb_array_length(input -> 'open_to') = 0
     or exists (select 1 from jsonb_array_elements(input -> 'open_to') e
                where jsonb_typeof(e) <> 'string' or not ((e #>> '{}') = any (permitted))) then
    perform private.fail('bad_input', 'open_to needs at least one of ' || array_to_string(allowed, ', ')
      || ' (for a ' || hh.kind || ' profile meeting ' || array_to_string(l.meet, ', ') || ').');
  end if;
  l.open_to := private.enum_list(input -> 'open_to', permitted, 'open_to');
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
  if not private.intimate_offered()
     and exists (select 1 from unnest(l.boundaries) b
                 where lower(b) in ('massage only', 'clothed', 'nude is fine', 'tantra practice, not sex')) then
    perform private.fail('bad_input', 'This app does not offer that boundary. Leave out Massage only, Clothed, Nude is fine and Tantra practice, not sex.');
  end if;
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

drop function private.validate_light(jsonb, public.households);

-- Unchanged (0009) but for passing the profile's own values to the check.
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
  n := private.validate_light(p_light, hh, l.open_to);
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

-- What the app and the assistant offer: the effective list and the purpose.
create function public.app_choices() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'purpose', coalesce(private.app_setting_text('purpose'), 'dating'),
    'open_to', to_jsonb(private.offered_open_to()),
    'purpose_word', case when private.app_setting_text('purpose') = 'walking' then 'walking partner' end)
$$;
revoke all on function public.app_choices() from public;
grant execute on function public.app_choices() to anon, authenticated;
revoke all on function private.offered_open_to(), private.open_to_base(text, text[]),
  private.intimate_offered() from public, anon, authenticated;

-- Intimate tags (0033), unchanged but for the refusal: an instance that offers nothing about dating
-- or intimacy stores none and shows none. Clearing the settings stays possible.
create or replace function private.validate_intimate_tags(p_settings jsonb) returns text[]
language plpgsql stable set search_path = '' as $$
declare
  requested text[];
begin
  if jsonb_typeof(p_settings) is distinct from 'object'
     or jsonb_typeof(p_settings -> 'tags') is distinct from 'array'
     or jsonb_typeof(p_settings -> 'show') is distinct from 'boolean'
     or coalesce(p_settings ->> 'visibility', '') not in ('nobody', 'matches', 'reciprocal')
     then
    perform private.fail('bad_tags', 'Check your intimate tags and who can see them.');
  end if;
  if not private.intimate_offered()
     and (jsonb_array_length(p_settings -> 'tags') > 0 or (p_settings ->> 'show')::boolean) then
    perform private.fail('bad_tags', 'This app does not offer these settings.');
  end if;
  if jsonb_array_length(p_settings -> 'tags') > 30 or exists (select 1 from jsonb_array_elements(p_settings -> 'tags') v(value)
             where jsonb_typeof(v.value) <> 'string') then
    perform private.fail('bad_tags', 'Choose intimate tags from the list.');
  end if;
  requested := array(select jsonb_array_elements_text(p_settings -> 'tags'));
  if exists (select 1 from unnest(requested) v(id)
             where not exists (select 1 from private.profile_tag_catalogue c where c.id = v.id and c.intimate))
     or cardinality(requested) <> (select count(distinct id) from unnest(requested) v(id))
     or (select count(*) from private.profile_tag_catalogue c where c.id = any(requested) and c.bucket = 'intimate-kinks') > 10 then
    perform private.fail('bad_tags', 'Choose each intimate tag once, with up to 10 kinds of play.');
  end if;
  return requested;
end
$$;
revoke all on function private.validate_intimate_tags(jsonb) from public;

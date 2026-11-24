-- Ordinary tags are a searchable projection of portable interest terms. Intimate choices live
-- with the signed-in member in Cherishly only and are serialized through viewer-aware reads.
create table private.profile_tag_catalogue (
  id text primary key,
  label text not null,
  bucket text not null,
  intimate boolean not null
);
alter table private.profile_tag_catalogue enable row level security;
revoke all on private.profile_tag_catalogue from public, anon, authenticated;

-- Snapshot of the catalogue at the time of this migration. The app lists it in tags.ts.
insert into private.profile_tag_catalogue(id, label, bucket, intimate) values
  ('clubbing', 'Clubbing', 'interests', false),
  ('concerts', 'Concerts', 'interests', false),
  ('festivals', 'Festivals', 'interests', false),
  ('dancing', 'Dancing', 'interests', false),
  ('karaoke', 'Karaoke', 'interests', false),
  ('bars-and-pubs', 'Bars and pubs', 'interests', false),
  ('cafes', 'Cafés', 'interests', false),
  ('theater', 'Theater', 'interests', false),
  ('museums', 'Museums', 'interests', false),
  ('stand-up-comedy', 'Stand-up comedy', 'interests', false),
  ('board-games', 'Board games', 'interests', false),
  ('escape-rooms', 'Escape rooms', 'interests', false),
  ('pub-quiz', 'Pub quiz', 'interests', false),
  ('cooking', 'Cooking', 'interests', false),
  ('baking', 'Baking', 'interests', false),
  ('movies', 'Movies', 'interests', false),
  ('series', 'Series', 'interests', false),
  ('anime', 'Anime', 'interests', false),
  ('reading', 'Reading', 'interests', false),
  ('podcasts', 'Podcasts', 'interests', false),
  ('gardening', 'Gardening', 'interests', false),
  ('diy', 'DIY', 'interests', false),
  ('crafts', 'Crafts', 'interests', false),
  ('cuddling-on-the-couch', 'Cuddling on the couch', 'interests', false),
  ('dogs', 'Dogs', 'interests', false),
  ('cats', 'Cats', 'interests', false),
  ('other-pets', 'Other pets', 'interests', false),
  ('art', 'Art', 'interests', false),
  ('drawing', 'Drawing', 'interests', false),
  ('painting', 'Painting', 'interests', false),
  ('photography', 'Photography', 'interests', false),
  ('videography', 'Videography', 'interests', false),
  ('writing', 'Writing', 'interests', false),
  ('poetry', 'Poetry', 'interests', false),
  ('making-music', 'Making music', 'interests', false),
  ('singing', 'Singing', 'interests', false),
  ('fashion', 'Fashion', 'interests', false),
  ('cosplay', 'Cosplay', 'interests', false),
  ('3d-modeling', '3D modeling', 'interests', false),
  ('content-creation', 'Content creation', 'interests', false),
  ('philosophy', 'Philosophy', 'interests', false),
  ('psychology', 'Psychology', 'interests', false),
  ('science', 'Science', 'interests', false),
  ('history', 'History', 'interests', false),
  ('politics', 'Politics', 'interests', false),
  ('languages', 'Languages', 'interests', false),
  ('spirituality', 'Spirituality', 'interests', false),
  ('meditation', 'Meditation', 'interests', false),
  ('astronomy', 'Astronomy', 'interests', false),
  ('true-crime', 'True crime', 'interests', false),
  ('technology', 'Technology', 'interests', false),
  ('programming', 'Programming', 'interests', false),
  ('ai', 'AI', 'interests', false),
  ('chess', 'Chess', 'interests', false),
  ('travel', 'Travel', 'interests', false),
  ('hiking', 'Hiking', 'interests', false),
  ('camping', 'Camping', 'interests', false),
  ('nature', 'Nature', 'interests', false),
  ('road-trips', 'Road trips', 'interests', false),
  ('beach', 'Beach', 'interests', false),
  ('mountains', 'Mountains', 'interests', false),
  ('backpacking', 'Backpacking', 'interests', false),
  ('fitness', 'Fitness', 'interests', false),
  ('running', 'Running', 'interests', false),
  ('yoga', 'Yoga', 'interests', false),
  ('cycling', 'Cycling', 'interests', false),
  ('swimming', 'Swimming', 'interests', false),
  ('climbing', 'Climbing', 'interests', false),
  ('martial-arts', 'Martial arts', 'interests', false),
  ('football', 'Football (soccer)', 'interests', false),
  ('tennis', 'Tennis', 'interests', false),
  ('skiing', 'Skiing', 'interests', false),
  ('snowboarding', 'Snowboarding', 'interests', false),
  ('watching-sports', 'Watching sports', 'interests', false),
  ('restaurants', 'Restaurants', 'interests', false),
  ('street-food', 'Street food', 'interests', false),
  ('wine', 'Wine', 'interests', false),
  ('craft-beer', 'Craft beer', 'interests', false),
  ('coffee', 'Coffee', 'interests', false),
  ('tea', 'Tea', 'interests', false),
  ('sweets', 'Sweets', 'interests', false),
  ('vegetarian', 'Vegetarian', 'interests', false),
  ('vegan', 'Vegan', 'interests', false),
  ('video-games', 'Video games', 'interests', false),
  ('cozy-games', 'Cozy games', 'interests', false),
  ('strategy-games', 'Strategy games', 'interests', false),
  ('shooters', 'Shooters', 'interests', false),
  ('rpgs', 'RPGs', 'interests', false),
  ('mmos', 'MMOs', 'interests', false),
  ('retro-games', 'Retro games', 'interests', false),
  ('tabletop-rpgs', 'Tabletop RPGs (D&D)', 'interests', false),
  ('roleplaying', 'Roleplaying', 'interests', false),
  ('vr', 'VR', 'interests', false),
  ('vrchat', 'VRChat', 'interests', false),
  ('resonite', 'Resonite', 'interests', false),
  ('second-life', 'Second Life', 'interests', false),
  ('streaming', 'Streaming', 'interests', false),
  ('esports', 'Esports', 'interests', false),
  ('pop', 'Pop', 'interests', false),
  ('rock', 'Rock', 'interests', false),
  ('metal', 'Metal', 'interests', false),
  ('punk', 'Punk', 'interests', false),
  ('indie', 'Indie', 'interests', false),
  ('hip-hop', 'Hip hop', 'interests', false),
  ('r-and-b', 'R&B', 'interests', false),
  ('electronic', 'Electronic', 'interests', false),
  ('techno', 'Techno', 'interests', false),
  ('house', 'House', 'interests', false),
  ('jazz', 'Jazz', 'interests', false),
  ('classical', 'Classical', 'interests', false),
  ('k-pop', 'K-pop', 'interests', false),
  ('j-pop', 'J-pop', 'interests', false),
  ('latin', 'Latin', 'interests', false),
  ('country', 'Country', 'interests', false),
  ('introvert', 'Introvert', 'who-i-am', false),
  ('extrovert', 'Extrovert', 'who-i-am', false),
  ('ambivert', 'Ambivert', 'who-i-am', false),
  ('night-owl', 'Night owl', 'who-i-am', false),
  ('early-bird', 'Early bird', 'who-i-am', false),
  ('homebody', 'Homebody', 'who-i-am', false),
  ('adventurer', 'Adventurer', 'who-i-am', false),
  ('nerd', 'Nerd', 'who-i-am', false),
  ('neurodivergent', 'Neurodivergent', 'who-i-am', false),
  ('deaf-or-hard-of-hearing', 'Deaf or hard of hearing', 'who-i-am', false),
  ('sign-language', 'Sign language', 'who-i-am', false),
  ('lgbtq-plus', 'LGBTQ+', 'who-i-am', false),
  ('parent', 'Parent', 'who-i-am', false),
  ('sober', 'Sober', 'who-i-am', false),
  ('non-smoker', 'Non-smoker', 'who-i-am', false),
  ('420-friendly', '420-friendly', 'who-i-am', false),
  ('dad-jokes', 'Dad jokes', 'who-i-am', false),
  ('words-of-affirmation', 'Words of affirmation', 'love-languages', false),
  ('quality-time', 'Quality time', 'love-languages', false),
  ('physical-touch', 'Physical touch', 'love-languages', false),
  ('acts-of-service', 'Acts of service', 'love-languages', false),
  ('gifts', 'Gifts', 'love-languages', false),
  ('monogamous', 'Monogamous', 'relationship-style', false),
  ('open-relationship', 'Open relationship', 'relationship-style', false),
  ('polyamorous', 'Polyamorous', 'relationship-style', false),
  ('solo-poly', 'Solo poly', 'relationship-style', false),
  ('relationship-anarchy', 'Relationship anarchy', 'relationship-style', false),
  ('swinging', 'Swinging', 'relationship-style', false),
  ('exploring-non-monogamy', 'Exploring non-monogamy', 'relationship-style', false),
  ('dominant', 'Dominant', 'intimate-roles', true),
  ('submissive', 'Submissive', 'intimate-roles', true),
  ('switch', 'Switch', 'intimate-roles', true),
  ('top', 'Top', 'intimate-roles', true),
  ('bottom', 'Bottom', 'intimate-roles', true),
  ('versatile', 'Versatile', 'intimate-roles', true),
  ('owner', 'Owner', 'intimate-kinks', true),
  ('pet', 'Pet', 'intimate-kinks', true),
  ('master-mistress', 'Master/Mistress', 'intimate-kinks', true),
  ('slave', 'Slave', 'intimate-kinks', true),
  ('caregiver', 'Caregiver (Daddy/Mommy)', 'intimate-kinks', true),
  ('little', 'Little', 'intimate-kinks', true),
  ('rigger', 'Rigger', 'intimate-kinks', true),
  ('rope-bunny', 'Rope bunny', 'intimate-kinks', true),
  ('sadist', 'Sadist', 'intimate-kinks', true),
  ('masochist', 'Masochist', 'intimate-kinks', true),
  ('brat-tamer', 'Brat tamer', 'intimate-kinks', true),
  ('brat', 'Brat', 'intimate-kinks', true),
  ('primal-hunter', 'Primal hunter', 'intimate-kinks', true),
  ('primal-prey', 'Primal prey', 'intimate-kinks', true),
  ('voyeur', 'Voyeur', 'intimate-kinks', true),
  ('exhibitionist', 'Exhibitionist', 'intimate-kinks', true),
  ('experimentalist', 'Experimentalist', 'intimate-kinks', true),
  ('vanilla', 'Vanilla', 'intimate-kinks', true),
  ('sensual-and-slow', 'Sensual and slow', 'intimate-kinks', true),
  ('tantra', 'Tantra', 'intimate-kinks', true),
  ('roleplay', 'Roleplay', 'intimate-kinks', true),
  ('aries', 'Aries', 'zodiac', false),
  ('taurus', 'Taurus', 'zodiac', false),
  ('gemini', 'Gemini', 'zodiac', false),
  ('cancer', 'Cancer', 'zodiac', false),
  ('leo', 'Leo', 'zodiac', false),
  ('virgo', 'Virgo', 'zodiac', false),
  ('libra', 'Libra', 'zodiac', false),
  ('scorpio', 'Scorpio', 'zodiac', false),
  ('sagittarius', 'Sagittarius', 'zodiac', false),
  ('capricorn', 'Capricorn', 'zodiac', false),
  ('aquarius', 'Aquarius', 'zodiac', false),
  ('pisces', 'Pisces', 'zodiac', false),
  ('intj', 'INTJ', 'personality', false),
  ('intp', 'INTP', 'personality', false),
  ('entj', 'ENTJ', 'personality', false),
  ('entp', 'ENTP', 'personality', false),
  ('infj', 'INFJ', 'personality', false),
  ('infp', 'INFP', 'personality', false),
  ('enfj', 'ENFJ', 'personality', false),
  ('enfp', 'ENFP', 'personality', false),
  ('istj', 'ISTJ', 'personality', false),
  ('isfj', 'ISFJ', 'personality', false),
  ('estj', 'ESTJ', 'personality', false),
  ('esfj', 'ESFJ', 'personality', false),
  ('istp', 'ISTP', 'personality', false),
  ('isfp', 'ISFP', 'personality', false),
  ('estp', 'ESTP', 'personality', false),
  ('esfp', 'ESFP', 'personality', false);

alter table public.people add column tags text[] not null default '{}';

create function private.tag_word(value text) returns text
language sql immutable set search_path = '' as $$
  select lower(regexp_replace(value, '^[[:space:]]+|[[:space:]]+$', '', 'g'))
$$;

create unique index profile_tags_normalized_label on private.profile_tag_catalogue(private.tag_word(label));

create function private.project_person_interests() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select coalesce(array_agg(s.tag_id order by s.position) filter (where s.tag_id is not null), '{}'),
         coalesce(array_agg(s.word order by s.position) filter (where s.tag_id is null), '{}')
    into new.tags, new.interests
  from (
    select distinct on (private.tag_word(v.word)) v.word, v.position, c.id as tag_id
    from unnest(new.interests) with ordinality v(word, position)
    left join private.profile_tag_catalogue c
      on not c.intimate and private.tag_word(c.label) = private.tag_word(v.word)
    where private.tag_word(v.word) <> ''
    order by private.tag_word(v.word), v.position
  ) s;
  return new;
end
$$;
revoke all on function private.project_person_interests() from public;

create trigger project_person_interests before insert or update of interests on public.people
  for each row execute function private.project_person_interests();

-- Migrate exact ordinary labels only. Unknown words and old public prose keep their spelling.
update public.people set interests = interests;

create table private.person_intimate_tags (
  user_id uuid primary key references public.accounts(user_id) on delete cascade,
  tags text[] not null default '{}',
  show boolean not null default false,
  visibility text not null default 'nobody' check (visibility in ('nobody', 'matches', 'reciprocal'))
);
alter table private.person_intimate_tags enable row level security;
revoke all on private.person_intimate_tags from public, anon, authenticated;

-- Only the authenticated member may read their complete settings, including choices hidden
-- from everyone else. The keyed assistant must be permitted to work on the person's profile.
create function public.my_intimate_tags(p_key text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  saved private.person_intimate_tags;
begin
  perform private.require_may(a, 'post_lights', 'read intimate tag settings');
  select * into saved from private.person_intimate_tags where user_id = a.user_id;
  return jsonb_build_object('tags', coalesce(saved.tags, '{}'),
    'show', coalesce(saved.show, false), 'visibility', coalesce(saved.visibility, 'nobody'));
end
$$;
revoke all on function public.my_intimate_tags(text) from public;
grant execute on function public.my_intimate_tags(text) to anon, authenticated;

create function private.validate_intimate_tags(p_settings jsonb) returns text[]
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

create function public.save_intimate_tags(p_settings jsonb, p_key text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  requested text[];
begin
  perform private.require_may(a, 'post_lights', 'change intimate tag settings');
  requested := private.validate_intimate_tags(p_settings);
  insert into private.person_intimate_tags(user_id, tags, show, visibility)
  values (a.user_id, requested, (p_settings ->> 'show')::boolean, p_settings ->> 'visibility')
  on conflict (user_id) do update set tags = excluded.tags, show = excluded.show, visibility = excluded.visibility;
end
$$;
revoke all on function public.save_intimate_tags(jsonb, text) from public;
grant execute on function public.save_intimate_tags(jsonb, text) to anon, authenticated;

create function private.visible_intimate_tags(viewer text, target public.people, sample boolean) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  viewer_household text;
  choices private.person_intimate_tags;
  reader private.person_intimate_tags;
  matched boolean;
begin
  if viewer is null or sample or not target.joined then return null; end if;
  select i.* into choices from private.person_intimate_tags i
    join public.accounts a using (user_id) where a.person_id = target.id;
  if choices.user_id is null or cardinality(choices.tags) = 0 then return null; end if;
  if viewer = target.id then return to_jsonb(choices.tags); end if;
  if choices.visibility = 'nobody' then return null; end if;

  select i.* into reader from private.person_intimate_tags i
    join public.accounts a using (user_id) where a.person_id = viewer;
  if reader.user_id is null or not reader.show or reader.visibility = 'nobody'
     or cardinality(reader.tags) = 0 then return null; end if;

  viewer_household := private.household_of(viewer);
  if viewer_household is null or viewer_household = target.household_id
     or private.blocked_between(viewer_household, target.household_id)
     or not exists (select 1 from public.lights l where l.household_id = target.household_id and private.is_live(l))
     or not exists (select 1 from public.lights l where l.household_id = viewer_household and private.is_live(l)) then
    return null;
  end if;

  if choices.visibility = 'matches' or reader.visibility = 'matches' then
    select exists(select 1 from public.conversations c
      where (c.household_a = viewer_household and c.household_b = target.household_id)
         or (c.household_b = viewer_household and c.household_a = target.household_id))
      into matched;
    if not matched then return null; end if;
  end if;
  return to_jsonb(choices.tags);
end
$$;
revoke all on function private.visible_intimate_tags(text, public.people, boolean) from public;

create or replace function private.person_json(p public.people) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', p.id, 'name', p.name, 'age', p.age, 'genders', to_jsonb(p.genders),
    'pronouns', p.pronouns, 'orientation', p.orientation, 'boundaries', to_jsonb(p.boundaries),
    'tags', to_jsonb(p.tags), 'interests', to_jsonb(p.interests), 'joined', p.joined, 'verified', p.verified))
$$;

create function private.household_json(h public.households, viewer text, own_private boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.household_json(h) || jsonb_build_object('people', coalesce((
    select jsonb_agg(private.person_json(p) || coalesce(
      jsonb_strip_nulls(jsonb_build_object('intimate_tags', case when p.id <> viewer or own_private then private.visible_intimate_tags(viewer, p, h.example) end)),
      '{}'::jsonb) order by p.position, p.id)
    from public.people p where p.household_id = h.id), '[]'))
$$;
revoke all on function private.household_json(public.households, text, boolean) from public;

create function private.tag_aware_view(viewer text, full_view boolean, own_private boolean) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  vh text := private.household_of(viewer);
begin
  return jsonb_build_object(
    'version', 2,
    'households', coalesce((
      select jsonb_agg(private.household_json(h, viewer, own_private) order by h.created_at, h.id)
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

revoke all on function private.tag_aware_view(text, boolean, boolean) from public;

create or replace function private.view_for(viewer text, full_view boolean default true) returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.tag_aware_view(viewer, full_view, true)
$$;

create or replace function public.assistant_view(p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  permission public.mandates;
begin
  if p_key is null or p_key = '' then perform private.fail('bad_key', 'No assistant key.'); end if;
  perform private.refresh_examples();
  perform private.settle();
  a := private.actor(p_key);
  select * into permission from public.mandates m where m.person_id = a.person_id;
  return jsonb_build_object('person_id', a.person_id,
    'state', private.tag_aware_view(a.person_id, coalesce(permission.browse, false),
      coalesce(permission.post_lights, false)));
end
$$;

-- Public labels are the terms persisted by the interoperable record. Validate new selections
-- before an app-managed identity writes that record, using the same bounds as the picker.
create function private.validate_public_tags(requested jsonb, saved public.people) returns text[]
language plpgsql stable set search_path = '' as $$
declare
  tag_ids text[];
  words text[];
  result text[];
begin
  if jsonb_typeof(requested) is distinct from 'object'
     or (requested ? 'tags' and jsonb_typeof(requested -> 'tags') <> 'array')
     or (requested ? 'interests' and jsonb_typeof(requested -> 'interests') <> 'array') then
    perform private.fail('bad_tags', 'Check your tag choices.');
  end if;
  if exists (select 1 from jsonb_array_elements(requested -> 'tags') v(value) where jsonb_typeof(v.value) <> 'string')
     or exists (select 1 from jsonb_array_elements(requested -> 'interests') v(value) where jsonb_typeof(v.value) <> 'string') then
    perform private.fail('bad_tags', 'Each tag must be a word.');
  end if;
  tag_ids := case when requested ? 'tags' then array(select jsonb_array_elements_text(requested -> 'tags'))
    else coalesce(saved.tags, '{}') end;
  words := case when requested ? 'interests' then array(select jsonb_array_elements_text(requested -> 'interests'))
    else coalesce(saved.interests, '{}') end;

  if exists(select 1 from unnest(tag_ids) v(id)
            where not exists(select 1 from private.profile_tag_catalogue c where c.id = v.id and not intimate))
     or cardinality(tag_ids) <> (select count(distinct id) from unnest(tag_ids) v(id)) then
    perform private.fail('bad_tags', 'Choose each public tag once from the list.');
  end if;
  if cardinality(words) <> (select count(distinct private.tag_word(word)) from unnest(words) v(word))
     or exists(select 1 from unnest(words) v(word)
               where private.tag_word(v.word) = ''
                 or (char_length(v.word) > 40 and not (v.word = any(coalesce(saved.interests, '{}'))))
                 or octet_length(v.word) > 120
                 or exists(select 1 from private.profile_tag_catalogue c
                   where private.tag_word(c.label) = private.tag_word(v.word)
                     and (not c.intimate or not exists(select 1 from unnest(saved.interests) old(word)
                       where private.tag_word(old.word) = private.tag_word(v.word))))) then
    perform private.fail('bad_tags', 'Use distinct words up to 40 characters, and select named tags from their group.');
  end if;
  if exists (
    select 1 from private.profile_tag_catalogue c where c.id = any(tag_ids)
    group by c.bucket
    having count(*) + case when c.bucket = 'interests' then cardinality(words) else 0 end >
      case c.bucket when 'interests' then 10 when 'who-i-am' then 5
        when 'love-languages' then 2 when 'relationship-style' then 2 else 1 end
  ) or cardinality(words) > 10 then
    perform private.fail('bad_tags', 'There are too many tags in one group.');
  end if;

  select coalesce(array_agg(c.label order by v.position), '{}') || words into result
  from unnest(tag_ids) with ordinality v(id, position)
  join private.profile_tag_catalogue c on c.id = v.id;
  return result;
end
$$;
revoke all on function private.validate_public_tags(jsonb, public.people) from public;

-- Used by the dedicated Edge command only. The key's existing mandate and ownership decide
-- which record it may write. No credential, selection, or member identifier is supplied blindly
-- to the hosted profile service. A connected external identity cannot be edited with this method.
create function public.prepare_assistant_tag_write(p_key text, p_profile_id text, p_people jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people := private.mine(a.person_id);
  link public.odp_profile_links;
  managed_did text;
  changes jsonb := '[]';
  requested jsonb;
  target public.people;
  member_key text;
begin
  perform private.require_may(a, 'post_lights', 'change profile tags');
  if p_key is null or p_key = '' then perform private.fail('bad_key', 'No assistant key.'); end if;
  select * into link from public.odp_profile_links where household_id = me.household_id and active;
  select did into managed_did from public.odp_managed_accounts where user_id = a.user_id;
  if link.did is null or link.author_user_id is distinct from a.user_id
      or link.did is distinct from managed_did then
    perform private.fail('portable_edit_required', 'Edit these interests in the Cherishly app using the profile owner’s sign-in.');
  end if;
  if p_profile_id is not null and not exists(select 1 from public.lights l
     where l.household_id = me.household_id and l.id = p_profile_id and l.retired_at is null) then
    perform private.fail('no_light', 'That profile is not in your person’s account.');
  end if;
  if jsonb_typeof(p_people) is distinct from 'array' then
    perform private.fail('bad_tags', 'Give a list of members to edit.');
  end if;
  if jsonb_array_length(p_people) not between 1 and 6
     or jsonb_array_length(p_people) <> (select count(distinct v.value ->> 'person_id') from jsonb_array_elements(p_people) v(value)) then
    perform private.fail('bad_tags', 'Give each member and their choices once.');
  end if;
  for requested in select * from jsonb_array_elements(p_people) loop
    if not (requested ? 'tags' or requested ? 'interests') then
      perform private.fail('bad_tags', 'Give the tags or interests you want to change.');
    end if;
    select * into target from public.people
      where id = requested ->> 'person_id' and household_id = me.household_id
        and (id = me.id or not joined);
    if not found then perform private.fail('not_permitted', 'That person edits their own choices.'); end if;
    select m.member_key into member_key from public.odp_member_links m
      where m.person_id = target.id and m.household_id = me.household_id;
    if member_key is null then
      perform private.fail('portable_edit_required', 'Open the profile in Cherishly to reconnect this person’s choices.');
    end if;
    changes := changes || jsonb_build_array(jsonb_build_object('memberKey', member_key,
      'interests', private.validate_public_tags(requested, target),
      'previous', coalesce((select array_agg(c.label) from private.profile_tag_catalogue c
        where c.id = any(target.tags)), '{}') || target.interests));
  end loop;
  return jsonb_build_object('user_id', a.user_id, 'did', link.did, 'profile_uri', link.profile_uri,
    'changes', changes);
end
$$;
revoke all on function public.prepare_assistant_tag_write(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.prepare_assistant_tag_write(text, text, jsonb) to service_role;

-- Repair the derived index from the read-back portable terms. If the member link moved since
-- preparation, it is left alone for the normal Space projector to reconcile.
create function public.project_assistant_tag_write(p_did text, p_user_id uuid, p_changes jsonb) returns void
language sql security definer set search_path = '' as $$
  update public.people p set interests = array(select jsonb_array_elements_text(change.value -> 'interests'))
    from public.odp_profile_links l join public.odp_member_links m on m.household_id = l.household_id
    join jsonb_array_elements(p_changes) change(value) on m.member_key = change.value ->> 'memberKey'
    where l.did = p_did and l.author_user_id = p_user_id and l.active and p.id = m.person_id
      and p.household_id = l.household_id
$$;
revoke all on function public.project_assistant_tag_write(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.project_assistant_tag_write(text, uuid, jsonb) to service_role;

alter table public.odp_profile_links
  drop constraint odp_profile_links_check,
  drop constraint odp_profile_links_check1,
  drop constraint odp_owner_space_addresses,
  drop constraint odp_owner_legacy_addresses;
alter table private.intimate_space_settings drop constraint intimate_space_settings_check;

alter table public.odp_profile_links
  add constraint odp_profile_links_check check (profile_uri like 'at://%/space/com.opendatingprotocol.datingSpace/%/' || did || '/com.opendatingprotocol.profile/self') not valid,
  add constraint odp_profile_links_check1 check (listing_uri like 'at://%/space/com.opendatingprotocol.datingSpace/%/' || did || '/com.opendatingprotocol.listing/%') not valid,
  add constraint odp_owner_space_addresses check (
    space_uri is null or (
      space_uri = 'at://' || did || '/space/com.opendatingprotocol.datingSpace/profile'
      and profile_uri = space_uri || '/' || did || '/com.opendatingprotocol.profile/self'
      and listing_uri like space_uri || '/' || did || '/com.opendatingprotocol.listing/%'
    )
  ) not valid,
  add constraint odp_owner_legacy_addresses check (
    (legacy_profile_uri is null and legacy_listing_uri is null) or (
      space_uri is not null and legacy_profile_uri is not null and legacy_listing_uri is not null
      and legacy_profile_uri = 'at://did:plc:d3dxmnets3bsqzyrkuja6alw/space/com.opendatingprotocol.datingSpace/main/'
          || did || '/com.opendatingprotocol.profile/self'
      and legacy_listing_uri like 'at://did:plc:d3dxmnets3bsqzyrkuja6alw/space/com.opendatingprotocol.datingSpace/main/'
          || did || '/com.opendatingprotocol.listing/%'
    )
  ) not valid;

create or replace function private.intimate_space_uri_for(p_did text, p_uri text) returns boolean
language sql immutable set search_path = '' as $$
  select starts_with(p_uri, prefix) and substring(p_uri from length(prefix) + 1) ~ '^[0-9a-f]{32}$'
  from (select 'at://' || p_did || '/space/com.opendatingprotocol.intimateSpace/intimate-' as prefix) expected
$$;
alter table private.intimate_space_settings add constraint intimate_space_settings_check
  check (private.intimate_space_uri_for(owner_did, space_uri)) not valid;
select t.user('00000000-0000-4000-8000-000000005801', 'space-beta@test.invalid', 'Space Beta');
select t.user('00000000-0000-4000-8000-000000005802', 'space-beta-unchanged@test.invalid', 'Space Beta Unchanged');

insert into public.households(id, kind, display_name)
values ('hh_beta_shared_fixture', 'single', 'Shared fixture'),
       ('hh_beta_owner_fixture', 'single', 'Owner fixture');

insert into public.odp_profile_links(household_id, did, space_uri, profile_uri, listing_uri,
  legacy_profile_uri, legacy_listing_uri, active)
select 'hh_beta_shared_fixture', 'did:plc:betasharedfixture', null,
  shared || '/did:plc:betasharedfixture/com.opendatingprotocol.profile/self',
  shared || '/did:plc:betasharedfixture/com.opendatingprotocol.listing/2222222222222',
  null, null, false
from (values ('at://did:plc:authorityfixture/space/com.opendatingprotocol.datingSpace/main')) s(shared)
union all
select 'hh_beta_owner_fixture', 'did:plc:betaownerfixture', owned,
  owned || '/did:plc:betaownerfixture/com.opendatingprotocol.profile/self',
  owned || '/did:plc:betaownerfixture/com.opendatingprotocol.listing/2222222222223',
  shared || '/did:plc:betaownerfixture/com.opendatingprotocol.profile/self',
  shared || '/did:plc:betaownerfixture/com.opendatingprotocol.listing/2222222222224', false
from (values ('at://did:plc:betaownerfixture/space/com.opendatingprotocol.datingSpace/profile',
  'at://did:plc:d3dxmnets3bsqzyrkuja6alw/space/com.opendatingprotocol.datingSpace/main')) s(owned, shared);

insert into private.intimate_space_settings(user_id, owner_did, space_uri, record_cid, show, visibility, app_ids, has_tags)
values ('00000000-0000-4000-8000-000000005801', 'did:plc:betaownerfixture',
  'at://did:plc:betaownerfixture/space/com.opendatingprotocol.intimateSpace/intimate-' || repeat('a',32),
  'b' || repeat('a',58), false, 'nobody', '{}', false);

insert into private.intimate_space_writes(user_id, claim, expires_at, pending_space_uri, cleanup_space_uris)
values ('00000000-0000-4000-8000-000000005801', '00000000-0000-4000-8000-000000005810', now(),
  'at://did:plc:betaownerfixture/space/com.opendatingprotocol.intimateSpace/intimate-' || repeat('b',32),
  ('[0:1][4:7]={{at://did:plc:fixture/space/com.example.space/main,NULL,at:space/did:plc:fixture/com.example.space/main,""},'
    || '{at://did:plc:fixture/space/com.example.space/main,at://did:plc:fixture/space/com.example.space/..,https://example.test/space/demo,'
    || 'at://did:plc:fixture/space/com.example.space/main/did:plc:betaownerfixture/com.example.record/self}}')::text[]),
  ('00000000-0000-4000-8000-000000005802', '00000000-0000-4000-8000-000000005811', now(),
  'at:space/did:plc:fixture/com.example.space/main', '{}');

create view t.beta_fixture_rows as
  select household_id as id, ctid as row_tid, to_jsonb(l) as row
  from public.odp_profile_links l where household_id in ('hh_beta_shared_fixture', 'hh_beta_owner_fixture')
  union all
  select 'settings', ctid, to_jsonb(s) from private.intimate_space_settings s
  where user_id = '00000000-0000-4000-8000-000000005801'
  union all
  select user_id::text, ctid, to_jsonb(w) from private.intimate_space_writes w
  where user_id in ('00000000-0000-4000-8000-000000005801', '00000000-0000-4000-8000-000000005802');

create temporary table beta_before as table t.beta_fixture_rows;
-- Keep the constraint swap and URI rewrite in the migration runner's transaction.
-- Match the component rules in @atproto/syntax 0.8.0. Space keys use record-key syntax.
create or replace function private.valid_space_uri(uri text, record_address boolean) returns boolean
language sql immutable strict set search_path = '' as $$
  select cardinality(parts) = case when record_address then 7 else 4 end
    and parts[1] = 'at:space'
    and not exists (
      select from unnest(case when record_address then array[parts[2], parts[5]] else array[parts[2]] end) as d(value)
      where length(value) > 2048 or value collate "C" !~ '\Adid:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]\Z'
    )
    and not exists (
      select from unnest(case when record_address then array[parts[3], parts[6]] else array[parts[3]] end) as n(value)
      where length(value) > 317 or value collate "C" !~
        '\A[a-zA-Z](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+\.[a-zA-Z][a-zA-Z0-9]{0,62}\Z'
    )
    and not exists (
      select from unnest(case when record_address then array[parts[4], parts[7]] else array[parts[4]] end) as k(value)
      where length(value) > 512 or value in ('.', '..') or value collate "C" !~ '\A[a-zA-Z0-9_~.:-]+\Z'
    )
  from (select string_to_array(uri, '/') as parts) as address
$$;

create function pg_temp.beta_space_uri(uri text) returns text
language sql immutable strict as $$
  select case when private.valid_space_uri(beta, false) or private.valid_space_uri(beta, true)
    then beta else uri end
  from (select regexp_replace(uri, '\Aat://([^/]*)/space/', 'at:space/\1/') as beta) as address
$$;

-- array_replace retains the original bounds, dimensions and null entries.
create function pg_temp.beta_space_uris(uris text[]) returns text[]
language plpgsql immutable strict as $$
declare
  rewritten text[] := uris;
  uri text;
  beta text;
begin
  foreach uri in array uris loop
    beta := pg_temp.beta_space_uri(uri);
    if beta is distinct from uri then
      rewritten := array_replace(rewritten, uri, beta);
    end if;
  end loop;
  return rewritten;
end
$$;

alter table public.odp_profile_links
  drop constraint odp_profile_links_check,
  drop constraint odp_profile_links_check1,
  drop constraint odp_owner_space_addresses,
  drop constraint odp_owner_legacy_addresses;
alter table private.intimate_space_settings drop constraint intimate_space_settings_check;

-- Report invalid historical references in constrained columns before rewriting anything.
-- Journal values may be arbitrary and are only rewritten when they match the grammar.
do $$
declare
  invalid record;
begin
  select * into invalid from (
    select 'public.odp_profile_links' as table_name, l.household_id as row_key, field.column_name
    from public.odp_profile_links l
    cross join lateral (values ('space_uri', l.space_uri, false), ('profile_uri', l.profile_uri, true),
      ('listing_uri', l.listing_uri, true), ('legacy_profile_uri', l.legacy_profile_uri, true),
      ('legacy_listing_uri', l.legacy_listing_uri, true)) as field(column_name, uri, record_address)
    where ("left"(uri, 9) = 'at:space/' or uri ~ '\Aat://[^/]*/space(?:/|\Z)')
      and not private.valid_space_uri(pg_temp.beta_space_uri(uri), field.record_address)
    union all
    select 'private.intimate_space_settings', user_id::text, 'space_uri'
    from private.intimate_space_settings
    where ("left"(space_uri, 9) = 'at:space/' or space_uri ~ '\Aat://[^/]*/space(?:/|\Z)')
      and not private.valid_space_uri(pg_temp.beta_space_uri(space_uri), false)
  ) as invalid_addresses
  order by table_name, row_key, column_name limit 1;
  if found then
    raise exception 'Invalid Space address in %, row %, column %',
      invalid.table_name, invalid.row_key, invalid.column_name;
  end if;
end
$$;

update public.odp_profile_links set
  profile_uri = pg_temp.beta_space_uri(profile_uri),
  listing_uri = pg_temp.beta_space_uri(listing_uri),
  space_uri = pg_temp.beta_space_uri(space_uri),
  legacy_profile_uri = pg_temp.beta_space_uri(legacy_profile_uri),
  legacy_listing_uri = pg_temp.beta_space_uri(legacy_listing_uri)
where (profile_uri, listing_uri, space_uri, legacy_profile_uri, legacy_listing_uri)
  is distinct from (pg_temp.beta_space_uri(profile_uri), pg_temp.beta_space_uri(listing_uri),
    pg_temp.beta_space_uri(space_uri), pg_temp.beta_space_uri(legacy_profile_uri),
    pg_temp.beta_space_uri(legacy_listing_uri));

update private.intimate_space_settings set space_uri = pg_temp.beta_space_uri(space_uri)
where space_uri is distinct from pg_temp.beta_space_uri(space_uri);

update private.intimate_space_writes set
  pending_space_uri = pg_temp.beta_space_uri(pending_space_uri),
  cleanup_space_uris = pg_temp.beta_space_uris(cleanup_space_uris)
where (pending_space_uri, cleanup_space_uris)
  is distinct from (pg_temp.beta_space_uri(pending_space_uri), pg_temp.beta_space_uris(cleanup_space_uris));

drop function pg_temp.beta_space_uris(text[]);
drop function pg_temp.beta_space_uri(text);

alter table public.odp_profile_links
  add constraint odp_profile_links_check check (profile_uri like 'at:space/%/com.opendatingprotocol.datingSpace/%/' || did || '/com.opendatingprotocol.profile/self'),
  add constraint odp_profile_links_check1 check (listing_uri like 'at:space/%/com.opendatingprotocol.datingSpace/%/' || did || '/com.opendatingprotocol.listing/%'),
  add constraint odp_owner_space_addresses check (
    space_uri is null or (
      space_uri = 'at:space/' || did || '/com.opendatingprotocol.datingSpace/profile'
      and profile_uri = space_uri || '/' || did || '/com.opendatingprotocol.profile/self'
      and listing_uri like space_uri || '/' || did || '/com.opendatingprotocol.listing/%'
    )
  ),
  add constraint odp_owner_legacy_addresses check (
    (legacy_profile_uri is null and legacy_listing_uri is null) or (
      space_uri is not null and legacy_profile_uri is not null and legacy_listing_uri is not null
      and legacy_profile_uri = 'at:space/did:plc:d3dxmnets3bsqzyrkuja6alw/com.opendatingprotocol.datingSpace/main/'
          || did || '/com.opendatingprotocol.profile/self'
      and legacy_listing_uri like 'at:space/did:plc:d3dxmnets3bsqzyrkuja6alw/com.opendatingprotocol.datingSpace/main/'
          || did || '/com.opendatingprotocol.listing/%'
    )
  );

create or replace function private.intimate_space_uri_for(p_did text, p_uri text) returns boolean
language sql immutable set search_path = '' as $$
  select starts_with(p_uri, prefix) and substring(p_uri from length(prefix) + 1) ~ '^[0-9a-f]{32}$'
  from (select 'at:space/' || p_did || '/com.opendatingprotocol.intimateSpace/intimate-' as prefix) expected
$$;
alter table private.intimate_space_settings add constraint intimate_space_settings_check
  check (private.intimate_space_uri_for(owner_did, space_uri));

create or replace function public.project_odp_home_profile(p_origin text, p_run uuid, p_profile_id uuid, p_did text, p_result text, p_projection jsonb DEFAULT NULL::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  previous public.odp_profile_links;
  household public.households;
  listing public.listings;
  person public.people;
  member jsonb;
  position integer := 0;
  owner_space text := 'at:space/' || p_did || '/com.opendatingprotocol.datingSpace/profile';
  listing_uri text := owner_space || '/' || p_did || '/com.opendatingprotocol.listing/' ||
    (p_projection->>'listingKey');
begin
  perform 1 from private.odp_home_sync
    where origin = p_origin and run_id = p_run and lease_until > now() for update;
  if not found then raise exception 'Open Dating home lease changed'; end if;
  update private.odp_home_profiles set checked_at = now(), checked_run = p_run
    where origin = p_origin and profile_id = p_profile_id and did = p_did;
  if not found then return; end if;
  if p_result = 'retry' then return; end if;

  perform pg_advisory_xact_lock(hashtext('odp-import:' || p_did));
  select * into previous from public.odp_profile_links where did = p_did for update;
  if p_result = 'unavailable' then
    if previous.source_home = p_origin and previous.source_profile_id = p_profile_id then
      perform public.inactivate_odp_profile(previous.household_id);
      update public.odp_profile_links set cover_revision = null, cover_kind = null where household_id = previous.household_id;
    end if;
    return;
  end if;
  if p_result <> 'read' or p_projection is null or listing_uri is null or
      (p_projection->>'listingKey') !~ '^[a-z2-7]{13}$' then
    raise exception 'Invalid Open Dating profile projection';
  end if;
  if previous.household_id is not null and (previous.source_home is null or
      (previous.active and previous.last_seen_at > now() - interval '30 minutes' and
        (previous.source_home, previous.source_profile_id) is distinct from (p_origin, p_profile_id))) then
    return;
  end if;

  household := jsonb_populate_record(null::public.households, p_projection->'household');
  household.id := coalesce(previous.household_id, 'hh_odp_' || gen_random_uuid());
  listing := jsonb_populate_record(null::public.listings, p_projection->'listing');
  insert into public.households(id, kind, display_name, about, home_base, example)
    values (household.id, household.kind, household.display_name, household.about, household.home_base, household.example)
    on conflict (id) do update set kind = excluded.kind, display_name = excluded.display_name,
      about = excluded.about, home_base = excluded.home_base, example = excluded.example;

  -- Imported roster members have no Cherishly contacts, accounts or prior likes. Stable member
  -- keys retain IDs when a new version changes the order or any visible field.
  for member in select value from jsonb_array_elements(p_projection->'people') loop
    person := jsonb_populate_record(null::public.people, member);
    select person_id into person.id from public.odp_member_links
      where household_id = household.id and member_key = member->>'memberKey';
    person.id := coalesce(person.id, 'p_odp_' || gen_random_uuid());
    insert into public.people(id, household_id, position, name, age, genders, pronouns, orientation, boundaries, interests)
      values(person.id, household.id, position, person.name, person.age, person.genders, person.pronouns,
        person.orientation, person.boundaries, person.interests)
      on conflict (id) do update set position = excluded.position, name = excluded.name,
        age = excluded.age, genders = excluded.genders, pronouns = excluded.pronouns,
        orientation = excluded.orientation, boundaries = excluded.boundaries, interests = excluded.interests;
    insert into public.odp_member_links(person_id, household_id, member_key)
      values (person.id, household.id, member->>'memberKey') on conflict do nothing;
    position := position + 1;
  end loop;
  delete from public.people p where p.household_id = household.id and not p.joined
    and not exists (select 1 from public.odp_member_links m, jsonb_array_elements(p_projection->'people') item
      where m.person_id = p.id and m.member_key = item->>'memberKey');

  insert into public.listings as l(id, household_id, meet, couple_mix, open_to, places, city, radius_km,
      other_vr, game, headline, note, boundaries, timing, status, posted_via)
    values ('li_odp_' || gen_random_uuid(), household.id, listing.meet, listing.couple_mix, listing.open_to,
      listing.places, listing.city, listing.radius_km, listing.other_vr, listing.game, listing.headline,
      listing.note, listing.boundaries, listing.timing, 'on', 'person')
    on conflict (household_id) where retired_at is null do update set meet = excluded.meet,
      couple_mix = excluded.couple_mix, open_to = excluded.open_to, places = excluded.places,
      city = excluded.city, radius_km = excluded.radius_km, other_vr = excluded.other_vr, game = excluded.game,
      headline = excluded.headline, note = excluded.note, boundaries = excluded.boundaries,
      timing = excluded.timing, status = 'on';

  insert into public.odp_profile_links(household_id, did, profile_uri, listing_uri, space_uri,
      source_home, source_profile_id, cover_revision, cover_kind, active)
    values (household.id, p_did, owner_space || '/' || p_did || '/com.opendatingprotocol.profile/self',
      listing_uri, owner_space, p_origin, p_profile_id, p_projection->>'coverRevision', p_projection->>'coverKind', true)
    on conflict (household_id) do update set listing_uri = excluded.listing_uri, source_home = excluded.source_home,
      source_profile_id = excluded.source_profile_id, cover_revision = excluded.cover_revision,
      cover_kind = excluded.cover_kind, active = true, last_seen_at = now();
end
$function$;

-- public.register_odp_sample
create or replace function public.register_odp_sample(p_ordinal integer, p_listing_rkey text, p_space_uri text DEFAULT 'at:space/did:plc:d3dxmnets3bsqzyrkuja6alw/com.opendatingprotocol.datingSpace/main'::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  suffix text;
  hh text;
  listing text;
  source_did text;
begin
  if p_ordinal is null or p_ordinal not between 1 and 10 then
    raise exception 'A fictional sample has an ordinal from 1 to 10';
  end if;
  if p_listing_rkey is null or p_listing_rkey !~ '^[a-z2-7]{13}$' then
    raise exception 'A fictional sample needs the record key of its Space listing';
  end if;
  if p_space_uri is null or not private.valid_space_uri(p_space_uri, false)
      or split_part(p_space_uri, '/', 3) <> 'com.opendatingprotocol.datingSpace' then
    raise exception 'A fictional sample needs the canonical dating Space URI';
  end if;
  suffix := lpad(p_ordinal::text, 2, '0');
  hh := 'hh_odp_sample_' || suffix;
  listing := 'li_odp_sample_' || suffix;
  source_did := 'did:web:demo-' || suffix || '.pds.opendatingprotocol.com';

  insert into public.households(id, kind, display_name, about, picture, picture_kind,
                                verified, example, example_reply)
    values (hh, 'single', 'Fictional sample ' || suffix, '', '', 'none', false, true, null)
    on conflict (id) do nothing;
  if not exists (select 1 from public.households h
                 where h.id = hh and h.example and not h.verified and h.example_reply is null) then
    raise exception 'Fictional sample profile conflicts with an existing account';
  end if;

  -- One placeholder person so the profile is a complete row before the projector reads the Space
  -- roster. It is unjoined, so reconcileMembers replaces it with the owner-held members.
  insert into public.people(id, household_id, position, name, age, genders, joined, verified)
    values ('p_odp_sample_' || suffix, hh, 0, 'Member', 0, array['Another word']::text[], false, false)
    on conflict (id) do nothing;

  insert into public.listings(id, household_id, meet, open_to, places, headline, timing, status, posted_via)
    values (listing, hh, array['Another word']::text[], array['social']::text[], array['vrchat']::text[],
      'Fictional sample', '{"kind":"open"}'::jsonb, 'off', 'person')
    on conflict (id) do nothing;
  if not exists (select 1 from public.listings l where l.id = listing and l.household_id = hh) then
    raise exception 'Fictional sample listing conflicts with an existing listing';
  end if;

  insert into public.odp_profile_links(household_id, did, profile_uri, listing_uri, author_user_id, active)
    values (hh, source_did,
      p_space_uri || '/' || source_did || '/com.opendatingprotocol.profile/self',
      p_space_uri || '/' || source_did || '/com.opendatingprotocol.listing/' || p_listing_rkey,
      null, false)
    on conflict (household_id) do nothing;
  if not exists (select 1 from public.odp_profile_links l where l.household_id = hh
      and l.did = source_did
      and l.listing_uri = p_space_uri || '/' || source_did || '/com.opendatingprotocol.listing/' || p_listing_rkey) then
    raise exception 'Fictional sample Space link conflicts with an existing link';
  end if;

  insert into public.odp_sample_sources(ordinal, household_id, did) values (p_ordinal, hh, source_did)
    on conflict (ordinal) do nothing;
  if not exists (select 1 from public.odp_sample_sources s
      where s.ordinal = p_ordinal and s.household_id = hh and s.did = source_did) then
    raise exception 'Fictional sample identity conflicts with an existing sample';
  end if;
end
$function$;


select t.ok((select count(*) = 5 and count(*) filter (where a.row_tid is distinct from b.row_tid) = 4
  from t.beta_fixture_rows a join beta_before b using (id)), 'four fixture rows change and the beta-only row is untouched');

select t.ok(not exists (
  select 1 from t.beta_fixture_rows a join beta_before b using (id)
  where a.row - '{profile_uri,listing_uri,space_uri,legacy_profile_uri,legacy_listing_uri,pending_space_uri,cleanup_space_uris}'::text[]
    is distinct from b.row - '{profile_uri,listing_uri,space_uri,legacy_profile_uri,legacy_listing_uri,pending_space_uri,cleanup_space_uris}'::text[]
), 'every unrelated column retains its value');

-- Check the exact components of each converted scalar independently of the migration's pattern.
select t.ok(not exists (
  select 1 from t.beta_fixture_rows a join beta_before b using (id)
  cross join unnest(array['profile_uri','listing_uri','space_uri','legacy_profile_uri','legacy_listing_uri','pending_space_uri']) k
  where a.row->>k is distinct from case when starts_with(b.row->>k, 'at://') then
    'at:space/' || split_part(b.row->>k, '/', 3) || '/' || substring(b.row->>k from strpos(b.row->>k, '/space/') + 7)
    else b.row->>k end
), 'every scalar address has the expected beta spelling, including owner and legacy records');

select t.ok((select cleanup_space_uris is not distinct from
  ('[0:1][4:7]={{at:space/did:plc:fixture/com.example.space/main,NULL,at:space/did:plc:fixture/com.example.space/main,""},'
    || '{at:space/did:plc:fixture/com.example.space/main,at://did:plc:fixture/space/com.example.space/..,https://example.test/space/demo,'
    || 'at:space/did:plc:fixture/com.example.space/main/did:plc:betaownerfixture/com.example.record/self}}')::text[]
  from private.intimate_space_writes where user_id = '00000000-0000-4000-8000-000000005801'),
  'cleanup keeps bounds, order, duplicates, beta values, nulls and unrelated entries');
select t.ok((select cleanup_space_uris = '{}' from private.intimate_space_writes
  where user_id = '00000000-0000-4000-8000-000000005802'), 'an empty journal remains empty');

create temporary table beta_after as table t.beta_fixture_rows;
-- Keep the constraint swap and URI rewrite in the migration runner's transaction.
-- Match the component rules in @atproto/syntax 0.8.0. Space keys use record-key syntax.
create or replace function private.valid_space_uri(uri text, record_address boolean) returns boolean
language sql immutable strict set search_path = '' as $$
  select cardinality(parts) = case when record_address then 7 else 4 end
    and parts[1] = 'at:space'
    and not exists (
      select from unnest(case when record_address then array[parts[2], parts[5]] else array[parts[2]] end) as d(value)
      where length(value) > 2048 or value collate "C" !~ '\Adid:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]\Z'
    )
    and not exists (
      select from unnest(case when record_address then array[parts[3], parts[6]] else array[parts[3]] end) as n(value)
      where length(value) > 317 or value collate "C" !~
        '\A[a-zA-Z](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+\.[a-zA-Z][a-zA-Z0-9]{0,62}\Z'
    )
    and not exists (
      select from unnest(case when record_address then array[parts[4], parts[7]] else array[parts[4]] end) as k(value)
      where length(value) > 512 or value in ('.', '..') or value collate "C" !~ '\A[a-zA-Z0-9_~.:-]+\Z'
    )
  from (select string_to_array(uri, '/') as parts) as address
$$;

create function pg_temp.beta_space_uri(uri text) returns text
language sql immutable strict as $$
  select case when private.valid_space_uri(beta, false) or private.valid_space_uri(beta, true)
    then beta else uri end
  from (select regexp_replace(uri, '\Aat://([^/]*)/space/', 'at:space/\1/') as beta) as address
$$;

-- array_replace retains the original bounds, dimensions and null entries.
create function pg_temp.beta_space_uris(uris text[]) returns text[]
language plpgsql immutable strict as $$
declare
  rewritten text[] := uris;
  uri text;
  beta text;
begin
  foreach uri in array uris loop
    beta := pg_temp.beta_space_uri(uri);
    if beta is distinct from uri then
      rewritten := array_replace(rewritten, uri, beta);
    end if;
  end loop;
  return rewritten;
end
$$;

alter table public.odp_profile_links
  drop constraint odp_profile_links_check,
  drop constraint odp_profile_links_check1,
  drop constraint odp_owner_space_addresses,
  drop constraint odp_owner_legacy_addresses;
alter table private.intimate_space_settings drop constraint intimate_space_settings_check;

-- Report invalid historical references in constrained columns before rewriting anything.
-- Journal values may be arbitrary and are only rewritten when they match the grammar.
do $$
declare
  invalid record;
begin
  select * into invalid from (
    select 'public.odp_profile_links' as table_name, l.household_id as row_key, field.column_name
    from public.odp_profile_links l
    cross join lateral (values ('space_uri', l.space_uri, false), ('profile_uri', l.profile_uri, true),
      ('listing_uri', l.listing_uri, true), ('legacy_profile_uri', l.legacy_profile_uri, true),
      ('legacy_listing_uri', l.legacy_listing_uri, true)) as field(column_name, uri, record_address)
    where ("left"(uri, 9) = 'at:space/' or uri ~ '\Aat://[^/]*/space(?:/|\Z)')
      and not private.valid_space_uri(pg_temp.beta_space_uri(uri), field.record_address)
    union all
    select 'private.intimate_space_settings', user_id::text, 'space_uri'
    from private.intimate_space_settings
    where ("left"(space_uri, 9) = 'at:space/' or space_uri ~ '\Aat://[^/]*/space(?:/|\Z)')
      and not private.valid_space_uri(pg_temp.beta_space_uri(space_uri), false)
  ) as invalid_addresses
  order by table_name, row_key, column_name limit 1;
  if found then
    raise exception 'Invalid Space address in %, row %, column %',
      invalid.table_name, invalid.row_key, invalid.column_name;
  end if;
end
$$;

update public.odp_profile_links set
  profile_uri = pg_temp.beta_space_uri(profile_uri),
  listing_uri = pg_temp.beta_space_uri(listing_uri),
  space_uri = pg_temp.beta_space_uri(space_uri),
  legacy_profile_uri = pg_temp.beta_space_uri(legacy_profile_uri),
  legacy_listing_uri = pg_temp.beta_space_uri(legacy_listing_uri)
where (profile_uri, listing_uri, space_uri, legacy_profile_uri, legacy_listing_uri)
  is distinct from (pg_temp.beta_space_uri(profile_uri), pg_temp.beta_space_uri(listing_uri),
    pg_temp.beta_space_uri(space_uri), pg_temp.beta_space_uri(legacy_profile_uri),
    pg_temp.beta_space_uri(legacy_listing_uri));

update private.intimate_space_settings set space_uri = pg_temp.beta_space_uri(space_uri)
where space_uri is distinct from pg_temp.beta_space_uri(space_uri);

update private.intimate_space_writes set
  pending_space_uri = pg_temp.beta_space_uri(pending_space_uri),
  cleanup_space_uris = pg_temp.beta_space_uris(cleanup_space_uris)
where (pending_space_uri, cleanup_space_uris)
  is distinct from (pg_temp.beta_space_uri(pending_space_uri), pg_temp.beta_space_uris(cleanup_space_uris));

drop function pg_temp.beta_space_uris(text[]);
drop function pg_temp.beta_space_uri(text);

alter table public.odp_profile_links
  add constraint odp_profile_links_check check (profile_uri like 'at:space/%/com.opendatingprotocol.datingSpace/%/' || did || '/com.opendatingprotocol.profile/self'),
  add constraint odp_profile_links_check1 check (listing_uri like 'at:space/%/com.opendatingprotocol.datingSpace/%/' || did || '/com.opendatingprotocol.listing/%'),
  add constraint odp_owner_space_addresses check (
    space_uri is null or (
      space_uri = 'at:space/' || did || '/com.opendatingprotocol.datingSpace/profile'
      and profile_uri = space_uri || '/' || did || '/com.opendatingprotocol.profile/self'
      and listing_uri like space_uri || '/' || did || '/com.opendatingprotocol.listing/%'
    )
  ),
  add constraint odp_owner_legacy_addresses check (
    (legacy_profile_uri is null and legacy_listing_uri is null) or (
      space_uri is not null and legacy_profile_uri is not null and legacy_listing_uri is not null
      and legacy_profile_uri = 'at:space/did:plc:d3dxmnets3bsqzyrkuja6alw/com.opendatingprotocol.datingSpace/main/'
          || did || '/com.opendatingprotocol.profile/self'
      and legacy_listing_uri like 'at:space/did:plc:d3dxmnets3bsqzyrkuja6alw/com.opendatingprotocol.datingSpace/main/'
          || did || '/com.opendatingprotocol.listing/%'
    )
  );

create or replace function private.intimate_space_uri_for(p_did text, p_uri text) returns boolean
language sql immutable set search_path = '' as $$
  select starts_with(p_uri, prefix) and substring(p_uri from length(prefix) + 1) ~ '^[0-9a-f]{32}$'
  from (select 'at:space/' || p_did || '/com.opendatingprotocol.intimateSpace/intimate-' as prefix) expected
$$;
alter table private.intimate_space_settings add constraint intimate_space_settings_check
  check (private.intimate_space_uri_for(owner_did, space_uri));

create or replace function public.project_odp_home_profile(p_origin text, p_run uuid, p_profile_id uuid, p_did text, p_result text, p_projection jsonb DEFAULT NULL::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  previous public.odp_profile_links;
  household public.households;
  listing public.listings;
  person public.people;
  member jsonb;
  position integer := 0;
  owner_space text := 'at:space/' || p_did || '/com.opendatingprotocol.datingSpace/profile';
  listing_uri text := owner_space || '/' || p_did || '/com.opendatingprotocol.listing/' ||
    (p_projection->>'listingKey');
begin
  perform 1 from private.odp_home_sync
    where origin = p_origin and run_id = p_run and lease_until > now() for update;
  if not found then raise exception 'Open Dating home lease changed'; end if;
  update private.odp_home_profiles set checked_at = now(), checked_run = p_run
    where origin = p_origin and profile_id = p_profile_id and did = p_did;
  if not found then return; end if;
  if p_result = 'retry' then return; end if;

  perform pg_advisory_xact_lock(hashtext('odp-import:' || p_did));
  select * into previous from public.odp_profile_links where did = p_did for update;
  if p_result = 'unavailable' then
    if previous.source_home = p_origin and previous.source_profile_id = p_profile_id then
      perform public.inactivate_odp_profile(previous.household_id);
      update public.odp_profile_links set cover_revision = null, cover_kind = null where household_id = previous.household_id;
    end if;
    return;
  end if;
  if p_result <> 'read' or p_projection is null or listing_uri is null or
      (p_projection->>'listingKey') !~ '^[a-z2-7]{13}$' then
    raise exception 'Invalid Open Dating profile projection';
  end if;
  if previous.household_id is not null and (previous.source_home is null or
      (previous.active and previous.last_seen_at > now() - interval '30 minutes' and
        (previous.source_home, previous.source_profile_id) is distinct from (p_origin, p_profile_id))) then
    return;
  end if;

  household := jsonb_populate_record(null::public.households, p_projection->'household');
  household.id := coalesce(previous.household_id, 'hh_odp_' || gen_random_uuid());
  listing := jsonb_populate_record(null::public.listings, p_projection->'listing');
  insert into public.households(id, kind, display_name, about, home_base, example)
    values (household.id, household.kind, household.display_name, household.about, household.home_base, household.example)
    on conflict (id) do update set kind = excluded.kind, display_name = excluded.display_name,
      about = excluded.about, home_base = excluded.home_base, example = excluded.example;

  -- Imported roster members have no Cherishly contacts, accounts or prior likes. Stable member
  -- keys retain IDs when a new version changes the order or any visible field.
  for member in select value from jsonb_array_elements(p_projection->'people') loop
    person := jsonb_populate_record(null::public.people, member);
    select person_id into person.id from public.odp_member_links
      where household_id = household.id and member_key = member->>'memberKey';
    person.id := coalesce(person.id, 'p_odp_' || gen_random_uuid());
    insert into public.people(id, household_id, position, name, age, genders, pronouns, orientation, boundaries, interests)
      values(person.id, household.id, position, person.name, person.age, person.genders, person.pronouns,
        person.orientation, person.boundaries, person.interests)
      on conflict (id) do update set position = excluded.position, name = excluded.name,
        age = excluded.age, genders = excluded.genders, pronouns = excluded.pronouns,
        orientation = excluded.orientation, boundaries = excluded.boundaries, interests = excluded.interests;
    insert into public.odp_member_links(person_id, household_id, member_key)
      values (person.id, household.id, member->>'memberKey') on conflict do nothing;
    position := position + 1;
  end loop;
  delete from public.people p where p.household_id = household.id and not p.joined
    and not exists (select 1 from public.odp_member_links m, jsonb_array_elements(p_projection->'people') item
      where m.person_id = p.id and m.member_key = item->>'memberKey');

  insert into public.listings as l(id, household_id, meet, couple_mix, open_to, places, city, radius_km,
      other_vr, game, headline, note, boundaries, timing, status, posted_via)
    values ('li_odp_' || gen_random_uuid(), household.id, listing.meet, listing.couple_mix, listing.open_to,
      listing.places, listing.city, listing.radius_km, listing.other_vr, listing.game, listing.headline,
      listing.note, listing.boundaries, listing.timing, 'on', 'person')
    on conflict (household_id) where retired_at is null do update set meet = excluded.meet,
      couple_mix = excluded.couple_mix, open_to = excluded.open_to, places = excluded.places,
      city = excluded.city, radius_km = excluded.radius_km, other_vr = excluded.other_vr, game = excluded.game,
      headline = excluded.headline, note = excluded.note, boundaries = excluded.boundaries,
      timing = excluded.timing, status = 'on';

  insert into public.odp_profile_links(household_id, did, profile_uri, listing_uri, space_uri,
      source_home, source_profile_id, cover_revision, cover_kind, active)
    values (household.id, p_did, owner_space || '/' || p_did || '/com.opendatingprotocol.profile/self',
      listing_uri, owner_space, p_origin, p_profile_id, p_projection->>'coverRevision', p_projection->>'coverKind', true)
    on conflict (household_id) do update set listing_uri = excluded.listing_uri, source_home = excluded.source_home,
      source_profile_id = excluded.source_profile_id, cover_revision = excluded.cover_revision,
      cover_kind = excluded.cover_kind, active = true, last_seen_at = now();
end
$function$;

-- public.register_odp_sample
create or replace function public.register_odp_sample(p_ordinal integer, p_listing_rkey text, p_space_uri text DEFAULT 'at:space/did:plc:d3dxmnets3bsqzyrkuja6alw/com.opendatingprotocol.datingSpace/main'::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  suffix text;
  hh text;
  listing text;
  source_did text;
begin
  if p_ordinal is null or p_ordinal not between 1 and 10 then
    raise exception 'A fictional sample has an ordinal from 1 to 10';
  end if;
  if p_listing_rkey is null or p_listing_rkey !~ '^[a-z2-7]{13}$' then
    raise exception 'A fictional sample needs the record key of its Space listing';
  end if;
  if p_space_uri is null or not private.valid_space_uri(p_space_uri, false)
      or split_part(p_space_uri, '/', 3) <> 'com.opendatingprotocol.datingSpace' then
    raise exception 'A fictional sample needs the canonical dating Space URI';
  end if;
  suffix := lpad(p_ordinal::text, 2, '0');
  hh := 'hh_odp_sample_' || suffix;
  listing := 'li_odp_sample_' || suffix;
  source_did := 'did:web:demo-' || suffix || '.pds.opendatingprotocol.com';

  insert into public.households(id, kind, display_name, about, picture, picture_kind,
                                verified, example, example_reply)
    values (hh, 'single', 'Fictional sample ' || suffix, '', '', 'none', false, true, null)
    on conflict (id) do nothing;
  if not exists (select 1 from public.households h
                 where h.id = hh and h.example and not h.verified and h.example_reply is null) then
    raise exception 'Fictional sample profile conflicts with an existing account';
  end if;

  -- One placeholder person so the profile is a complete row before the projector reads the Space
  -- roster. It is unjoined, so reconcileMembers replaces it with the owner-held members.
  insert into public.people(id, household_id, position, name, age, genders, joined, verified)
    values ('p_odp_sample_' || suffix, hh, 0, 'Member', 0, array['Another word']::text[], false, false)
    on conflict (id) do nothing;

  insert into public.listings(id, household_id, meet, open_to, places, headline, timing, status, posted_via)
    values (listing, hh, array['Another word']::text[], array['social']::text[], array['vrchat']::text[],
      'Fictional sample', '{"kind":"open"}'::jsonb, 'off', 'person')
    on conflict (id) do nothing;
  if not exists (select 1 from public.listings l where l.id = listing and l.household_id = hh) then
    raise exception 'Fictional sample listing conflicts with an existing listing';
  end if;

  insert into public.odp_profile_links(household_id, did, profile_uri, listing_uri, author_user_id, active)
    values (hh, source_did,
      p_space_uri || '/' || source_did || '/com.opendatingprotocol.profile/self',
      p_space_uri || '/' || source_did || '/com.opendatingprotocol.listing/' || p_listing_rkey,
      null, false)
    on conflict (household_id) do nothing;
  if not exists (select 1 from public.odp_profile_links l where l.household_id = hh
      and l.did = source_did
      and l.listing_uri = p_space_uri || '/' || source_did || '/com.opendatingprotocol.listing/' || p_listing_rkey) then
    raise exception 'Fictional sample Space link conflicts with an existing link';
  end if;

  insert into public.odp_sample_sources(ordinal, household_id, did) values (p_ordinal, hh, source_did)
    on conflict (ordinal) do nothing;
  if not exists (select 1 from public.odp_sample_sources s
      where s.ordinal = p_ordinal and s.household_id = hh and s.did = source_did) then
    raise exception 'Fictional sample identity conflicts with an existing sample';
  end if;
end
$function$;


select t.ok(not exists (
  select 1 from t.beta_fixture_rows a full join beta_after b using (id)
  where (a.row_tid, a.row) is distinct from (b.row_tid, b.row)
), 'a second execution preserves every fixture row without rewriting it');

select t.ok((select count(*) = 5 and bool_and(convalidated) from pg_constraint
  where (conrelid = 'public.odp_profile_links'::regclass and conname in
    ('odp_profile_links_check','odp_profile_links_check1','odp_owner_space_addresses','odp_owner_legacy_addresses'))
    or (conrelid = 'private.intimate_space_settings'::regclass and conname = 'intimate_space_settings_check')),
  'all five replacement constraints are validated');

select t.refused($q$update public.odp_profile_links
  set profile_uri = (select row->>'profile_uri' from beta_before where id = 'hh_beta_shared_fixture')
  where household_id = 'hh_beta_shared_fixture'$q$, 'odp_profile_links_check', 'shared profile rejects alpha');
select t.refused($q$update public.odp_profile_links
  set listing_uri = (select row->>'listing_uri' from beta_before where id = 'hh_beta_shared_fixture')
  where household_id = 'hh_beta_shared_fixture'$q$, 'odp_profile_links_check1', 'shared listing rejects alpha');
select t.refused($q$update public.odp_profile_links
  set space_uri = (select row->>'space_uri' from beta_before where id = 'hh_beta_owner_fixture')
  where household_id = 'hh_beta_owner_fixture'$q$, 'odp_owner_space_addresses', 'owner link rejects alpha');
select t.refused($q$update public.odp_profile_links
  set legacy_listing_uri = (select row->>'legacy_listing_uri' from beta_before where id = 'hh_beta_owner_fixture')
  where household_id = 'hh_beta_owner_fixture'$q$, 'odp_owner_legacy_addresses', 'legacy pair rejects alpha');
select t.refused($q$update private.intimate_space_settings
  set space_uri = (select row->>'space_uri' from beta_before where id = 'settings')
  where user_id = '00000000-0000-4000-8000-000000005801'$q$, 'intimate_space_settings_check', 'intimate anchor rejects alpha');
select t.refused($q$select public.register_odp_sample(10, '2222222222222',
  'at://did:plc:authorityfixture/space/com.opendatingprotocol.datingSpace/main')$q$,
  'canonical dating Space URI', 'sample registration rejects alpha');

select t.refused($q$select public.register_odp_sample(10, '2222222222222',
  'at:space/did:plc:authorityfixture/com.opendatingprotocol.datingSpace/main ')$q$,
  'canonical dating Space URI', 'sample registration rejects malformed beta');

select public.register_odp_sample(10, coalesce(
  (select regexp_replace(listing_uri, '^.*/', '') from public.odp_profile_links where household_id = 'hh_odp_sample_10'),
  '2222222222222'));
select t.ok((select profile_uri =
  'at:space/did:plc:d3dxmnets3bsqzyrkuja6alw/com.opendatingprotocol.datingSpace/main/did:web:demo-10.pds.opendatingprotocol.com/com.opendatingprotocol.profile/self'
  and listing_uri like
  'at:space/did:plc:d3dxmnets3bsqzyrkuja6alw/com.opendatingprotocol.datingSpace/main/did:web:demo-10.pds.opendatingprotocol.com/com.opendatingprotocol.listing/%'
  from public.odp_profile_links where household_id = 'hh_odp_sample_10'), 'sample registration uses the beta default');

do $$
declare
  origin text := 'https://accounts.space-beta.test.invalid';
  run uuid := (public.claim_odp_home(origin)->>'run')::uuid;
  profile uuid := '00000000-0000-4000-8000-000000005820';
  owner_did text := 'did:plc:betaprojectionfixture222';
  space text := 'at:space/did:plc:betaprojectionfixture222/com.opendatingprotocol.datingSpace/profile';
begin
  perform public.note_odp_home_event(origin, run, 1, profile, owner_did);
  perform public.project_odp_home_profile(origin, run, profile, owner_did, 'read', '{
    "listingKey":"2222222222222",
    "household":{"kind":"single","display_name":"Beta fixture","about":"","example":true},
    "people":[{"memberKey":"owner","name":"Beta fixture","age":30,"genders":["Woman"],"boundaries":[],"interests":[]}],
    "listing":{"meet":["Man"],"couple_mix":[],"open_to":["friendship"],"places":["vrchat"],"headline":"Beta fixture",
      "note":"","boundaries":[],"timing":{"kind":"open"}}
  }');
  perform t.ok((select l.space_uri = space
    and l.profile_uri = space || '/' || owner_did || '/com.opendatingprotocol.profile/self'
    and l.listing_uri = space || '/' || owner_did || '/com.opendatingprotocol.listing/2222222222222'
    from public.odp_profile_links l where l.source_home = origin and l.source_profile_id = profile),
    'home projection constructs beta Space and record URIs');
end
$$;

-- A person uses the dating account they already have (release 0.14.0, issue #331).
--
-- Until now every member got an account made and kept by Cherishly: public.odp_managed_accounts, one
-- row each, with the account's password in it, sealed. Someone who comes from another dating app has an
-- account already, and must not get a second one. And someone who chose a password of their own at the
-- home of their account made the sealed one useless.
--
-- 1. public.odp_connected_accounts is new: the account a member has connected themselves, by giving
--    their permission at its home. One account per login and one login per account. Cherishly holds no
--    password for it. A row is only ever written by public.connect_odp_account (the service role, after
--    odp-bind has checked the proof that the account itself signed).
-- 2. odp_managed_accounts.own_password_at is new: since when the sealed password no longer opens the
--    account, because its owner chose one. The row stays (it also holds the recovery key and the backup
--    choice), and no server job tries the password again. To let the server try again after a mistake,
--    an operator sets it to null.
-- 3. No second account: a login with a connected account cannot get a managed one, checked here by a
--    trigger so that two requests at the same moment cannot get past it.
-- 4. public.link_odp_connected_profile links the account's profile to the member's profile here. If the
--    same account's profile was already shown here because another home listed it, that entry goes at
--    the same moment, and a block, a report or a hold on it stays with the person. It has no likes to
--    carry over: nobody can like a profile that another home lists (private.reject_odp_remote_like).
-- 5. public.project_odp_home_profile is 0058's body with one condition added (marked 0106): it does not
--    add an entry for an account whose owner has connected it.
-- 6. public.my_odp_account tells a signed-in member which of these is true for them.
-- 7. private.chat_copies_managed is 0105's body with one condition added: an account whose sealed
--    password no longer works is written by its owner's browser, not by the server. own_password_at is
--    the one sign of that.

-- ---------------------------------------------------------------------------------------------
-- 1. the account a member connected themselves

create table public.odp_connected_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  did text not null unique check (did ~ '^did:(plc|web):.+$'),
  connected_at timestamptz not null default now()
);
alter table public.odp_connected_accounts enable row level security;
revoke all on public.odp_connected_accounts from anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. the owner chose their own password

alter table public.odp_managed_accounts add column own_password_at timestamptz;

-- The answer is one word: 'connected', 'other_person' (somebody else here has this account) or
-- 'other_account' (this member already has another one). Nothing is changed unless it is 'connected'.
create function public.connect_odp_account(p_user_id uuid, p_did text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  managed public.odp_managed_accounts;
  own_link public.odp_profile_links;
begin
  if p_user_id is null or p_did is null or p_did !~ '^did:(plc|web):.+$' then
    raise exception 'A login and an account are needed';
  end if;
  perform pg_advisory_xact_lock(hashtext('odp-account:' || p_user_id::text));
  perform pg_advisory_xact_lock(hashtext('odp-import:' || p_did));

  if exists (select 1 from public.odp_managed_accounts m where m.did = p_did and m.user_id <> p_user_id)
     or exists (select 1 from public.odp_connected_accounts c where c.did = p_did and c.user_id <> p_user_id)
     or exists (select 1 from public.odp_profile_links l where l.did = p_did and l.source_home is null
                and l.author_user_id is distinct from p_user_id) then
    return 'other_person';
  end if;

  select * into managed from public.odp_managed_accounts m where m.user_id = p_user_id;
  if found and managed.did is distinct from p_did then return 'other_account'; end if;
  select l.* into own_link from public.odp_profile_links l
    where l.household_id = (select private.household_of(a.person_id) from public.accounts a where a.user_id = p_user_id);
  if found and own_link.did <> p_did then return 'other_account'; end if;

  -- allowing the same account again (another device, a new permission) is not a new connection: what was
  -- read of it (0107) still counts
  insert into public.odp_connected_accounts as c (user_id, did) values (p_user_id, p_did)
    on conflict (user_id) do update set did = excluded.did,
      connected_at = case when c.did = excluded.did then c.connected_at else now() end;
  update public.odp_managed_accounts set own_password_at = coalesce(own_password_at, now()) where user_id = p_user_id;
  return 'connected';
end
$$;
revoke all on function public.connect_odp_account(uuid, text) from public, anon, authenticated;
grant execute on function public.connect_odp_account(uuid, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. never a second account

create function private.no_second_odp_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('odp-account:' || new.user_id::text));
  if exists (select 1 from public.odp_connected_accounts c where c.user_id = new.user_id) then
    raise exception 'This member uses a dating account of their own' using hint = 'own_account';
  end if;
  return new;
end
$$;
revoke all on function private.no_second_odp_account() from public, anon, authenticated;
create trigger no_second_odp_account before insert on public.odp_managed_accounts
  for each row execute function private.no_second_odp_account();

-- ---------------------------------------------------------------------------------------------
-- 4. the profile in a connected account becomes the member's profile here

-- The answer is 'linked', or 'other_person', 'other_account' or 'not_connected' with nothing changed.
create function public.link_odp_connected_profile(
  p_user_id uuid, p_household_id text, p_did text, p_listing_uri text
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  space text := 'at:space/' || p_did || '/com.opendatingprotocol.datingSpace/profile';
  listed public.odp_profile_links;
  own_link public.odp_profile_links;
begin
  perform pg_advisory_xact_lock(hashtext('odp-import:' || p_did));
  if not exists (select 1 from public.odp_connected_accounts c where c.user_id = p_user_id and c.did = p_did)
     or p_household_id is distinct from
       (select private.household_of(a.person_id) from public.accounts a where a.user_id = p_user_id) then
    return 'not_connected';
  end if;
  select * into own_link from public.odp_profile_links l where l.household_id = p_household_id for update;
  if found and own_link.did <> p_did then return 'other_account'; end if;
  select * into listed from public.odp_profile_links l
    where l.did = p_did and l.household_id <> p_household_id for update;
  if found then
    if listed.source_home is null then return 'other_person'; end if;
    -- another home's list had brought this profile here: what people decided about it stays
    insert into public.blocks(household_id, blocked_household_id, blocked_by, created_at, via)
      select b.household_id, p_household_id, b.blocked_by, b.created_at, b.via from public.blocks b
      where b.blocked_household_id = listed.household_id and b.household_id <> p_household_id
      on conflict do nothing;
    update public.reports set reported_household_id = p_household_id
      where reported_household_id = listed.household_id;
    update public.households h set held_at = i.held_at, held_by = i.held_by, held_rule = i.held_rule,
        held_reason = i.held_reason, closed_at = coalesce(h.closed_at, i.closed_at)
      from public.households i
      where h.id = p_household_id and i.id = listed.household_id and i.held_at is not null and h.held_at is null;
    delete from public.households where id = listed.household_id;
  end if;
  insert into public.odp_profile_links as l(household_id, did, profile_uri, listing_uri, author_user_id, space_uri, active, last_seen_at)
    values (p_household_id, p_did, space || '/' || p_did || '/com.opendatingprotocol.profile/self', p_listing_uri,
      p_user_id, space, false, now())
    on conflict (household_id) do update set profile_uri = excluded.profile_uri, listing_uri = excluded.listing_uri,
      author_user_id = excluded.author_user_id, space_uri = excluded.space_uri, active = false, last_seen_at = now();
  return 'linked';
end
$$;
revoke all on function public.link_odp_connected_profile(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.link_odp_connected_profile(uuid, text, text, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 5. another home's list does not add a profile its owner has connected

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

  -- 0106: the owner of this account has connected it to their own login here, so their profile comes from
  -- them and not from another home's list
  if previous.household_id is null and exists (select 1 from public.odp_connected_accounts c where c.did = p_did) then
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

-- ---------------------------------------------------------------------------------------------
-- 6. what is true for the signed-in member

-- Null: no account yet. Otherwise {"did", "state"}: 'managed' (Cherishly keeps it), 'own' (the member
-- connected it), or 'own_password' (Cherishly kept it until its owner chose a password; it is not
-- connected again yet).
create function public.my_odp_account() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select jsonb_build_object('did', c.did, 'state', 'own')
       from public.odp_connected_accounts c where c.user_id = auth.uid()),
    (select jsonb_build_object('did', m.did, 'state', case when m.own_password_at is null then 'managed' else 'own_password' end)
       from public.odp_managed_accounts m where m.user_id = auth.uid() and m.did is not null))
$$;
revoke all on function public.my_odp_account() from public, anon;
grant execute on function public.my_odp_account() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. the copies of a chat (0105) go to whoever can still write

create or replace function private.chat_copies_managed(hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.odp_profile_links l
                 join public.odp_managed_accounts m on m.user_id = l.author_user_id and m.did = l.did
                 where l.household_id = hh and m.own_password_at is null)
$$;

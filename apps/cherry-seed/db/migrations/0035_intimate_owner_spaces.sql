create function private.intimate_space_uri_for(p_did text, p_uri text) returns boolean
language sql immutable set search_path = '' as $$
  select starts_with(p_uri, prefix) and substring(p_uri from length(prefix) + 1) ~ '^[0-9a-f]{32}$'
  from (select 'at://' || p_did || '/space/com.opendatingprotocol.intimateSpace/intimate-' as prefix) expected
$$;
revoke all on function private.intimate_space_uri_for(text, text) from public, anon, authenticated;

-- Native intimate records are owned by individual managed DIDs. Cherishly keeps only the
-- reviewed sharing decision and source anchor. The former tag copies are discarded on cutover.
create table private.intimate_space_settings (
  user_id uuid primary key references public.accounts(user_id) on delete cascade,
  owner_did text not null unique,
  space_uri text not null check (private.intimate_space_uri_for(owner_did, space_uri)),
  record_cid text not null check (record_cid ~ '^b[a-z2-7]{20,127}$'),
  show boolean not null,
  visibility text not null check (visibility in ('nobody', 'matches', 'reciprocal')),
  app_ids text[] not null,
  has_tags boolean not null,
  suspended boolean not null default false
);
alter table private.intimate_space_settings enable row level security;
revoke all on private.intimate_space_settings from public, anon, authenticated;

create table private.intimate_space_writes (
  user_id uuid primary key references public.accounts(user_id) on delete cascade,
  claim uuid not null,
  expires_at timestamptz not null,
  pending_space_uri text,
  cleanup_space_uris text[] not null default '{}'
);
alter table private.intimate_space_writes enable row level security;
revoke all on private.intimate_space_writes from public, anon, authenticated;

create function private.intimate_space_adult(p_user_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.accounts a join auth.users u on u.id = a.user_id
    where a.user_id = p_user_id and a.age between 18 and 120
      and u.email_confirmed_at is not null and a.adult_confirmed_at is not null and a.consent_at is not null
  )
$$;
revoke all on function private.intimate_space_adult(uuid) from public, anon, authenticated;

-- A joined partner independently chooses what their DID shares, within the applications that
-- the household ordinary profile actually allows. The eligibility is read again on every grant.
create function private.intimate_space_profile_apps(p_user_id uuid)
returns table(sharing_mode text, app_ids text[])
language sql stable security definer set search_path = '' as $$
  select m.sharing_mode, m.sharing_app_ids
  from public.accounts a
  join public.people p on p.id = a.person_id and p.joined
  join public.odp_profile_links l on l.household_id = p.household_id and l.active
  join public.odp_managed_accounts m on m.user_id = l.author_user_id and m.did = l.did
    and not m.directory_pending
  where a.user_id = p_user_id
$$;
revoke all on function private.intimate_space_profile_apps(uuid) from public, anon, authenticated;

create function private.intimate_space_validation(p_user_id uuid, p_settings jsonb) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare
  choices text[];
  ordinary record;
begin
  perform private.validate_intimate_tags(p_settings);
  if jsonb_typeof(p_settings -> 'appIds') is distinct from 'array' then
    perform private.fail('bad_tags', 'Choose which apps can use these tags.');
  end if;
  if jsonb_array_length(p_settings -> 'appIds') > 32
     or exists (select 1 from jsonb_array_elements(p_settings -> 'appIds') v(value)
                where jsonb_typeof(v.value) <> 'string') then
    perform private.fail('bad_tags', 'Choose approved apps from the list.');
  end if;
  choices := array(select jsonb_array_elements_text(p_settings -> 'appIds') order by 1);
  if cardinality(choices) <> (select count(distinct v.id) from unnest(choices) v(id))
     or exists (select 1 from unnest(choices) v(id) where v.id !~ '^[a-z][a-z0-9-]{0,63}$') then
    perform private.fail('bad_tags', 'Choose each approved app only once.');
  end if;
  if p_settings ->> 'visibility' = 'reciprocal' and exists (
    select 1 from unnest(choices) v(id) where v.id <> 'cherishly'
  ) then
    perform private.fail('bad_tags', 'Sharing before a match is available only on Cherishly.');
  end if;
  select * into ordinary from private.intimate_space_profile_apps(p_user_id);
  if exists (select 1 from unnest(choices) v(id) where v.id <> 'cherishly'
             and coalesce(ordinary.sharing_mode, 'cherishly-only') <> 'all'
             and (coalesce(ordinary.sharing_mode, 'cherishly-only') <> 'selected'
                  or not v.id = any(coalesce(ordinary.app_ids, '{}')))) then
    perform private.fail('bad_tags', 'Choose from the apps allowed to read your profile.');
  end if;
  return choices;
end
$$;
revoke all on function private.intimate_space_validation(uuid, jsonb) from public, anon, authenticated;

create function public.intimate_space_assistant_user(p_key text, p_needs_browse boolean default false) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare a private.actor;
begin
  if p_key is null or p_key = '' or length(p_key) > 200 then
    perform private.fail('bad_key', 'An assistant key is required.');
  end if;
  a := private.actor(p_key);
  perform private.require_may(a, 'post_lights', 'manage intimate tag settings');
  if p_needs_browse then
    perform private.require_may(a, 'browse', 'read matching profiles');
  end if;
  if not private.intimate_space_adult(a.user_id) then
    perform private.fail('not_permitted', 'A confirmed adult account is required.');
  end if;
  return a.user_id;
end
$$;
revoke all on function public.intimate_space_assistant_user(text, boolean) from public, anon, authenticated;
grant execute on function public.intimate_space_assistant_user(text, boolean) to service_role;

create function public.prepare_intimate_space_settings(p_user_id uuid, p_settings jsonb default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  did text;
  source private.intimate_space_settings;
  legacy jsonb;
  tag_labels jsonb;
  pending text;
  cleanup text[];
  profile_apps jsonb;
begin
  if not private.intimate_space_adult(p_user_id) then
    perform private.fail('not_permitted', 'A confirmed adult account is required.');
  end if;
  if p_settings is not null then
    perform private.intimate_space_validation(p_user_id, p_settings);
    select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'label', c.label) order by v.position), '[]')
    into tag_labels
    from jsonb_array_elements_text(p_settings -> 'tags') with ordinality v(id, position)
    join private.profile_tag_catalogue c on c.id = v.id;
  end if;
  select m.did into did from public.odp_managed_accounts m where m.user_id = p_user_id;
  select * into source from private.intimate_space_settings i where i.user_id = p_user_id;
  if source.user_id is not null and source.owner_did is distinct from did then
    perform private.fail('source_changed', 'The saved intimate Space belongs to a different identity.');
  end if;
  if source.user_id is null then
    select jsonb_build_object('tags', i.tags, 'show', i.show, 'visibility', i.visibility,
      'appIds', array['cherishly'])
    into legacy from private.person_intimate_tags i where i.user_id = p_user_id;
  end if;
  select w.pending_space_uri, w.cleanup_space_uris into pending, cleanup
  from private.intimate_space_writes w where w.user_id = p_user_id;
  select jsonb_build_object('sharing_mode', a.sharing_mode, 'app_ids', a.app_ids) into profile_apps
  from private.intimate_space_profile_apps(p_user_id) a;
  return jsonb_build_object('owner_did', did,
    'source', case when source.user_id is not null then jsonb_build_object(
      'space_uri', source.space_uri, 'record_cid', source.record_cid, 'suspended', source.suspended) end,
    'legacy', legacy, 'pending_space_uri', pending, 'cleanup_space_uris', coalesce(cleanup, '{}'),
    'tag_labels', tag_labels, 'profile_apps', coalesce(profile_apps,
      '{"sharing_mode":"cherishly-only","app_ids":["cherishly"]}'));
end
$$;
revoke all on function public.prepare_intimate_space_settings(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.prepare_intimate_space_settings(uuid, jsonb) to service_role;

-- Suspension precedes every native mutation. An interrupted operation never reopens access
-- automatically; its owner may retry or retire after the expired write claim.
create function public.suspend_intimate_space_settings(
  p_user_id uuid, p_legacy_only boolean default false,
  p_expected_source_space text default null, p_check_source boolean default false
)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  minted uuid := gen_random_uuid();
  current_space text;
begin
  if not private.intimate_space_adult(p_user_id) then
    perform private.fail('not_permitted', 'A confirmed adult account is required.');
  end if;
  perform 1 from public.accounts where user_id = p_user_id for update;
  if p_check_source then
    select coalesce(
      (select w.pending_space_uri from private.intimate_space_writes w where w.user_id = p_user_id),
      (select i.space_uri from private.intimate_space_settings i where i.user_id = p_user_id))
    into current_space;
    if current_space is distinct from p_expected_source_space then return null; end if;
  end if;
  if p_legacy_only and (
    not exists (select 1 from private.person_intimate_tags where user_id = p_user_id)
    or exists (select 1 from private.intimate_space_settings where user_id = p_user_id)
    or exists (select 1 from private.intimate_space_writes where user_id = p_user_id and pending_space_uri is not null)
  ) then
    return null;
  end if;
  insert into private.intimate_space_writes(user_id, claim, expires_at)
  values (p_user_id, minted, now() + interval '3 minutes')
  on conflict (user_id) do update set claim = excluded.claim, expires_at = excluded.expires_at
    where private.intimate_space_writes.expires_at <= now();
  if not found then return null; end if;
  update private.intimate_space_settings set suspended = true where user_id = p_user_id;
  return minted;
end
$$;
revoke all on function public.suspend_intimate_space_settings(uuid, boolean, text, boolean) from public, anon, authenticated;
grant execute on function public.suspend_intimate_space_settings(uuid, boolean, text, boolean) to service_role;

create function private.require_intimate_space_write(p_user_id uuid, p_claim uuid, p_owner_did text, p_require_did boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare bound_did text;
begin
  perform 1 from public.accounts where user_id = p_user_id for update;
  perform 1 from private.intimate_space_writes where user_id = p_user_id
    and claim = p_claim and expires_at > now() for update;
  if not found then perform private.fail('write_expired', 'Start the intimate tags save again.'); end if;
  select m.did into bound_did from public.odp_managed_accounts m where m.user_id = p_user_id;
  if bound_did is distinct from p_owner_did or (p_require_did and bound_did is null)
     or exists (select 1 from private.intimate_space_settings i where i.user_id = p_user_id
                 and i.owner_did is distinct from bound_did) then
    perform private.fail('source_changed', 'The saved intimate Space belongs to a different identity.');
  end if;
end
$$;
revoke all on function private.require_intimate_space_write(uuid, uuid, text, boolean) from public, anon, authenticated;

-- A fresh unpredictable Space prevents an old native credential from reading any subsequent
-- content. Keep every uncommitted candidate discoverable by its owner for retry and cleanup.
create function public.stage_intimate_space_write(
  p_user_id uuid, p_claim uuid, p_owner_did text, p_space_uri text, p_expected_pending text default null
) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_intimate_space_write(p_user_id, p_claim, p_owner_did, true);
  if private.intimate_space_uri_for(p_owner_did, p_space_uri) is not true
     or p_space_uri = p_expected_pending
     or exists (select 1 from private.intimate_space_settings i where i.user_id = p_user_id
                and i.space_uri = p_space_uri) then
    perform private.fail('source_changed', 'A new personal Space is required for these tags.');
  end if;
  update private.intimate_space_writes set pending_space_uri = p_space_uri,
    cleanup_space_uris = cleanup_space_uris || array_remove(array[pending_space_uri], null)
  where user_id = p_user_id and claim = p_claim and pending_space_uri is not distinct from p_expected_pending
    and not p_space_uri = any(cleanup_space_uris);
  if not found then perform private.fail('source_changed', 'Check the pending intimate tags save and retry.'); end if;
end
$$;
revoke all on function public.stage_intimate_space_write(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.stage_intimate_space_write(uuid, uuid, text, text, text) to service_role;

create function private.require_intimate_space_cleanup(
  p_user_id uuid, p_claim uuid, p_deleted_space_uris text[], p_deleting_pending boolean
) returns void language plpgsql security definer set search_path = '' as $$
declare known text[];
begin
  select w.cleanup_space_uris || array_remove(array[i.space_uri,
    case when p_deleting_pending then w.pending_space_uri end], null)
  into known
  from private.intimate_space_writes w
  left join private.intimate_space_settings i using (user_id)
  where w.user_id = p_user_id and w.claim = p_claim;
  if not (known <@ coalesce(p_deleted_space_uris, '{}')) then
    perform private.fail('cleanup_required', 'The earlier intimate Space still needs to be removed.');
  end if;
end
$$;
revoke all on function private.require_intimate_space_cleanup(uuid, uuid, text[], boolean) from public, anon, authenticated;

create function public.finish_intimate_space_settings(
  p_user_id uuid, p_claim uuid, p_owner_did text, p_space_uri text, p_record_cid text, p_settings jsonb,
  p_deleted_space_uris text[] default '{}'
) returns void language plpgsql security definer set search_path = '' as $$
declare app_ids text[];
begin
  perform private.require_intimate_space_write(p_user_id, p_claim, p_owner_did, true);
  if p_space_uri = any(coalesce(p_deleted_space_uris, '{}'))
     or not exists (select 1 from private.intimate_space_writes w where w.user_id = p_user_id
                 and w.claim = p_claim and w.pending_space_uri = p_space_uri) then
    perform private.fail('source_changed', 'The verified record is outside the pending personal Space.');
  end if;
  perform private.require_intimate_space_cleanup(p_user_id, p_claim, p_deleted_space_uris, false);
  if not private.intimate_space_adult(p_user_id) then
    perform private.fail('not_permitted', 'A confirmed adult account is required.');
  end if;
  app_ids := private.intimate_space_validation(p_user_id, p_settings);
  insert into private.intimate_space_settings(user_id, owner_did, space_uri, record_cid, show, visibility, app_ids, has_tags, suspended)
  values (p_user_id, p_owner_did, p_space_uri, p_record_cid, (p_settings ->> 'show')::boolean,
    p_settings ->> 'visibility', app_ids, jsonb_array_length(p_settings -> 'tags') > 0, false)
  on conflict (user_id) do update set space_uri = excluded.space_uri, record_cid = excluded.record_cid,
    show = excluded.show, visibility = excluded.visibility, app_ids = excluded.app_ids,
    has_tags = excluded.has_tags, suspended = false;
  delete from private.person_intimate_tags where user_id = p_user_id;
  delete from private.intimate_space_writes where user_id = p_user_id and claim = p_claim;
end
$$;
revoke all on function public.finish_intimate_space_settings(uuid, uuid, text, text, text, jsonb, text[]) from public, anon, authenticated;
grant execute on function public.finish_intimate_space_settings(uuid, uuid, text, text, text, jsonb, text[]) to service_role;

create function public.clear_intimate_space_settings(
  p_user_id uuid, p_claim uuid, p_owner_did text, p_deleted_space_uris text[] default '{}'
)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_intimate_space_write(p_user_id, p_claim, p_owner_did, false);
  perform private.require_intimate_space_cleanup(p_user_id, p_claim, p_deleted_space_uris, true);
  delete from private.intimate_space_settings where user_id = p_user_id;
  delete from private.person_intimate_tags where user_id = p_user_id;
  delete from private.intimate_space_writes where user_id = p_user_id and claim = p_claim;
end
$$;
revoke all on function public.clear_intimate_space_settings(uuid, uuid, text, text[]) from public, anon, authenticated;
grant execute on function public.clear_intimate_space_settings(uuid, uuid, text, text[]) to service_role;

create function public.release_intimate_space_write(p_user_id uuid, p_claim uuid)
returns void language sql security definer set search_path = '' as $$
  update private.intimate_space_writes set expires_at = '-infinity'
  where user_id = p_user_id and claim = p_claim
$$;
revoke all on function public.release_intimate_space_write(uuid, uuid) from public, anon, authenticated;
grant execute on function public.release_intimate_space_write(uuid, uuid) to service_role;

-- Existing confirmed matches name the two actual actors. A group-wide conversation alone is
-- not a decision by every individual. Other apps' events can only qualify here after verified
-- independent, bilateral owner attestations exist; no unverified app assertion is accepted.
create function private.intimate_space_matched(
  owner_person text, owner_hh text, reader_person text, reader_hh text
) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.conversations c
    join public.knocks k on k.status = 'door_open' and k.answered_at is not null and k.script is null
    where c.closed_at is null
      and (c.knock_id = k.id or exists (select 1 from public.messages m where m.conversation_id = c.id and m.knock_id = k.id))
      and ((c.household_a = owner_hh and c.household_b = reader_hh)
        or (c.household_b = owner_hh and c.household_a = reader_hh))
      and ((k.from_household_id = owner_hh and k.to_household_id = reader_hh
            and k.sent_by = owner_person and k.answered_by = reader_person)
        or (k.to_household_id = owner_hh and k.from_household_id = reader_hh
            and k.answered_by = owner_person and k.sent_by = reader_person))
  )
$$;
revoke all on function private.intimate_space_matched(text, text, text, text) from public, anon, authenticated;

create index intimate_space_accepted_actors on public.knocks (sent_by, answered_by)
  where status = 'door_open' and answered_at is not null and script is null;

create function private.intimate_space_party(p_did text, p_app_id text)
returns table(person_id text, household_id text, space_uri text, record_cid text, show boolean, visibility text)
language sql stable security definer set search_path = '' as $$
  select a.person_id, p.household_id, i.space_uri, i.record_cid, i.show, i.visibility
  from private.intimate_space_settings i
  join public.odp_managed_accounts m on m.user_id = i.user_id and m.did = i.owner_did
  join public.accounts a on a.user_id = i.user_id
  join public.people p on p.id = a.person_id and p.joined
  join public.households h on h.id = p.household_id and not h.example
  left join lateral private.intimate_space_profile_apps(i.user_id) ordinary on true
  where m.did = p_did and not i.suspended and i.has_tags and i.visibility <> 'nobody'
    and p_app_id = any(i.app_ids)
    and (p_app_id = 'cherishly' or (i.visibility = 'matches' and (
      ordinary.sharing_mode = 'all' or (ordinary.sharing_mode = 'selected' and p_app_id = any(ordinary.app_ids)))))
    and private.intimate_space_adult(i.user_id)
    and exists (select 1 from public.lights l where l.household_id = h.id and private.is_live(l))
$$;
revoke all on function private.intimate_space_party(text, text) from public, anon, authenticated;

create function public.authorize_intimate_space_read(
  p_owner_did text, p_reader_did text, p_app_id text, p_space_uri text, p_record_cid text default null
) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.intimate_space_party(p_owner_did, p_app_id) o
    cross join private.intimate_space_party(p_reader_did, p_app_id) r
    where r.show and o.household_id <> r.household_id
      and o.space_uri = p_space_uri and (p_record_cid is null or o.record_cid = p_record_cid)
      and not private.blocked_between(o.household_id, r.household_id)
      and ((p_app_id = 'cherishly' and o.visibility = 'reciprocal' and r.visibility = 'reciprocal'
        and private.sees_household(r.person_id, o.household_id))
        or private.intimate_space_matched(o.person_id, o.household_id, r.person_id, r.household_id))
  )
$$;
revoke all on function public.authorize_intimate_space_read(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.authorize_intimate_space_read(text, text, text, text, text) to service_role;

create function public.find_intimate_space_for_reader(
  p_owner_did text, p_reader_did text, p_app_id text, p_member_key text default null
)
returns text language sql stable security definer set search_path = '' as $$
  select i.space_uri from private.intimate_space_settings i
  where (case when p_member_key is null then i.owner_did = p_owner_did else exists (
    select 1 from public.odp_profile_links l
    join public.odp_member_links p on p.household_id = l.household_id and p.member_key = p_member_key
    join public.accounts a on a.person_id = p.person_id and a.user_id = i.user_id
    where l.did = p_owner_did and l.active
  ) end)
    and public.authorize_intimate_space_read(i.owner_did, p_reader_did, p_app_id, i.space_uri, i.record_cid)
$$;
revoke all on function public.find_intimate_space_for_reader(text, text, text, text) from public, anon, authenticated;
grant execute on function public.find_intimate_space_for_reader(text, text, text, text) to service_role;

create function public.intimate_space_read_targets(p_reader_user_id uuid, p_app_id text, p_target_people text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare reader_did text;
begin
  if coalesce(cardinality(p_target_people), 0) = 0 or cardinality(p_target_people) > 100 then return '[]'; end if;
  select m.did into reader_did from public.odp_managed_accounts m where m.user_id = p_reader_user_id;
  return coalesce((
    select jsonb_agg(jsonb_build_object('person_id', a.person_id, 'owner_did', i.owner_did,
      'space_uri', i.space_uri, 'record_cid', i.record_cid) order by a.person_id)
    from public.accounts a join private.intimate_space_settings i using (user_id)
    where a.person_id = any(p_target_people)
      and public.authorize_intimate_space_read(i.owner_did, reader_did, p_app_id, i.space_uri, i.record_cid)
  ), '[]');
end
$$;
revoke all on function public.intimate_space_read_targets(uuid, text, text[]) from public, anon, authenticated;
grant execute on function public.intimate_space_read_targets(uuid, text, text[]) to service_role;

-- Keep the signed-in account available to retry a native deletion. This applies when someone
-- keeps the ordinary dating profile, too. Hard auth-user deletion still drops the local grants.
create or replace function public.delete_my_account() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a private.actor := private.actor(null);
begin
  perform 1 from public.accounts where user_id = a.user_id for update;
  if exists (select 1 from private.intimate_space_settings where user_id = a.user_id)
     or exists (select 1 from private.intimate_space_writes where user_id = a.user_id
                 and (pending_space_uri is not null or cardinality(cleanup_space_uris) > 0 or expires_at > now())) then
    perform private.fail('intimate_retire_required', 'Remove your intimate tags before deleting this account.');
  end if;
  perform private.remove_person(a.person_id);
  delete from auth.users where id = a.user_id;
  return jsonb_build_object('ok', true);
end
$$;

-- After cutover the profile index never transports intimate data. Only the owner's service
-- migration can read former choices and only the native Space path can give a match access.
create or replace function private.visible_intimate_tags(viewer text, target public.people, sample boolean)
returns jsonb language sql immutable set search_path = '' as $$ select null::jsonb $$;
revoke all on function public.my_intimate_tags(text) from public, anon, authenticated;
revoke all on function public.save_intimate_tags(jsonb, text) from public, anon, authenticated;

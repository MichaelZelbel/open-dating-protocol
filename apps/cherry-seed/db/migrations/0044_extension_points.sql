-- Extension points (issue #88). Cherishly's closed behaviours reach the shared functions only through
-- three hooks in schema private, each neutral here and replaced by 0045_closed_extensions.sql:
--   ext_hidden_from_others(hh)  true when profile hh is hidden from everyone but its owner
--   ext_after_report(...)       runs in report_household once the report is stored and the block is done
--   ext_household_extras(h)     extra keys merged into the profile JSON
-- The functions replaced below are exactly as in their newest version (0043, 0040, 0042) apart from
-- the calls to these hooks. private.profile_checks is created by 0043; the create below only
-- makes it exist where 0043 is left out, because the database tests clear it.

create table if not exists private.profile_checks (
  household_id text primary key references public.households (id) on delete cascade,
  queued_at timestamptz not null default now(),
  changed_at timestamptz,
  reported_at timestamptz,
  conversation_ids text[] not null default '{}',
  version bigint not null default 1,
  failures integer not null default 0,
  claimed_until timestamptz
);
alter table private.profile_checks enable row level security;

create function private.ext_hidden_from_others(hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select false
$$;
revoke all on function private.ext_hidden_from_others(text) from public;

create function private.ext_after_report(
  p_report_id text, p_reporter_household text, p_reported_household text, p_kind text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  null;
end
$$;
revoke all on function private.ext_after_report(text, text, text, text) from public;

create function private.ext_household_extras(h public.households) returns jsonb
language sql stable security definer set search_path = '' as $$
  select '{}'::jsonb
$$;
revoke all on function private.ext_household_extras(public.households) from public;

create or replace function private.is_live_own(l public.lights) returns boolean
language sql stable security definer set search_path = '' as $$
  select l.status = 'on' and l.retired_at is null and not private.is_expired(l)
     and private.odp_profile_active(l.household_id)
     and not private.is_held(l.household_id)
     and (not coalesce((select h.example from public.households h where h.id = l.household_id), false)
          or private.odp_sample_live(l.household_id)
          or exists (select 1 from public.odp_profile_links p
            where p.household_id = l.household_id and p.source_home is not null))
$$;
revoke all on function private.is_live_own(public.lights) from public;

create or replace function private.is_live(l public.lights) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_live_own(l) and not private.ext_hidden_from_others(l.household_id)
$$;

-- only ever read for a viewer's own lights, so a hook that hides a profile from others does not hide them
create or replace function private.live_lights_of(hh text) returns setof public.lights
language sql stable security definer set search_path = '' as $$
  select l.* from public.lights l
  where l.household_id = hh and private.is_live_own(l)
  order by l.created_at desc, l.id
$$;

create or replace function private.sees_light(viewer text, light_id text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare l public.lights; vh text := private.household_of(viewer);
begin
  select * into l from public.lights where id = light_id;
  if not found then return false; end if;
  if vh is distinct from l.household_id and not private.odp_profile_active(l.household_id) then return false; end if;
  if vh is distinct from l.household_id and private.is_held(l.household_id) then return false; end if; -- held
  if vh is distinct from l.household_id and private.ext_hidden_from_others(l.household_id) then return false; end if;
  if vh is not null and l.household_id = vh then
    return l.retired_at is null or exists (select 1 from public.knocks k where k.light_id = l.id);
  end if;
  if vh is not null and private.blocked_between(vh, l.household_id) then return false; end if;
  if private.light_visible(viewer, l) then return true; end if;
  if vh is null then return false; end if;
  return exists (select 1 from public.knocks k where k.light_id = l.id and k.from_household_id = vh);
end
$$;

create or replace function private.sees_household(viewer text, hh text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare vh text := private.household_of(viewer);
begin
  if vh is not null and hh = vh then return true; end if;
  if not private.odp_profile_active(hh) then return false; end if;
  if private.is_held(hh) then return false; end if; -- held
  if private.ext_hidden_from_others(hh) then return false; end if;
  if vh is not null and private.blocked_between(vh, hh) then return false; end if;
  if vh is not null and exists (
    select 1 from public.knocks k
    where (k.from_household_id = vh and k.to_household_id = hh)
       or (k.to_household_id = vh and k.from_household_id = hh)) then return true; end if;
  return exists (select 1 from public.lights l
                 where l.household_id = hh and private.sees_light(viewer, l.id));
end
$$;

-- ----------------------------------------------------------------------------------------------

create or replace function public.report_household(
  p_household_id text, p_reason text, p_conversation_id text default null,
  p_block boolean default false, p_kind text default 'other')
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  mine_h public.households;
  them public.households;
  kind text := coalesce(nullif(private.trim(p_kind), ''), 'other');
  reason text := private.trim(p_reason);
  cid text;
  rid text := private.uid('rp');
  req bigint;
  body text;
begin
  if kind not in ('other', 'selling') then perform private.fail('bad_input', 'Choose why you are reporting.'); end if;
  select * into mine_h from public.households where id = me.household_id;
  select * into them from public.households where id = p_household_id;
  -- A profile that is held is hidden from its other readers, so knows_household no longer finds it
  -- through its lights; a member who saw it before can still report it (the id is not guessable).
  if not found or not (private.knows_household(me.household_id, p_household_id)
                       or (them.held_at is not null and them.id <> me.household_id)) then
    perform private.fail('not_found', 'There is no such profile.');
  end if;
  if reason = '' and kind = 'selling' then reason := 'Selling something'; end if;
  if reason = '' then perform private.fail('bad_input', 'Say in a few words what happened.'); end if;
  if char_length(reason) > 1000 then perform private.fail('bad_input', 'Keep the report under 1000 characters.'); end if;
  -- one report of a household at a time, so parallel calls cannot pass the daily limit
  perform pg_advisory_xact_lock(hashtext('cherishly:report:' || me.household_id));
  if (select count(*) from public.reports r where r.household_id = me.household_id
      and r.created_at > now() - interval '1 day') >= 10 then
    perform private.fail('daily_limit', 'You sent 10 reports today. Write to support@cherishly.love if there is more.');
  end if;
  if p_conversation_id is not null then
    select c.id into cid from public.conversations c
    where c.id = p_conversation_id and me.household_id in (c.household_a, c.household_b);
  end if;
  insert into public.reports (id, household_id, reported_by, reported_household_id, reported_name, conversation_id, reason, kind)
  values (rid, me.household_id, me.id, them.id, them.display_name, cid, reason, kind);
  body := 'Report ' || rid || E'\n'
    || 'From: ' || mine_h.display_name || ' (profile ' || mine_h.id || ', person ' || me.id || ')' || E'\n'
    || 'About: ' || them.display_name || ' (profile ' || them.id || ')' || E'\n'
    || 'Conversation: ' || coalesce(cid, 'none') || E'\n'
    || 'Blocked as well: ' || case when coalesce(p_block, false) then 'yes' else 'no' end || E'\n'
    || 'Reason: ' || case when kind = 'selling' then 'Selling something' else 'Something else' end || E'\n\n'
    || reason;
  req := private.send_email('support@cherishly.love',
    'Report: ' || mine_h.display_name || ' reported ' || them.display_name,
    '<pre style="font-family:Arial,sans-serif;white-space:pre-wrap">' || private.html(body) || '</pre>',
    body);
  insert into private.email_log (kind, household_id, ref, recipients, request_id)
  values ('report', me.household_id, rid, 1, req);
  -- The block comes first: a hold hides the profile, and block_household only finds a profile the
  -- caller can still see.
  if coalesce(p_block, false) then
    if private.knows_household(me.household_id, them.id) then
      perform public.block_household(them.id);
    else
      insert into public.blocks (household_id, blocked_household_id, blocked_by)
      values (me.household_id, them.id, me.id) on conflict do nothing;
    end if;
  end if;
  perform private.ext_after_report(rid, me.household_id, them.id, kind);
  perform private.log(me.household_id, me.id, a.door, me.name || ' reported ' || them.display_name || '.');
  return jsonb_build_object('ok', true, 'id', rid);
end
$$;
revoke all on function public.report_household(text, text, text, boolean, text) from public, anon;
grant execute on function public.report_household(text, text, text, boolean, text) to authenticated;

create or replace function private.household_json(h public.households, viewer text, own_private boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.household_json(h) || jsonb_build_object('people', coalesce((
    select jsonb_agg(private.person_json(p) || coalesce(
      jsonb_strip_nulls(jsonb_build_object('intimate_tags', case when p.id <> viewer or own_private then private.visible_intimate_tags(viewer, p, h.example) end)),
      '{}'::jsonb) order by p.position, p.id)
    from public.people p where p.household_id = h.id), '[]'))
    || private.ext_household_extras(h)
$$;
revoke all on function private.household_json(public.households, text, boolean) from public;

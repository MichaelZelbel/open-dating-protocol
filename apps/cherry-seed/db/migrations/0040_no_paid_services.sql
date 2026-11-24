-- Cherry Seed's copy of 0040: the held state, the owner's notice and the operator's review stay.
-- What goes is what belongs to Cherishly's terms of use: the hold after two reports of "selling"
-- (report_household keeps its signature and 0044 replaces it) and the refusal of links to paid
-- services (private.paid_link, private.refuse_paid_links and their three triggers).
-- Everything else is exactly as in db/migrations/0040_no_paid_services.sql.

-- No paid services (issue #57). Cherishly is for people meeting people: a profile may not offer or
-- ask for anything paid. This migration adds what the rule needs in the database, so the app and
-- the assistant door behave the same:
--   * a "held" state on a profile (one column set, one function that sets it), which hides the
--     profile from everyone but its owner;
--   * a "Selling something" reason on a report, which holds the profile once two different
--     accounts have reported it;
--   * the owner's email and notice, and a service-role function that publishes or closes a hold;
--   * the time and version of the terms of use accepted at sign-up.
-- The functions replaced below are exactly as before (0008, 0009, 0012, 0028, 0036) apart from
-- the lines marked "held" or "terms".

-- ---------------------------------------------------------------------------------------------
-- 1. columns

-- A profile is a households row. Held = held_at is not null. Closed = closed_at is not null, and a
-- closed profile is always held too. held_by is who decided ('reports', 'ai_check' or 'operator',
-- never a reporter's id, so the owner cannot learn who reported them); held_rule is the rule that
-- was broken ('selling_reports', later 'ai_check'). hold_released_at is when an operator last
-- published the profile again: reports from before it no longer count.
alter table public.households
  add column held_at timestamptz,
  add column held_by text,
  add column held_rule text,
  add column held_reason text check (char_length(held_reason) <= 300),
  add column closed_at timestamptz,
  add column hold_released_at timestamptz;

alter table public.reports
  add column kind text not null default 'other' check (kind in ('other', 'selling'));
create index reports_selling on public.reports (reported_household_id, created_at)
  where kind = 'selling';

alter table public.accounts
  add column terms_accepted_at timestamptz,
  add column terms_version text;

-- ---------------------------------------------------------------------------------------------
-- 2. a held profile is hidden from everyone but its owner

create function private.is_held(hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select h.held_at is not null from public.households h where h.id = hh), false)
$$;
revoke all on function private.is_held(text) from public;

create or replace function private.is_live(l public.lights) returns boolean
language sql stable security definer set search_path = '' as $$
  select l.status = 'on' and l.retired_at is null and not private.is_expired(l)
     and private.odp_profile_active(l.household_id)
     and not private.is_held(l.household_id)
     and (not coalesce((select h.example from public.households h where h.id = l.household_id), false)
          or private.odp_sample_live(l.household_id)
          or exists (select 1 from public.odp_profile_links p
            where p.household_id = l.household_id and p.source_home is not null))
$$;

create or replace function private.sees_light(viewer text, light_id text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare l public.lights; vh text := private.household_of(viewer);
begin
  select * into l from public.lights where id = light_id;
  if not found then return false; end if;
  if vh is distinct from l.household_id and not private.odp_profile_active(l.household_id) then return false; end if;
  if vh is distinct from l.household_id and private.is_held(l.household_id) then return false; end if; -- held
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
  if vh is not null and private.blocked_between(vh, hh) then return false; end if;
  if vh is not null and exists (
    select 1 from public.knocks k
    where (k.from_household_id = vh and k.to_household_id = hh)
       or (k.to_household_id = vh and k.from_household_id = hh)) then return true; end if;
  return exists (select 1 from public.lights l
                 where l.household_id = hh and private.sees_light(viewer, l.id));
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. holding a profile, and telling its owner

-- A service notice, not a notification: it goes to every confirmed login of the profile, whether
-- or not they switched notification emails on.
create function private.notify_held(hh text, rule text, reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  n integer := 0;
  heading text := 'Your profile is hidden while we look at it';
  body text := reason || ' If you think this is a mistake, write to support@cherishly.love.';
  button text := 'Read the terms of use';
  url text := 'https://cherishly.love/terms';
  footer text := 'This is a service message about your Cherishly account. Questions? Write to support@cherishly.love.';
  req bigint;
begin
  if coalesce((select h.example from public.households h where h.id = hh), true) then return; end if;
  for r in select u.email from public.accounts ac
           join public.people p on p.id = ac.person_id
           join auth.users u on u.id = ac.user_id
           where p.household_id = hh and u.email_confirmed_at is not null and u.email is not null loop
    req := private.send_email(r.email, heading, private.email_html(heading, body, button, url, footer),
                              heading || E'\n\n' || body || E'\n\n' || button || ': ' || url || E'\n\n' || footer);
    n := n + 1;
  end loop;
  insert into private.email_log (kind, household_id, ref, recipients, request_id)
  values ('held', hh, rule, n, req);
end
$$;
revoke all on function private.notify_held(text, text, text) from public, anon, authenticated;

-- The one way to hold a profile. Called from SQL only: by report_household here, and by the
-- automatic check later. Returns true when it newly held the profile; an example profile, an
-- unknown id and a profile that is already held change nothing and send nothing.
create function private.hold_profile(p_household_id text, p_rule text, p_by text, p_reason text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  h public.households;
  body text;
  req bigint;
begin
  if coalesce(private.trim(p_rule), '') = '' or coalesce(private.trim(p_by), '') = ''
     or coalesce(private.trim(p_reason), '') = '' then
    perform private.fail('bad_input', 'A hold needs a rule, who decided and a reason.');
  end if;
  select * into h from public.households where id = p_household_id for update;
  if not found or h.example or h.held_at is not null then return false; end if;
  update public.households set held_at = now(), held_by = p_by, held_rule = p_rule,
    held_reason = p_reason, closed_at = null
    where id = h.id;
  perform private.notify_held(h.id, p_rule, p_reason);
  body := 'Profile ' || h.display_name || ' (' || h.id || ') is hidden.' || E'\n'
    || 'Rule: ' || p_rule || E'\n'
    || 'Decided by: ' || p_by || E'\n'
    || 'Reason: ' || p_reason || E'\n\n'
    || 'Publish it again or close it with public.review_held_profile (service role): '
    || 'review_held_profile(''' || h.id || ''', ''publish'') or review_held_profile(''' || h.id || ''', ''close'').';
  req := private.send_email('support@cherishly.love', 'Profile hidden: ' || h.display_name,
    '<pre style="font-family:Arial,sans-serif;white-space:pre-wrap">' || private.html(body) || '</pre>', body);
  insert into private.email_log (kind, household_id, ref, recipients, request_id)
  values ('held_support', h.id, p_rule, 1, req);
  return true;
end
$$;
revoke all on function private.hold_profile(text, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. reports with a reason

drop function public.report_household(text, text, text, boolean);

create function public.report_household(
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
  if coalesce(p_block, false) then
    if private.knows_household(me.household_id, them.id) then
      perform public.block_household(them.id);
    else
      insert into public.blocks (household_id, blocked_household_id, blocked_by)
      values (me.household_id, them.id, me.id) on conflict do nothing;
    end if;
  end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' reported ' || them.display_name || '.');
  return jsonb_build_object('ok', true, 'id', rid);
end
$$;
revoke all on function public.report_household(text, text, text, boolean, text) from public, anon;
grant execute on function public.report_household(text, text, text, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. what the owner sees, and the terms accepted at sign-up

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
    -- held: only the owner of a held profile gets this key
    || jsonb_strip_nulls(jsonb_build_object('held', (
         select case when h.held_at is not null then
                  jsonb_build_object('at', private.iso(h.held_at), 'reason', h.held_reason,
                                     'closed', h.closed_at is not null) end
         from public.households h where h.id = private.household_of(a.person_id))))
  from public.accounts a join auth.users u on u.id = a.user_id
  where a.user_id = auth.uid()
$$;

create or replace function private.on_auth_user_created() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}');
  n text := left(private.trim(m ->> 'name'), 41);
  ag integer;
  tv text := nullif(left(private.trim(m ->> 'terms'), 20), ''); -- terms
begin
  begin
    ag := (m ->> 'age')::integer;
  exception when others then
    ag := null;
  end;
  if n = '' or char_length(n) > 40 then
    raise exception 'Tell us your first name (at most 40 characters).';
  end if;
  if ag is null or ag < 18 then raise exception 'Cherishly is for adults: you need to be 18 or older.'; end if;
  if ag > 120 then raise exception 'Check your age.'; end if;
  if coalesce(m ->> 'adult', '') <> 'true' then raise exception 'Confirm that you are 18 or older.'; end if;
  if coalesce(m ->> 'consent', '') <> 'true' then
    raise exception 'Cherishly needs your consent to store what you share about your sex life and orientation.';
  end if;
  if tv !~ '^\d{4}-\d{2}-\d{2}$' then tv := null; end if; -- terms
  insert into public.accounts (user_id, person_id, name, age, adult_confirmed_at, consent_at,
                               terms_accepted_at, terms_version)
  values (new.id, private.uid('p'), n, ag, now(), now(), case when tv is not null then now() end, tv);
  return new;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. the operator: publish a held profile again, or close it

-- publish: the profile is shown again, and reports so far no longer count towards a new hold.
-- close: the profile stays hidden for good (it stays held, so every read keeps hiding it; only a
-- later publish undoes it) and every login of it is signed out.
create function public.review_held_profile(p_household_id text, p_decision text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  h public.households;
  out integer := 0;
begin
  if p_decision is null or p_decision not in ('publish', 'close') then
    perform private.fail('bad_input', 'The decision is "publish" or "close".');
  end if;
  select * into h from public.households where id = p_household_id for update;
  if not found or h.held_at is null then
    perform private.fail('not_held', 'This profile is not held.');
  end if;
  if p_decision = 'publish' then
    update public.households set held_at = null, held_by = null, held_rule = null, held_reason = null,
      closed_at = null, hold_released_at = now() where id = h.id;
  else
    update public.households set closed_at = now() where id = h.id;
    delete from auth.refresh_tokens where user_id in (
      select ac.user_id::text from public.accounts ac
      join public.people p on p.id = ac.person_id where p.household_id = h.id);
    delete from auth.sessions where user_id in (
      select ac.user_id from public.accounts ac
      join public.people p on p.id = ac.person_id where p.household_id = h.id);
    get diagnostics out = row_count;
  end if;
  return jsonb_build_object('household_id', h.id, 'decision', p_decision, 'signed_out', out);
end
$$;
revoke all on function public.review_held_profile(text, text) from public, anon, authenticated;
grant execute on function public.review_held_profile(text, text) to service_role;

-- A held account keeps its own profile, likes and chats, but Browse is empty through the
-- assistant door just as it is in the app. Passing false keeps the view to the account's own
-- records; it also prevents an assistant from being offered profiles it cannot like.
create or replace function public.assistant_view(p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  permission public.mandates;
  hh text;
begin
  if p_key is null or p_key = '' then perform private.fail('bad_key', 'No assistant key.'); end if;
  perform private.refresh_examples();
  perform private.settle();
  a := private.actor(p_key);
  hh := private.household_of(a.person_id);
  select * into permission from public.mandates m where m.person_id = a.person_id;
  return jsonb_build_object('person_id', a.person_id,
    'state', private.tag_aware_view(a.person_id,
      coalesce(permission.browse, false) and not private.is_held(hh),
      coalesce(permission.post_lights, false)));
end
$$;

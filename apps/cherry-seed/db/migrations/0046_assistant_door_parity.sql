-- The assistant can do what a person can (issue #119). Each function below gains a trailing
-- `p_key text default null`: with the assistant's personal key the same checks, limits and records
-- apply, and the log says "via assistant". set_mandate and verify_person get no key: only a person
-- changes what the assistant may do, or proves who they are.
--
-- Permissions reuse the five mandate flags; account-level settings (email, partner invites,
-- founding badge, in the closed migration 0047) only need a valid key. A new switch, say_yes, decides whether the assistant may
-- answer a like with yes (default on, so nothing changes for anyone today).

alter table public.mandates add column say_yes boolean not null default true;

-- A block or report is itself a consequential moderation record, so keep the door on the row as
-- well as in the household activity log. Existing records predate the assistant door.
alter table public.blocks add column via text not null default 'person'
  check (via in ('person', 'assistant'));
alter table public.reports add column via text not null default 'person'
  check (via in ('person', 'assistant'));

-- Home operations run in the server-side ODP worker because an assistant key must never receive
-- the member's Supabase or PDS session. The worker asks this function for one narrowly-scoped
-- operation, then records its result below. Both functions are service-role only.
create table private.assistant_home_audit (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  person_id text not null,
  operation text not null,
  outcome text not null check (outcome in ('started', 'succeeded', 'refused', 'failed')),
  at timestamptz not null default now()
);
revoke all on private.assistant_home_audit from public, anon, authenticated;

create function public.prepare_assistant_home_operation(p_key text, p_operation text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  ac public.accounts;
  u auth.users;
begin
  if p_operation is null or not (p_operation = any (array[
    'create-profile', 'list-media', 'add-picture', 'add-video', 'remove-media',
    'reorder-media', 'change-picture-kind', 'home-settings', 'set-backup', 'download-profile'
  ])) then
    perform private.fail('bad_input', 'That profile home operation is not available.');
  end if;
  -- The first profile is made before any household or mandate can exist, so the person's own key
  -- may make it; everything else at the home needs the mandate.
  if p_operation <> 'create-profile' then
    perform private.require_may(a, 'post_lights', 'manage the profile home');
  end if;
  select * into ac from public.accounts x where x.user_id = a.user_id;
  select * into u from auth.users x where x.id = a.user_id;
  if ac.user_id is null or ac.age < 18 or ac.adult_confirmed_at is null or ac.consent_at is null
     or u.id is null or u.email is null or u.email_confirmed_at is null then
    perform private.fail('not_permitted', 'A confirmed adult Cherishly account is required.');
  end if;
  insert into private.assistant_home_audit(user_id, person_id, operation, outcome)
  values (a.user_id, a.person_id, p_operation, 'started');
  return jsonb_build_object(
    'user_id', a.user_id, 'person_id', a.person_id, 'email', u.email,
    'email_confirmed_at', u.email_confirmed_at
  );
end
$$;

create function public.finish_assistant_home_operation(
  p_user_id uuid, p_person_id text, p_operation text, p_outcome text
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_outcome not in ('succeeded', 'refused', 'failed') or p_operation is null
     or not exists (
       select 1 from private.assistant_home_audit a
       where a.user_id = p_user_id and a.person_id = p_person_id and a.operation = p_operation
         and a.outcome = 'started' and a.at > now() - interval '10 minutes'
     ) then
    raise exception 'invalid assistant home audit completion';
  end if;
  insert into private.assistant_home_audit(user_id, person_id, operation, outcome)
  values (p_user_id, p_person_id, p_operation, p_outcome);
end
$$;

revoke all on function public.prepare_assistant_home_operation(text, text),
  public.finish_assistant_home_operation(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.prepare_assistant_home_operation(text, text),
  public.finish_assistant_home_operation(uuid, text, text, text) to service_role;

create or replace function private.mandate_of(person text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'person_id', coalesce(person, ''),
    'may', jsonb_build_object(
      'browse', coalesce(m.browse, false), 'post_lights', coalesce(m.post_lights, false),
      'send_knocks', coalesce(m.send_knocks, false),
      'answer_knocks', coalesce(m.answer_knocks, false), 'chat', coalesce(m.chat, false),
      'say_yes', coalesce(m.say_yes, true)),
    'knocks_per_day', coalesce(m.knocks_per_day, 10))
  from (select 1) as one left join public.mandates m on m.person_id = person
$$;

create or replace function private.require_may(a private.actor, what text, label text) returns void
language plpgsql stable security definer set search_path = '' as $$
declare
  allowed boolean;
begin
  if a.door <> 'assistant' then return; end if;
  select case what
           when 'browse' then m.browse when 'post_lights' then m.post_lights
           when 'send_knocks' then m.send_knocks when 'answer_knocks' then m.answer_knocks
           when 'chat' then m.chat when 'say_yes' then m.say_yes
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
    foreach flag in array array['browse', 'post_lights', 'send_knocks', 'answer_knocks', 'chat', 'say_yes'] loop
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

-- answer_knock (0041) with the say_yes switch: the assistant answering yes also needs it; no stays
-- allowed.
create or replace function public.answer_knock(p_knock_id text, p_answer text, p_key text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
  k public.knocks;
  other public.households;
  liked public.lights;
begin
  perform private.settle();
  a := private.actor(p_key);
  perform private.require_may(a, 'answer_knocks', 'answer knocks');
  if p_answer is null or not (p_answer = any (array['yes', 'no', 'yes_as_friends'])) then
    perform private.fail('bad_input', 'answer must be "yes", "no" or "yes_as_friends".');
  end if;
  if p_answer <> 'no' then
    perform private.require_may(a, 'say_yes', 'say yes to a like');
  end if;
  me := private.mine(a.person_id);
  select * into k from public.knocks where id = p_knock_id for update;
  if not found or private.blocked_between(k.from_household_id, k.to_household_id)
     or me.household_id not in (k.from_household_id, k.to_household_id) then
    perform private.fail('not_found', 'There is no knock ' || coalesce(p_knock_id, '') || '.');
  end if;
  if k.to_household_id <> me.household_id then
    perform private.fail('theirs_to_answer', 'The profile you knocked on answers this one. You will see it here as soon as they do.');
  end if;
  if k.status <> 'waiting' then
    perform private.fail('not_waiting', 'This knock is already ' || replace(k.status, '_', ' ') || '.');
  end if;
  if p_answer = 'yes_as_friends' then
    if k.kind = 'friends' then
      perform private.fail('bad_input', 'A friends like is answered yes or no.');
    end if;
    select * into liked from public.lights where id = k.light_id;
    if not found or not private.open_to_friends(liked, (select h.kind from public.households h where h.id = me.household_id)) then
      perform private.fail('not_open_to_friends', 'Yes, as friends needs your profile to be open to friendship (a couple or group: friendship or social first).');
    end if;
  end if;
  update public.knocks set
    status = case when p_answer = 'no' then 'declined' else 'door_open' end,
    answered_as = case p_answer when 'yes_as_friends' then 'friends' end,
    answered_by = me.id, answered_via = a.door, answered_at = now(), script = null
  where id = k.id
  returning * into k;
  select * into other from public.households where id = k.from_household_id;
  perform private.log(me.household_id, me.id, a.door, case p_answer
    when 'yes' then me.name || ' said yes to ' || other.display_name || '. Your chat is open.'
    when 'yes_as_friends' then me.name || ' said yes, as friends, to ' || other.display_name || '. Your chat is open.'
    else me.name || ' said not this time to ' || other.display_name || '.' end);
  return private.knock_json(k);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- block, unblock, list blocks, report: Browse

drop function public.block_household(text);
create function public.block_household(p_household_id text, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  name text := (select h.display_name from public.households h where h.id = p_household_id);
begin
  perform private.require_may(a, 'browse', 'block profiles');
  me := private.mine(a.person_id);
  if name is null or not private.knows_household(me.household_id, p_household_id) then
    perform private.fail('not_found', 'There is no such profile.');
  end if;
  insert into public.blocks (household_id, blocked_household_id, blocked_by, via)
  values (me.household_id, p_household_id, me.id, a.door)
  on conflict (household_id, blocked_household_id) do update
    set blocked_by = excluded.blocked_by, via = excluded.via, created_at = now();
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

drop function public.unblock_household(text);
create function public.unblock_household(p_household_id text, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  name text := (select h.display_name from public.households h where h.id = p_household_id);
begin
  perform private.require_may(a, 'browse', 'unblock profiles');
  me := private.mine(a.person_id);
  delete from public.blocks where household_id = me.household_id and blocked_household_id = p_household_id;
  if not found then perform private.fail('not_found', 'You have not blocked that profile.'); end if;
  if not private.blocked_between(me.household_id, p_household_id) then
    update public.conversations set closed_at = null
    where household_a = least(me.household_id, p_household_id)
      and household_b = greatest(me.household_id, p_household_id);
  end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' unblocked ' || coalesce(name, 'a profile') || '.');
  return jsonb_build_object('ok', true);
end
$$;

drop function public.my_blocks();
create function public.my_blocks(p_key text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  hh text := private.household_of(a.person_id);
begin
  perform private.require_may(a, 'browse', 'see who you blocked');
  return coalesce((
    select jsonb_agg(jsonb_build_object('household_id', b.blocked_household_id,
                                        'display_name', h.display_name, 'via', b.via,
                                        'at', private.iso(b.created_at))
                     order by b.created_at desc)
    from public.blocks b join public.households h on h.id = b.blocked_household_id
    where b.household_id = hh), '[]');
end
$$;

-- report_household (0044) with the key; the block that comes with a report carries it on.
drop function public.report_household(text, text, text, boolean, text);
create function public.report_household(
  p_household_id text, p_reason text, p_conversation_id text default null,
  p_block boolean default false, p_kind text default 'other', p_key text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  mine_h public.households;
  them public.households;
  kind text := coalesce(nullif(private.trim(p_kind), ''), 'other');
  reason text := private.trim(p_reason);
  cid text;
  rid text := private.uid('rp');
  req bigint;
  body text;
begin
  perform private.require_may(a, 'browse', 'report profiles');
  me := private.mine(a.person_id);
  if kind not in ('other', 'selling') then perform private.fail('bad_input', 'Choose why you are reporting.'); end if;
  select * into mine_h from public.households where id = me.household_id;
  select * into them from public.households where id = p_household_id;
  if not found or not (private.knows_household(me.household_id, p_household_id)
                       or (them.held_at is not null and them.id <> me.household_id)) then
    perform private.fail('not_found', 'There is no such profile.');
  end if;
  if reason = '' and kind = 'selling' then reason := 'Selling something'; end if;
  if reason = '' then perform private.fail('bad_input', 'Say in a few words what happened.'); end if;
  if char_length(reason) > 1000 then perform private.fail('bad_input', 'Keep the report under 1000 characters.'); end if;
  perform pg_advisory_xact_lock(hashtext('cherishly:report:' || me.household_id));
  if (select count(*) from public.reports r where r.household_id = me.household_id
      and r.created_at > now() - interval '1 day') >= 10 then
    perform private.fail('daily_limit', 'You sent 10 reports today. Write to support@cherishly.love if there is more.');
  end if;
  if p_conversation_id is not null then
    select c.id into cid from public.conversations c
    where c.id = p_conversation_id and me.household_id in (c.household_a, c.household_b);
  end if;
  insert into public.reports (id, household_id, reported_by, reported_household_id, reported_name,
                              conversation_id, reason, kind, via)
  values (rid, me.household_id, me.id, them.id, them.display_name, cid, reason, kind, a.door);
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
      perform public.block_household(them.id, p_key);
    else
      insert into public.blocks (household_id, blocked_household_id, blocked_by, via)
      values (me.household_id, them.id, me.id, a.door)
      on conflict (household_id, blocked_household_id) do update
        set blocked_by = excluded.blocked_by, via = excluded.via, created_at = now();
    end if;
  end if;
  perform private.ext_after_report(rid, me.household_id, them.id, kind);
  perform private.log(me.household_id, me.id, a.door, me.name || ' reported ' || them.display_name || '.');
  return jsonb_build_object('ok', true, 'id', rid);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- reading a chat: Chat

drop function public.mark_conversation_read(text);
create function public.mark_conversation_read(p_conversation_id text, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  c public.conversations;
begin
  perform private.require_may(a, 'chat', 'read chats');
  me := private.mine(a.person_id);
  c := private.my_conversation(me.household_id, p_conversation_id);
  insert into public.conversation_members (conversation_id, household_id, last_read_at)
  values (c.id, me.household_id, now())
  on conflict (conversation_id, household_id) do update set last_read_at = now();
  return jsonb_build_object('ok', true);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- account settings: a valid key is enough

drop function public.set_email_notifications(boolean);
create function public.set_email_notifications(p_on boolean, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
begin
  if p_on is null then perform private.fail('bad_input', 'Say on or off.'); end if;
  update public.accounts set email_notifications = p_on where user_id = a.user_id;
  return jsonb_build_object('email_notifications', p_on);
end
$$;

create function public.my_settings(p_key text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
begin
  return (select jsonb_build_object('email_notifications', ac.email_notifications)
          from public.accounts ac where ac.user_id = a.user_id);
end
$$;

drop function public.my_invites();
create function public.my_invites(p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  hh text := private.household_of(a.person_id);
begin
  if hh is null then return '[]'; end if;
  perform private.ensure_invites(hh, a.person_id);
  return coalesce((
    select jsonb_agg(jsonb_build_object('person_id', p.id, 'name', p.name, 'token', i.token)
                     order by p.position, p.id)
    from public.people p join public.invites i on i.person_id = p.id
    where p.household_id = hh and not p.joined), '[]');
end
$$;

drop function public.accept_invite(text);
create function public.accept_invite(p_token text, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  acc public.accounts;
  i public.invites;
  p public.people;
begin
  if private.household_of(a.person_id) is not null then
    perform private.fail('has_household', 'You already have a porch. One login is one person: to accept this invite as someone else, sign out first, then open the link again.');
  end if;
  select * into i from public.invites where token = p_token for update;
  if not found then perform private.dead_invite(); end if;
  select * into p from public.people where id = i.person_id for update;
  if not found or p.joined then perform private.dead_invite(); end if;
  select * into acc from public.accounts where user_id = a.user_id;
  update public.accounts set person_id = p.id where user_id = a.user_id;
  update public.people set joined = true, name = acc.name, age = acc.age where id = p.id;
  delete from public.invites where person_id = p.id;
  perform private.refresh_household(p.household_id);
  perform private.log(p.household_id, p.id, a.door, acc.name || ' joined the porch.');
  return jsonb_build_object('household',
    (select h.display_name from public.households h where h.id = p.household_id));
end
$$;

-- ---------------------------------------------------------------------------------------------
-- the person's own details and the partners without a login of their own: Create profiles

drop function public.update_partner(text, text, jsonb, jsonb, text, text);
create function public.update_partner(
  p_person_id text, p_name text default null, p_age jsonb default null,
  p_genders jsonb default null, p_gender text default null, p_gender_word text default null,
  p_key text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  p public.people;
  v text;
begin
  perform private.require_may(a, 'post_lights', 'change a profile');
  me := private.mine(a.person_id);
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

drop function public.update_profile(jsonb, text, text, text, text);
create function public.update_profile(
  p_genders jsonb default null, p_gender text default null, p_gender_word text default null,
  p_about text default null, p_home_base text default null, p_key text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  v text;
begin
  perform private.require_may(a, 'post_lights', 'change a profile');
  me := private.mine(a.person_id);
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

-- ---------------------------------------------------------------------------------------------
-- the first profile: the key may create the account's household, but only through finish_wizard
-- and only with the create-profiles mandate. Other callers still use the person-only helper.

create function private.setup_household_assistant(a private.actor, input jsonb) returns text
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
  if a.door <> 'assistant' then perform private.fail('bad_key', 'An assistant key is required.'); end if;
  perform private.require_may(a, 'post_lights', 'create the first profile');
  if private.household_of(a.person_id) is not null then
    perform private.fail('has_household', 'You already have a profile account.');
  end if;
  if kind is null or not (kind = any (array['single', 'couple', 'group'])) then
    perform private.fail('bad_input', 'Choose whether this profile is for one person, a couple or a group.');
  end if;
  if jsonb_typeof(partners) <> 'array' then perform private.fail('bad_input', 'Choose who is in the profile.'); end if;
  n := jsonb_array_length(partners);
  if kind = 'single' and n <> 0 then perform private.fail('bad_input', 'A single profile has no partners.'); end if;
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
  perform private.ensure_invites(hh, a.person_id);
  perform private.log(hh, a.person_id, a.door, 'Set up the profile.');
  return hh;
end
$$;

drop function public.finish_wizard(jsonb, jsonb, text);
create function public.finish_wizard(
  p_household jsonb default null, p_light jsonb default null,
  p_edit_light_id text default null, p_key text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  hh text;
begin
  perform private.settle();
  if a.door = 'assistant' then perform private.require_may(a, 'post_lights', 'create profiles'); end if;
  hh := private.household_of(a.person_id);
  if hh is null then
    if p_household is null or jsonb_typeof(p_household) <> 'object' then
      perform private.fail('no_household', 'Give account details for the first profile.');
    end if;
    hh := case when a.door = 'assistant'
      then private.setup_household_assistant(a, p_household)
      else private.setup_household(a, p_household) end;
    perform private.set_household_words(hh, p_household);
  elsif p_edit_light_id is not null and jsonb_typeof(p_household) = 'object' then
    perform private.update_household(a, p_household);
  end if;
  if p_edit_light_id is not null then
    return public.edit_light(p_edit_light_id, p_light, p_key);
  end if;
  return public.turn_on_light(p_light, p_key);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- grants: the key is the credential, as for the sibling key-aware functions

revoke all on function
  public.block_household(text, text), public.unblock_household(text, text), public.my_blocks(text),
  public.report_household(text, text, text, boolean, text, text),
  public.mark_conversation_read(text, text), public.set_email_notifications(boolean, text),
  public.my_settings(text), public.my_invites(text), public.accept_invite(text, text),
  public.update_partner(text, text, jsonb, jsonb, text, text, text),
  public.update_profile(jsonb, text, text, text, text, text),
  public.finish_wizard(jsonb, jsonb, text, text)
  from public, anon;
grant execute on function
  public.block_household(text, text), public.unblock_household(text, text), public.my_blocks(text),
  public.report_household(text, text, text, boolean, text, text),
  public.mark_conversation_read(text, text), public.set_email_notifications(boolean, text),
  public.my_settings(text), public.my_invites(text), public.accept_invite(text, text),
  public.update_partner(text, text, jsonb, jsonb, text, text, text),
  public.update_profile(jsonb, text, text, text, text, text),
  public.finish_wizard(jsonb, jsonb, text, text),
  public.turn_back_on(text, text), public.withdraw_knock(text, text)
  to anon, authenticated;

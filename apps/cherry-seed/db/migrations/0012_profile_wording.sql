-- Wording only: the user-facing word is "profile" (Michael, 2026-11-13). Function, table, column and
-- error-code names keep "household". Each function is redefined as it stands with only its text changed.

CREATE OR REPLACE FUNCTION private.validate_light(input jsonb, hh public.households)
 RETURNS lights
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  l public.lights;
  allowed text[];
  v text;
begin
  if jsonb_typeof(input) is distinct from 'object' then
    perform private.fail('bad_input', 'A light needs who to meet, what you are open to, where and a headline.');
  end if;
  l.meet := private.enum_list(input -> 'meet', array['women', 'men', 'nonbinary', 'couples', 'groups'], 'meet');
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
  if char_length(l.headline) < 3 then perform private.fail('bad_input', 'Give your light a headline.'); end if;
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
$function$;

CREATE OR REPLACE FUNCTION private.setup_household(a private.actor, input jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  acc public.accounts;
  kind text := input ->> 'kind';
  partners jsonb := coalesce(input -> 'partners', '[]');
  n integer;
  g text;
  hh text := private.uid('hh');
  pr jsonb;
  pos integer := 1;
  pname text;
  pg text;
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
  g := private.valid_gender(input -> 'me' ->> 'gender');
  select * into acc from public.accounts where person_id = a.person_id;
  insert into public.households (id, kind, display_name) values (hh, kind, acc.name);
  insert into public.people (id, household_id, position, name, age, gender, gender_word, joined)
  values (a.person_id, hh, 0, acc.name, acc.age, g,
          private.clean_word(g, input -> 'me' ->> 'gender_word'), true);
  for pr in select e from jsonb_array_elements(partners) e loop
    pname := left(private.trim(pr ->> 'name'), 40);
    if pname = '' then perform private.fail('bad_input', 'Every partner needs a name.'); end if;
    pg := private.valid_gender(pr ->> 'gender');
    page := private.partner_age(pr -> 'age');
    insert into public.people (id, household_id, position, name, age, gender, gender_word, joined)
    values (private.uid('p'), hh, pos, pname, page, pg, private.clean_word(pg, pr ->> 'gender_word'), false);
    pos := pos + 1;
  end loop;
  perform private.refresh_household(hh);
  perform private.log(hh, a.person_id, a.door, 'Set up the porch.');
  return hh;
end
$function$;

CREATE OR REPLACE FUNCTION private.on_knock_opened()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  ha text := least(new.from_household_id, new.to_household_id);
  hb text := greatest(new.from_household_id, new.to_household_id);
  c public.conversations;
  dst public.households;
begin
  select * into c from public.conversations where household_a = ha and household_b = hb;
  if not found then
    insert into public.conversations (id, household_a, household_b, knock_id)
    values (private.uid('cv'), ha, hb, new.id)
    returning * into c;
  elsif c.closed_at is not null then
    update public.conversations set closed_at = null where id = c.id returning * into c;
  end if;
  -- the email about the open door also covers the first message
  insert into public.conversation_members (conversation_id, household_id, last_emailed_at)
  values (c.id, new.from_household_id, now())
  on conflict (conversation_id, household_id) do update set last_emailed_at = now();
  insert into public.conversation_members (conversation_id, household_id, last_read_at)
  values (c.id, new.to_household_id, now())
  on conflict (conversation_id, household_id) do nothing;
  select * into dst from public.households where id = new.to_household_id;
  if dst.example then
    insert into public.messages (id, conversation_id, household_id, person_id, via, body)
    values (private.uid('msg'), c.id, dst.id, null, 'person',
      'Hello from ' || dst.display_name || '! We are one of Cherishly''s example profiles, made up so the street is never empty, so nobody will write back here. When a real profile says yes to you, you talk with them right here, just like this.');
  end if;
  perform private.notify_household(new.from_household_id, 'door_open', new.id,
    dst.display_name || ' said yes',
    'A door is open',
    dst.display_name || ' said yes to your knock. You can write to each other on Cherishly now.',
    'Say hello', '/chats/' || c.id);
  return null;
end
$function$;

CREATE OR REPLACE FUNCTION public.answer_knock(p_knock_id text, p_answer text, p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor;
  me public.people;
  k public.knocks;
  other public.households;
begin
  perform private.settle();
  a := private.actor(p_key);
  perform private.require_may(a, 'answer_knocks', 'answer knocks');
  if p_answer is null or not (p_answer = any (array['yes', 'no'])) then
    perform private.fail('bad_input', 'answer must be "yes" or "no".');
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
  update public.knocks set
    status = case when p_answer = 'yes' then 'door_open' else 'declined' end,
    answered_by = me.id, answered_via = a.door, answered_at = now(), script = null
  where id = k.id
  returning * into k;
  select * into other from public.households where id = k.from_household_id;
  perform private.log(me.household_id, me.id, a.door, case when p_answer = 'yes'
    then me.name || ' said yes to ' || other.display_name || '. Your chat is open.'
    else me.name || ' said not this time to ' || other.display_name || '.' end);
  return private.knock_json(k);
end
$function$;

CREATE OR REPLACE FUNCTION public.block_household(p_household_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  name text := (select h.display_name from public.households h where h.id = p_household_id);
begin
  if name is null or not private.knows_household(me.household_id, p_household_id) then
    perform private.fail('not_found', 'There is no such profile.');
  end if;
  insert into public.blocks (household_id, blocked_household_id, blocked_by)
  values (me.household_id, p_household_id, me.id)
  on conflict do nothing;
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
$function$;

CREATE OR REPLACE FUNCTION public.unblock_household(p_household_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  name text := (select h.display_name from public.households h where h.id = p_household_id);
begin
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
$function$;

CREATE OR REPLACE FUNCTION public.report_household(p_household_id text, p_reason text, p_conversation_id text DEFAULT NULL::text, p_block boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(null);
  me public.people := private.mine(a.person_id);
  mine_h public.households;
  them public.households;
  reason text := private.trim(p_reason);
  cid text;
  rid text := private.uid('rp');
  req bigint;
  body text;
begin
  select * into mine_h from public.households where id = me.household_id;
  select * into them from public.households where id = p_household_id;
  if not found or not private.knows_household(me.household_id, p_household_id) then
    perform private.fail('not_found', 'There is no such profile.');
  end if;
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
  insert into public.reports (id, household_id, reported_by, reported_household_id, reported_name, conversation_id, reason)
  values (rid, me.household_id, me.id, them.id, them.display_name, cid, reason);
  body := 'Report ' || rid || E'\n'
    || 'From: ' || mine_h.display_name || ' (profile ' || mine_h.id || ', person ' || me.id || ')' || E'\n'
    || 'About: ' || them.display_name || ' (profile ' || them.id || ')' || E'\n'
    || 'Conversation: ' || coalesce(cid, 'none') || E'\n'
    || 'Blocked as well: ' || case when coalesce(p_block, false) then 'yes' else 'no' end || E'\n\n'
    || reason;
  req := private.send_email('support@cherishly.love',
    'Report: ' || mine_h.display_name || ' reported ' || them.display_name,
    '<pre style="font-family:Arial,sans-serif;white-space:pre-wrap">' || private.html(body) || '</pre>',
    body);
  insert into private.email_log (kind, household_id, ref, recipients, request_id)
  values ('report', me.household_id, rid, 1, req);
  if coalesce(p_block, false) then perform public.block_household(them.id); end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' reported ' || them.display_name || '.');
  return jsonb_build_object('ok', true, 'id', rid);
end
$function$;

CREATE OR REPLACE FUNCTION public.send_knock(p_light_id text, p_reason text, p_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor;
  me public.people;
  src public.households;
  dst public.households;
  l public.lights;
  k public.knocks;
  reason text;
  fit private.fit;
  per_day integer;
begin
  perform private.settle();
  a := private.actor(p_key);
  perform private.require_may(a, 'send_knocks', 'send knocks');
  reason := private.validate_reason(p_reason);
  me := private.mine(a.person_id);
  select * into src from public.households where id = me.household_id;
  -- every knock of this household waits here for the one before it, so the daily limit and the
  -- "already knocked" check below see each other's knocks
  perform pg_advisory_xact_lock(hashtext('porchlight:knock:' || src.id));
  select * into l from public.lights where id = p_light_id;
  if found then select * into dst from public.households where id = l.household_id; end if;
  if l.id is null or dst.id is null or private.blocked_between(src.id, dst.id) then
    perform private.fail('not_found', 'There is no light ' || coalesce(p_light_id, '') || '.');
  end if;
  if dst.id = src.id then perform private.fail('own_light', 'You cannot knock on your own light.'); end if;
  if not private.is_live(l) then
    perform private.fail('light_not_live', case when private.is_stale(l)
      then 'That light has gone quiet and is waiting to be confirmed.'
      else 'That light is not on the street.' end);
  end if;
  -- knocking shows the knocking profile to the other side, so it needs a light of its own
  if not exists (select 1 from private.live_lights_of(src.id)) then
    perform private.fail('no_light', 'Turn on a light of your own first: knocking shows you to the other side.');
  end if;
  fit := private.fits_viewer(l, src.id);
  if not fit.fits then
    perform private.fail('does_not_fit', 'This light does not fit you: ' || fit.reason);
  end if;
  if exists (select 1 from public.knocks x where x.light_id = l.id and x.from_household_id = src.id
             and x.status in ('waiting', 'door_open')) then
    perform private.fail('already_knocked', 'Your profile already knocked on this light.');
  end if;
  per_day := coalesce((select m.knocks_per_day from public.mandates m where m.person_id = me.id), 10);
  if private.knocks_left(src.id, me.id) <= 0 then
    perform private.fail('daily_limit', 'The daily limit of ' || per_day
      || ' knocks is used up. The limit counts knocks through the app and through the assistant together.');
  end if;

  k.id := private.uid('kn');
  k.light_id := l.id;
  k.from_household_id := src.id;
  k.to_household_id := dst.id;
  k.reason := reason;
  k.sent_via := a.door;
  k.sent_by := me.id;
  k.created_at := now();
  k.status := 'waiting';
  -- example profiles answer a few seconds later, so a lone tester still sees a door open
  if dst.example then
    k.script := jsonb_build_object('answer', coalesce(dst.example_reply, 'yes'), 'after_ms', 2500);
  end if;
  insert into public.knocks values (k.*);
  perform private.log(src.id, me.id, a.door, me.name || ' knocked on ' || dst.display_name || '''s light.');
  if not dst.example then
    perform private.log(dst.id, null, a.door, src.display_name || ' knocked.');
  end if;
  return private.knock_json(k);
end
$function$;

CREATE OR REPLACE FUNCTION private.fits_viewer(light public.lights, viewer text)
 RETURNS private.fit
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.lights;
  f private.fit;
  last private.fit := row(false, null, 'No light of yours fits.')::private.fit;
  any_light boolean := false;
begin
  if light.household_id = viewer then
    return row(false, null, 'Your own light.')::private.fit;
  end if;
  for m in select * from private.live_lights_of(viewer) loop
    any_light := true;
    f := private.lights_match(light, m);
    if f.fits then return f; end if;
    last := f;
  end loop;
  if not any_light then
    if private.light_welcomes(light, viewer) then
      return row(true, 'Their light welcomes a profile like yours.', null)::private.fit;
    end if;
    return row(false, null, 'Their light is for someone else.')::private.fit;
  end if;
  return last;
end
$function$;

-- The hello the example profiles already sent (their own texts come from 0013_examples.sql).
update public.messages set body = replace(replace(body,'example households','example profiles'),'real household','real profile')
  where body ~ 'household' and household_id in (select id from public.households where example);

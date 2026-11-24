-- Every like says whether it means a date or friends (Michael, 2026-11-16, issue 56).
--
-- knocks.kind is what the like means as sent and never changes. knocks.answered_as is set only when a date
-- like was answered "yes, as friends": it stays a date like for the one who sent it, and the match
-- is friends. conversations.kind is what the chat is, from its latest match (a pair
-- has one chat). Likes and chats from before read "date": the column default is a catalogue change
-- and rewrites no row.
--
-- A kind fits when both profiles are open to it. Who may like whom does not change: the kind only
-- narrows an allowed like. send_knock gains a last parameter, p_kind; without it the like is a
-- date when a date fits, else friends, which is what every like meant before. answer_knock
-- accepts "yes_as_friends". The daily limit counts every like, whatever its kind, as before.

alter table public.knocks
  add column kind text not null default 'date' check (kind in ('date', 'friends')),
  add column answered_as text check (answered_as = 'friends');
alter table public.conversations
  add column kind text not null default 'date' check (kind in ('date', 'friends'));

comment on column public.knocks.kind is 'What the like means as sent: date or friends. Never changes.';
comment on column public.knocks.answered_as is
  'Set only when a date like was answered "yes, as friends": the match is then friends. Otherwise the match has the like''s kind.';
comment on column public.conversations.kind is
  'What the chat is: the kind of its latest match (answered_as, else the like''s kind).';

-- A single is open to friends with friendship; a couple or group with friendship or social.
create function private.open_to_friends(l public.lights, hkind text) returns boolean
language sql immutable set search_path = '' as $$
  select 'friendship' = any (l.open_to) or (hkind <> 'single' and 'social' = any (l.open_to))
$$;

-- The kinds that fit one pair of lights that match, date first: a date needs an open-to choice in
-- common beyond friendship and social, friends needs both sides open to friends.
create function private.like_kinds_for(a public.lights, akind text, b public.lights, bkind text)
returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(t.k order by t.o), '{}')
  from (values
    (1, 'date', exists (select 1 from unnest(coalesce(private.open_to_fit(a, akind, b, bkind), '{}')) x
                        where x not in ('friendship', 'social'))),
    (2, 'friends', private.open_to_friends(a, akind) and private.open_to_friends(b, bkind))
  ) as t(o, k, fits)
  where t.fits
$$;

-- The kinds the viewer may send to a light: the union over the viewer's live lights that match it.
create function private.like_kinds(light public.lights, viewer text) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare
  m public.lights;
  owner_kind text;
  viewer_kind text;
  found text[] := '{}';
begin
  select h.kind into owner_kind from public.households h where h.id = light.household_id;
  select h.kind into viewer_kind from public.households h where h.id = viewer;
  for m in select * from private.live_lights_of(viewer) loop
    if (private.lights_match(light, m)).fits then
      found := found || private.like_kinds_for(light, owner_kind, m, viewer_kind);
    end if;
  end loop;
  return coalesce((select array_agg(k order by o) from (values (1, 'date'), (2, 'friends')) v(o, k)
                   where k = any (found)), '{}');
end
$$;

-- Postgres cannot add a parameter in place.
drop function public.send_knock(text, text, text);

create function public.send_knock(p_light_id text, p_reason text, p_key text default null, p_kind text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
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
  kinds text[];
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
    perform private.fail('light_not_live', 'That light is not on the street.');
  end if;
  -- knocking shows the knocking profile to the other side, so it needs a light of its own
  if not exists (select 1 from private.live_lights_of(src.id)) then
    perform private.fail('no_light', 'Turn on a light of your own first: knocking shows you to the other side.');
  end if;
  fit := private.fits_viewer(l, src.id);
  if not fit.fits then
    perform private.fail('does_not_fit', 'This light does not fit you: ' || fit.reason);
  end if;
  if p_kind is not null and not (p_kind = any (array['date', 'friends'])) then
    perform private.fail('bad_input', 'kind must be "date" or "friends".');
  end if;
  kinds := private.like_kinds(l, src.id);
  if p_kind = 'friends' and not ('friends' = any (kinds)) then
    perform private.fail('kind_does_not_fit', 'A friends like does not fit here: both profiles need to be open to friendship (a couple or group: friendship or social). You can send a date like.');
  elsif p_kind = 'date' and not ('date' = any (kinds)) then
    perform private.fail('kind_does_not_fit', 'A date like does not fit here: both profiles need to share something other than friendship in what they are open to. You can send a friends like.');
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
  k.kind := coalesce(p_kind, case when 'date' = any (kinds) then 'date' else 'friends' end);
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
$$;

grant execute on function public.send_knock(text, text, text, text) to anon, authenticated;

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

create or replace function private.knock_json(k public.knocks) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', k.id, 'light_id', k.light_id, 'from_household_id', k.from_household_id,
    'to_household_id', k.to_household_id, 'reason', k.reason, 'sent_via', k.sent_via,
    'sent_by', k.sent_by, 'created_at', private.iso(k.created_at), 'status', k.status,
    'answered_by', k.answered_by, 'answered_via', k.answered_via,
    'answered_at', private.iso(k.answered_at),
    'kind', k.kind, 'answered_as', k.answered_as))
$$;

create or replace function private.conversation_json(c public.conversations, hh text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', c.id, 'knock_id', c.knock_id, 'created_at', private.iso(c.created_at),
    'closed', c.closed_at is not null, 'kind', c.kind,
    'other', (select jsonb_strip_nulls(jsonb_build_object(
                'id', h.id, 'display_name', h.display_name, 'kind', h.kind, 'picture', h.picture,
                'picture_kind', h.picture_kind, 'example', case when h.example then true end))
              from public.households h where h.id = private.other_side(c, hh)),
    'last_message', (select private.message_json(m, hh) from public.messages m
                     where m.conversation_id = c.id order by m.seq desc limit 1),
    'unread', private.unread_in(c, hh)))
$$;

-- A like is answered with yes: both households get one chat (the same one when they already have
-- one), which starts with the message the like carried, and the household that liked gets an
-- email. The chat carries the kind of this match. Unchanged but for the kind and its wording.
create or replace function private.on_knock_opened() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  ha text := least(new.from_household_id, new.to_household_id);
  hb text := greatest(new.from_household_id, new.to_household_id);
  mk text := coalesce(new.answered_as, new.kind);
  c public.conversations;
  dst public.households;
begin
  select * into c from public.conversations where household_a = ha and household_b = hb;
  if not found then
    insert into public.conversations (id, household_a, household_b, knock_id, kind)
    values (private.uid('cv'), ha, hb, new.id, mk)
    returning * into c;
  else
    update public.conversations set kind = mk, closed_at = null where id = c.id returning * into c;
  end if;
  -- the email about the match also covers the first message
  insert into public.conversation_members (conversation_id, household_id, last_emailed_at)
  values (c.id, new.from_household_id, now())
  on conflict (conversation_id, household_id) do update set last_emailed_at = now();
  insert into public.conversation_members (conversation_id, household_id, last_read_at)
  values (c.id, new.to_household_id, now())
  on conflict (conversation_id, household_id) do nothing;
  perform private.add_like_message(new, c.id);
  select * into dst from public.households where id = new.to_household_id;
  if dst.example then
    insert into public.messages (id, conversation_id, household_id, person_id, via, body)
    values (private.uid('msg'), c.id, dst.id, null, 'person',
      'Hello from ' || dst.display_name || '! We are one of Cherishly''s example profiles, made up so Browse is never empty, so nobody will write back here. When a real profile says yes to you, you talk with them right here, just like this.');
  end if;
  if mk = 'friends' then
    perform private.notify_household(new.from_household_id, 'door_open', new.id,
      dst.display_name || ' liked you back as friends',
      'It is a match, as friends',
      dst.display_name || ' liked you back as friends. Your message is the first one in your chat, and you can write to each other on Cherishly now.',
      'Open the chat', '/chats/' || c.id);
  else
    perform private.notify_household(new.from_household_id, 'door_open', new.id,
      dst.display_name || ' liked you back',
      'It is a match',
      dst.display_name || ' liked you back. Your message is the first one in your chat, and you can write to each other on Cherishly now.',
      'Open the chat', '/chats/' || c.id);
  end if;
  return null;
end
$$;

-- A like with its message: the email says who and what kind, never what they wrote.
create or replace function private.on_knock_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  src text := (select h.display_name from public.households h where h.id = new.from_household_id);
begin
  perform private.notify_household(new.to_household_id, 'knock', new.id,
    src || ' sent you a ' || new.kind || ' like',
    'A ' || new.kind || ' like with a message',
    src || ' sent you a ' || new.kind || ' like and wrote you a message. Open Cherishly to read it. If you like them back, it is the first message in your chat.',
    'Read the message', '/likes');
  return null;
end
$$;

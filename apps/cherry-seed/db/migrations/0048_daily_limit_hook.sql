-- The daily like limit has one place (issue #112). private.daily_limit(person) says how many likes
-- a person may send in a day, for the app and the assistant together; send_knock, knocks_left and
-- the mandate the app and whoami read all use it. private.ext_daily_limit is a hook, neutral here
-- (no fixed limit: the person's own limit, else 10) and filled by a _closed_ migration.
-- The functions replaced below are exactly as in their newest version (0041, 0003, 0009) apart from
-- the limit lines; mandate_of gains the key limit_fixed.

create function private.ext_daily_limit(person text) returns integer
language sql stable security definer set search_path = '' as $$
  select null::integer
$$;
revoke all on function private.ext_daily_limit(text) from public;

create function private.daily_limit(person text) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(private.ext_daily_limit(person),
                  (select m.knocks_per_day from public.mandates m where m.person_id = person), 10)
$$;
revoke all on function private.daily_limit(text) from public;

create or replace function private.knocks_left(hh text, person text) returns integer
language sql stable security definer set search_path = '' as $$
  select greatest(0, private.daily_limit(person)
    - (select count(*)::integer from public.knocks k
       where k.from_household_id = hh and k.created_at > now() - interval '1 day'))
$$;

create or replace function private.mandate_of(person text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'person_id', coalesce(person, ''),
    'may', jsonb_build_object(
      'browse', coalesce(m.browse, false), 'post_lights', coalesce(m.post_lights, false),
      'send_knocks', coalesce(m.send_knocks, false),
      'answer_knocks', coalesce(m.answer_knocks, false), 'chat', coalesce(m.chat, false)),
    'knocks_per_day', private.daily_limit(person),
    'limit_fixed', private.ext_daily_limit(person) is not null)
  from (select 1) as one left join public.mandates m on m.person_id = person
$$;

create or replace function public.send_knock(p_light_id text, p_reason text, p_key text default null, p_kind text default null)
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
  per_day := private.daily_limit(me.id);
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

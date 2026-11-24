-- Lights no longer go stale (Michael, 2026-11-13). A light stays on until its owner turns it off or
-- its own time window ends. The column last_confirmed_at stays (harmless; it still records when a
-- light was last posted, edited or turned back on), but nothing reads it for visibility any more,
-- and there is no "still on?" action: confirm_light is gone.

-- a light is on the street when it is on and not past its time
create or replace function private.is_live(l public.lights) returns boolean
language sql stable security definer set search_path = '' as $$
  select l.status = 'on' and not private.is_expired(l)
$$;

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

drop function public.confirm_light(text, text);
drop function private.is_stale(public.lights);

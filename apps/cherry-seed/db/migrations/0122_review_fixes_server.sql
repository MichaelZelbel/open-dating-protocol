-- Fixes from the review of the server side.
--
-- 1. A listing that is gone, turned off or not to be seen by the caller is answered in the same words.
-- 2. One member's records cannot keep the server reading everybody else's accounts.
-- 3. The proof that a dating account is somebody's is used by one login.
--
-- Apply it before the functions that belong to it are deployed: odp-bind asks for use_account_proof.

-- ---------------------------------------------------------------------------------------------
-- 1. one answer

-- send_like has an open and a closed definition (0079, 0104), so the sentence is changed in whichever one
-- this database has, and nothing else in it.
do $$
declare
  def text := pg_get_functiondef('public.send_like(text,text,text,text)'::regprocedure);
  before constant text := $q$perform private.fail('not_found', 'There is no listing ' || coalesce(p_listing_id, '') || '.');$q$;
begin
  if array_length(string_to_array(def, before), 1) is distinct from 2 then
    raise exception 'send_like is not the function this change was written for';
  end if;
  execute replace(def, before, $q$-- 0122: the same answer as below, so that nobody can tell why a listing is not there for them
    perform private.fail('listing_not_live', 'That listing is not on the browse.');$q$);
end
$$;

-- 0056's, with one sentence for every id that is not of a listing of one's own
create or replace function private.own_listing(hh text, listing_id text)
 RETURNS public.listings
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  l public.listings;
begin
  select * into l from public.listings where id = listing_id and household_id = hh;
  if not found then
    perform private.fail('not_found', 'There is no listing ' || coalesce(listing_id, '') || ' on your account.');
  end if;
  if l.retired_at is not null then
    perform private.fail('retired', 'An account has one profile now, and this older one was put away. Change your profile instead.');
  end if;
  return l;
end
$function$;
revoke all on function private.own_listing(text, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. what one member's chats ask of everybody else's accounts

-- A chat that came in new may be with anybody, so every account the app made is read once more for it
-- (private.chat_readings_due). Who was read keeps a pause of 15 minutes now, and not of 2: until then only
-- the owner of the new chat and those accounts do not see each other, as during any such wait.
create or replace function private.chats_were_read(hh text, p_did text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.start_reading(hh, p_did);
  update private.chat_readings r set chats_at = now(), asks = 0, ask_at = now() + interval '15 minutes' where r.household_id = hh;
  perform private.settle_halves(hh);
end
$$;

-- And an account brings in at most 200 new chats an hour, once its first day here is over. In that first
-- day comes everything it has always held (the app hands in all of it, 100 at a time, up to the 2000 that
-- are kept); what is new later was begun, or first written into the account, since then.
alter table private.chat_readings
  add column chats_from timestamptz,             -- when the first chat of this account came in
  add column hour_from timestamptz,              -- the hour that is being counted
  add column hour_chats integer not null default 0;

-- 0107's: another account starts from nothing
create or replace function private.start_reading(hh text, p_did text) returns void
language sql security definer set search_path = '' as $$
  select pg_advisory_xact_lock(hashtext('bring-chats:' || hh));
  insert into private.chat_readings as r (household_id, did) values (hh, p_did)
  on conflict (household_id) do update set did = excluded.did, newest = null, rest = null, finished_at = null, whole_at = null,
    chats_at = null, ask_at = null, asks = 0, chats_from = null, hour_from = null, hour_chats = 0
    where r.did <> excluded.did
$$;

-- 0120's, with the limit. A chat over it is skipped like any record that could carry a block: the account
-- does not count as read until it is in, and the app hands it in again.
create or replace function private.bring_chats_of(hh text, p_did text, p_chats jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
  bad integer := 0;
  safety_pending boolean := false;
  room integer;
  known boolean;
  brought integer := 0;
begin
  if jsonb_typeof(p_chats) is distinct from 'array' or jsonb_array_length(p_chats) > 100 then
    perform private.fail('bad_input', 'Hand in at most 100 chats at once.');
  end if;
  perform private.start_reading(hh, p_did);
  select case when coalesce(x.chats_from, now()) > now() - interval '1 day' then 2000
      when x.hour_from > now() - interval '1 hour' then 200 - x.hour_chats else 200 end
    into room from private.chat_readings x where x.household_id = hh;
  perform 1 from public.conversations c
  where c.id in (select x.conversation_id from private.chat_halves x where x.household_id = hh
                   and x.chat_key in (select e ->> 'key' from jsonb_array_elements(p_chats) e))
  order by c.id for update;
  for r in select e from jsonb_array_elements(p_chats) e order by e ->> 'key' loop
    known := exists (select 1 from private.chat_halves x where x.household_id = hh and x.chat_key = r ->> 'key');
    if (known or brought < room) and private.bring_chat(hh, r) then
      if not known then brought := brought + 1; end if;
      continue;
    end if;
    bad := bad + 1;
    if r -> 'blocked' = 'true'::jsonb or r ->> 'mine' ~ '^[A-Za-z0-9_-]{43}$'
      or r ->> 'peer' ~ '^[A-Za-z0-9_-]{43}$' then
      safety_pending := true;
    end if;
  end loop;
  if brought > 0 then
    update private.chat_readings x set chats_from = coalesce(x.chats_from, now()),
      hour_from = case when x.hour_from > now() - interval '1 hour' then x.hour_from else now() end,
      hour_chats = brought + case when x.hour_from > now() - interval '1 hour' then x.hour_chats else 0 end
    where x.household_id = hh;
  end if;
  if bad > 0 then
    update private.chat_readings x set skipped = x.skipped + bad,
      chats_at = case when safety_pending then null else x.chats_at end
    where x.household_id = hh;
  end if;
  return jsonb_build_object('skipped', bad)
    || case when safety_pending then '{"safetyPending": true}'::jsonb else '{}'::jsonb end;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. one proof, one login

-- A proof is good for a minute (odp-bind, connect-account.ts). Kept here: a hash of it and who used it.
create table private.used_account_proofs (
  proof text primary key check (proof ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null
);
create index used_account_proofs_user on private.used_account_proofs (user_id);
alter table private.used_account_proofs enable row level security;
revoke all on private.used_account_proofs from public, anon, authenticated, service_role;

-- True for the login that uses this proof first, and for it again; false for every other.
create function public.use_account_proof(p_user_id uuid, p_proof text, p_expires_at timestamptz) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  -- not at the very moment: the clock of the function and this one are never quite the same
  delete from private.used_account_proofs p where p.expires_at < now() - interval '10 minutes';
  insert into private.used_account_proofs (proof, user_id, expires_at) values (p_proof, p_user_id, p_expires_at)
  on conflict (proof) do nothing;
  return exists (select 1 from private.used_account_proofs p where p.proof = p_proof and p.user_id = p_user_id);
end
$$;
revoke all on function public.use_account_proof(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.use_account_proof(uuid, text, timestamptz) to service_role;

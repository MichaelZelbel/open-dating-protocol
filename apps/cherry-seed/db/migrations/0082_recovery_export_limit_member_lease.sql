-- Release 0082, from a code review of the edge functions.
--
-- 1. The account recovery file (odp-managed, operation "export") holds the member's portable account
--    password and recovery key: permanent control of their identity. odp-managed now hands it only
--    to a sign-in from the last ten minutes that a stolen session cannot make by itself, and this
--    counts it: at most three given in any 24 hours per account. Every ask is logged with what came
--    of it: given, refused (too many today, or the sign-in too old: exactly what a stolen session
--    asks), or failed while it was being handed out (a failure does not use up one of the three).
--    The log is for the operator; members cannot read it.
-- 2. A member's rescan of the shared dating Space (odp-bind, operation "sync") took the scheduled
--    run's lease and set its one-minute pause, so households rescanning every minute could make
--    the five-minute scheduled run skip again and again. A rescan now has a lease of its own and
--    never sets the pause. Rescans and the scheduled run still never run at the same time: when
--    the scheduled run finds a rescan running, it marks itself as waiting, which keeps new rescans
--    from starting, and runs as soon as that rescan is done. finish_odp_sync stays as it is.

-- 1. Every ask for the recovery file and what came of it.
create table private.recovery_exports (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  asked_at timestamptz not null default now(),
  -- handing_out: allowed, and being handed out now (it holds its place for five minutes at most)
  outcome text not null check (outcome in
    ('handing_out', 'given', 'failed', 'refused_limit', 'refused_sign_in_too_old')),
  session_id uuid
);
alter table private.recovery_exports enable row level security;
create index recovery_exports_user_asked on private.recovery_exports (user_id, asked_at desc);

-- The id of the ask when this account may have its recovery file now: the ask holds its place
-- (handing_out) until finish_recovery_export says whether it was given. Null once three were given
-- in the last 24 hours, counting those being handed out (logged as refused_limit), and for no or an
-- unknown account. Called by odp-managed only after it has checked the sign-in.
create function public.claim_recovery_export(p_user_id uuid, p_session_id uuid default null)
returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  taken integer;
  ask bigint;
begin
  if p_user_id is null or not exists (select 1 from auth.users u where u.id = p_user_id) then
    return null;
  end if;
  -- one decision at a time per account, so two asks at once cannot both be the third
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('recovery_export:' || p_user_id::text, 0));
  select count(*) into taken from private.recovery_exports e
  where e.user_id = p_user_id and e.asked_at > now() - interval '24 hours'
    and (e.outcome = 'given' or (e.outcome = 'handing_out' and e.asked_at > now() - interval '5 minutes'));
  if taken >= 3 then
    insert into private.recovery_exports (user_id, outcome, session_id)
    values (p_user_id, 'refused_limit', p_session_id);
    return null;
  end if;
  insert into private.recovery_exports (user_id, outcome, session_id)
  values (p_user_id, 'handing_out', p_session_id)
  returning id into ask;
  return ask;
end
$$;
revoke all on function public.claim_recovery_export(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_recovery_export(uuid, uuid) to service_role;

-- Records what came of an ask being handed out. True when it was given and counts: false when the
-- ask is unknown, was already finished, or is older than its five minutes (then the file must not
-- be handed out; the ask no longer holds a place, so a fourth could have been allowed meanwhile).
create function public.finish_recovery_export(p_ask_id bigint, p_given boolean)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update private.recovery_exports
  set outcome = case when p_given then 'given' else 'failed' end
  where id = p_ask_id and outcome = 'handing_out'
    and (not p_given or asked_at > now() - interval '5 minutes');
  return found and p_given;
end
$$;
revoke all on function public.finish_recovery_export(bigint, boolean) from public, anon, authenticated;
grant execute on function public.finish_recovery_export(bigint, boolean) to service_role;

-- Logs an ask refused before it was counted. The one reason today: the sign-in is too old
-- ('sign_in_too_old'), which is exactly what a stolen session asks. An unknown account logs nothing.
create function public.log_recovery_export_refusal(p_user_id uuid, p_session_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_reason is distinct from 'sign_in_too_old' then
    raise exception 'Unknown refusal reason: %', p_reason;
  end if;
  insert into private.recovery_exports (user_id, outcome, session_id)
  select u.id, 'refused_' || p_reason, p_session_id from auth.users u where u.id = p_user_id;
end
$$;
revoke all on function public.log_recovery_export_refusal(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.log_recovery_export_refusal(uuid, uuid, text) to service_role;

-- 2. The member rescan lease and the scheduled run's waiting mark, beside the scheduled run's lease
-- in the same single row.
alter table private.odp_sync_state
  add column member_lease_until timestamptz not null default '-infinity',
  add column member_run_id uuid,
  add column scheduled_waiting_until timestamptz not null default '-infinity';

-- What the scheduled run may do now. {"run_id": <uuid>} when it may run: it holds its lease, as
-- claim_odp_sync gave it (migration 0028). {"wait": true} while a member rescan holds its lease:
-- the scheduled run is marked as waiting for 90 seconds (renewed each time it asks), no new rescan
-- starts meanwhile, and odp-bind asks again every two seconds, 45 seconds at most. Null when
-- another scheduled run holds the lease or the one-minute pause after the last one has not passed.
create function public.claim_scheduled_odp_sync() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  sync_row private.odp_sync_state;
  claimed uuid := gen_random_uuid();
begin
  select * into sync_row from private.odp_sync_state where id for update;
  if not found or sync_row.lease_until >= now()
     or (sync_row.last_completed_at is not null and sync_row.last_completed_at >= now() - interval '1 minute') then
    return null;
  end if;
  if sync_row.member_lease_until >= now() then
    update private.odp_sync_state set scheduled_waiting_until = now() + interval '90 seconds' where id;
    return pg_catalog.jsonb_build_object('wait', true);
  end if;
  update private.odp_sync_state
  set lease_until = now() + interval '2 minutes', run_id = claimed, scheduled_waiting_until = '-infinity'
  where id;
  return pg_catalog.jsonb_build_object('run_id', claimed);
end
$$;
revoke all on function public.claim_scheduled_odp_sync() from public, anon, authenticated;
grant execute on function public.claim_scheduled_odp_sync() to service_role;

-- The older name, for an odp-bind deployed before this release: the same rules (it never runs while
-- a member rescan holds its lease), the run id or null.
create or replace function public.claim_odp_sync() returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  return (public.claim_scheduled_odp_sync() ->> 'run_id')::uuid;
end
$$;
revoke all on function public.claim_odp_sync() from public, anon, authenticated;
grant execute on function public.claim_odp_sync() to service_role;

-- A run id when a member rescan may start now. Null while another rescan or the scheduled run holds
-- its lease, and while the scheduled run waits for a rescan to finish. Two minutes at most, as the
-- scheduled run's; a rescan that died lets its lease run out and the next may take it.
create function public.claim_member_odp_lease() returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  claimed uuid := gen_random_uuid();
begin
  update private.odp_sync_state set member_lease_until = now() + interval '2 minutes', member_run_id = claimed
  where id and member_lease_until < now() and lease_until < now() and scheduled_waiting_until < now();
  if found then return claimed; end if;
  return null;
end
$$;
revoke all on function public.claim_member_odp_lease() from public, anon, authenticated;
grant execute on function public.claim_member_odp_lease() to service_role;

-- A rescan gives its lease back as free at once ('-infinity', not now()): a waiting scheduled run or
-- the next rescan may start straight away, with no pause, and that holds even within one
-- transaction, where now() stands still.
create function public.finish_member_odp_lease(p_run_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update private.odp_sync_state set member_lease_until = '-infinity', member_run_id = null
  where id and member_run_id = p_run_id;
end
$$;
revoke all on function public.finish_member_odp_lease(uuid) from public, anon, authenticated;
grant execute on function public.finish_member_odp_lease(uuid) to service_role;

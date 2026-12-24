-- This file belongs to a migration (0082_recovery_export_limit_member_lease.sql). The account
-- recovery file is given at most three times in 24 hours per account, every ask is logged with what
-- came of it, and a member's rescan of the shared Space has a lease of its own: rescans and the
-- scheduled run never run at once, and rescans can neither starve the scheduled run nor pause it.

select t.user('00000000-0000-4000-8000-0000000082a1', 'export82a@test.invalid', 'Exporta', 30);
select t.user('00000000-0000-4000-8000-0000000082a2', 'export82b@test.invalid', 'Exportb', 30);

-- only the service role calls any of them
select t.ok(not has_function_privilege('authenticated', 'public.claim_recovery_export(uuid, uuid)', 'execute')
            and not has_function_privilege('authenticated', 'public.finish_recovery_export(bigint, boolean)', 'execute')
            and not has_function_privilege('authenticated', 'public.log_recovery_export_refusal(uuid, uuid, text)', 'execute'),
  'a member cannot count or log their own recovery downloads');
select t.ok(not has_function_privilege('anon', 'public.claim_recovery_export(uuid, uuid)', 'execute')
            and not has_function_privilege('anon', 'public.finish_recovery_export(bigint, boolean)', 'execute')
            and not has_function_privilege('anon', 'public.log_recovery_export_refusal(uuid, uuid, text)', 'execute'),
  'a visitor cannot either');
select t.ok(has_function_privilege('service_role', 'public.claim_recovery_export(uuid, uuid)', 'execute')
            and has_function_privilege('service_role', 'public.finish_recovery_export(bigint, boolean)', 'execute')
            and has_function_privilege('service_role', 'public.log_recovery_export_refusal(uuid, uuid, text)', 'execute'),
  'the service role counts and logs them');
select t.ok(not has_function_privilege('authenticated', 'public.claim_member_odp_lease()', 'execute')
            and not has_function_privilege('anon', 'public.claim_member_odp_lease()', 'execute')
            and not has_function_privilege('authenticated', 'public.finish_member_odp_lease(uuid)', 'execute')
            and not has_function_privilege('authenticated', 'public.claim_scheduled_odp_sync()', 'execute')
            and not has_function_privilege('anon', 'public.claim_scheduled_odp_sync()', 'execute')
            and not has_function_privilege('authenticated', 'public.claim_odp_sync()', 'execute'),
  'nobody but the service role takes or gives back a sync lease');
select t.ok(has_function_privilege('service_role', 'public.claim_member_odp_lease()', 'execute')
            and has_function_privilege('service_role', 'public.finish_member_odp_lease(uuid)', 'execute')
            and has_function_privilege('service_role', 'public.claim_scheduled_odp_sync()', 'execute')
            and has_function_privilege('service_role', 'public.claim_odp_sync()', 'execute'),
  'the service role does');
select t.ok(not has_table_privilege('authenticated', 'private.recovery_exports', 'select'),
  'members cannot read the export log');

-- an ask holds its place while it is handed out, and counts only once it was given
select set_config('t.ask1', coalesce(public.claim_recovery_export('00000000-0000-4000-8000-0000000082a1',
  '00000000-0000-4000-8000-00000000820a')::text, ''), true);
select t.ok(current_setting('t.ask1') <> '', 'the first ask may be handed out');
select t.ok((select outcome from private.recovery_exports where id = current_setting('t.ask1')::bigint) = 'handing_out'
            and (select session_id from private.recovery_exports where id = current_setting('t.ask1')::bigint)
                = '00000000-0000-4000-8000-00000000820a',
  'it is logged as being handed out, with the session that asked');
select t.ok(public.finish_recovery_export(current_setting('t.ask1')::bigint, true), 'it was given');
select t.ok((select outcome from private.recovery_exports where id = current_setting('t.ask1')::bigint) = 'given',
  'and is logged as given');
select t.ok(not public.finish_recovery_export(current_setting('t.ask1')::bigint, true),
  'an ask is finished only once');

-- a failure while handing out (the identity busy, the home changed) does not use one up
select set_config('t.ask2', public.claim_recovery_export('00000000-0000-4000-8000-0000000082a1')::text, true);
select t.ok(not public.finish_recovery_export(current_setting('t.ask2')::bigint, false), 'the second failed');
select t.ok((select outcome from private.recovery_exports where id = current_setting('t.ask2')::bigint) = 'failed',
  'and is logged as failed');
select t.ok(public.finish_recovery_export(public.claim_recovery_export('00000000-0000-4000-8000-0000000082a1'), true),
  'the next is given: that makes two');

-- one being handed out holds its place, so two asks at once cannot both be the third
select set_config('t.ask4', public.claim_recovery_export('00000000-0000-4000-8000-0000000082a1')::text, true);
select t.ok(current_setting('t.ask4') <> '', 'the third may be handed out');
select t.ok(public.claim_recovery_export('00000000-0000-4000-8000-0000000082a1') is null,
  'while it is, a fourth is refused');
-- a hand-out that never finished (the function died) holds its place for five minutes only
update private.recovery_exports set asked_at = now() - interval '6 minutes'
where id = current_setting('t.ask4')::bigint;
select t.ok(not public.finish_recovery_export(current_setting('t.ask4')::bigint, true),
  'after its five minutes it can no longer be given');
select t.ok(public.finish_recovery_export(public.claim_recovery_export('00000000-0000-4000-8000-0000000082a1'), true),
  'and no longer holds its place: the third is given');
select t.ok(public.claim_recovery_export('00000000-0000-4000-8000-0000000082a1') is null,
  'the fourth given in a day is refused');
select t.ok((select count(*) from private.recovery_exports
             where user_id = '00000000-0000-4000-8000-0000000082a1' and outcome = 'refused_limit') = 2,
  'both refusals are logged, with their reason');

-- a sign-in too old is logged as refused, with the session that asked
select public.log_recovery_export_refusal('00000000-0000-4000-8000-0000000082a1',
  '00000000-0000-4000-8000-00000000820b', 'sign_in_too_old');
select t.ok(exists (select 1 from private.recovery_exports
                    where outcome = 'refused_sign_in_too_old'
                      and session_id = '00000000-0000-4000-8000-00000000820b'),
  'an ask with a sign-in too old is logged as refused');
select t.refused($$select public.log_recovery_export_refusal('00000000-0000-4000-8000-0000000082a1', null, 'other')$$,
  'Unknown refusal reason', 'only a known reason is logged');
select public.log_recovery_export_refusal('00000000-0000-4000-8000-0000000082ff', null, 'sign_in_too_old');
select t.ok(not exists (select 1 from private.recovery_exports
                        where user_id = '00000000-0000-4000-8000-0000000082ff'),
  'an unknown account logs nothing');

select t.ok(public.claim_recovery_export('00000000-0000-4000-8000-0000000082a2') is not null,
  'another account has its own three');
update private.recovery_exports set asked_at = now() - interval '25 hours'
where user_id = '00000000-0000-4000-8000-0000000082a1';
select t.ok(public.claim_recovery_export('00000000-0000-4000-8000-0000000082a1') is not null,
  'a day later the next download may be handed out');
select t.ok(public.claim_recovery_export(null) is null, 'no account, no download');
select t.ok(public.claim_recovery_export('00000000-0000-4000-8000-0000000082ff') is null,
  'an unknown account gets no download');
delete from auth.users where id = '00000000-0000-4000-8000-0000000082a2';
select t.ok(not exists (select 1 from private.recovery_exports
                        where user_id = '00000000-0000-4000-8000-0000000082a2'),
  'a deleted account takes its log with it');

-- the sync leases (the live row is set to idle here; the whole file is rolled back)
update private.odp_sync_state
set lease_until = '-infinity', run_id = null, last_completed_at = null,
    member_lease_until = '-infinity', member_run_id = null, scheduled_waiting_until = '-infinity'
where id;
select set_config('t.member_run', coalesce(public.claim_member_odp_lease()::text, ''), true);
select t.ok(current_setting('t.member_run') <> '', 'a member rescan takes its lease');
select t.ok(public.claim_member_odp_lease() is null, 'a second rescan at the same time does not');
select t.ok(public.claim_scheduled_odp_sync() = '{"wait": true}'::jsonb,
  'the scheduled run does not start while a member rescan runs: it waits');
select t.ok(public.claim_odp_sync() is null, 'nor under its older name');
select t.ok((select run_id is null and lease_until = '-infinity' from private.odp_sync_state where id),
  'while waiting it holds no lease');
select t.ok((select scheduled_waiting_until > now() from private.odp_sync_state where id),
  'it is marked as waiting');
select public.finish_member_odp_lease(gen_random_uuid());
select t.ok((select member_run_id::text from private.odp_sync_state where id) = current_setting('t.member_run'),
  'only the rescan that holds the lease gives it back');
select public.finish_member_odp_lease(current_setting('t.member_run')::uuid);
select t.ok((select member_run_id is null and member_lease_until = '-infinity' from private.odp_sync_state where id),
  'the rescan gives it back, free at once');
select t.ok(public.claim_member_odp_lease() is null,
  'while the scheduled run waits, no new rescan starts: rescans cannot starve it');
select set_config('t.scheduled_run', coalesce(public.claim_scheduled_odp_sync() ->> 'run_id', ''), true);
select t.ok(current_setting('t.scheduled_run') <> '', 'once the rescan is done, the scheduled run takes its lease');
select t.ok((select run_id::text = current_setting('t.scheduled_run') and scheduled_waiting_until = '-infinity'
             from private.odp_sync_state where id),
  'and is no longer marked as waiting');
select t.ok(public.claim_member_odp_lease() is null,
  'no member rescan starts while the scheduled run holds its lease');
select t.ok(public.claim_scheduled_odp_sync() is null, 'nor a second scheduled run');
update private.odp_sync_state set lease_until = now() - interval '1 second', run_id = null,
  last_completed_at = now() where id;
select set_config('t.member_run', coalesce(public.claim_member_odp_lease()::text, ''), true);
select t.ok(current_setting('t.member_run') <> '', 'right after the scheduled run, a member rescan may start');
select t.ok((select last_completed_at from private.odp_sync_state where id) = now(),
  'and a rescan leaves the scheduled run''s pause alone');
select t.ok(public.claim_scheduled_odp_sync() is null
            and (select scheduled_waiting_until = '-infinity' from private.odp_sync_state where id),
  'within its pause the scheduled run neither runs nor waits');

-- a rescan that died lets its lease run out, and the next takes it
update private.odp_sync_state set member_lease_until = now() - interval '1 second' where id;
select set_config('t.member_run2', coalesce(public.claim_member_odp_lease()::text, ''), true);
select t.ok(current_setting('t.member_run2') not in ('', current_setting('t.member_run')),
  'a rescan lease that ran out can be taken again');
select public.finish_member_odp_lease(current_setting('t.member_run')::uuid);
select t.ok((select member_run_id::text from private.odp_sync_state where id) = current_setting('t.member_run2'),
  'and the rescan that died cannot give back the new one');
-- a waiting mark left by a scheduled run that gave up runs out too
update private.odp_sync_state set member_lease_until = '-infinity', member_run_id = null,
  scheduled_waiting_until = now() - interval '1 second' where id;
select t.ok(public.claim_member_odp_lease() is not null, 'a waiting mark that ran out holds no rescan back');
-- a rescan lease that ran out does not make the scheduled run wait
update private.odp_sync_state set member_lease_until = now() - interval '1 second', last_completed_at = null,
  lease_until = '-infinity' where id;
select t.ok(public.claim_scheduled_odp_sync() ? 'run_id', 'a rescan lease that ran out does not hold up the scheduled run');

-- 1. Whoever downloaded the recovery file of an account (0082) holds its password and its recovery key for
-- good, and no home takes them back: a home changes a password with a code it mails to the member or with
-- the operator's password, and the server has neither. So when such a person leaves a profile that others
-- are in, the account is not handed on (0108): it is emptied, and the profile gets a new one with its next
-- change, as when nobody can go on with it. Both callers (public.shared_account and
-- private.leave_shared_profile) ask this one function while the leaver's login is still there.
create or replace function private.account_heir(hh text, person text) returns uuid
language sql stable security definer set search_path = '' as $$
  select a.user_id from public.people p join public.accounts a on a.person_id = p.id
  where p.household_id = hh and p.joined and p.id <> person and public.backup_email(a.user_id) is not null
    and not exists (select 1 from public.odp_managed_accounts m where m.user_id = a.user_id)
    and not exists (select 1 from public.odp_connected_accounts c where c.user_id = a.user_id)
    -- a file that is being handed out at this moment counts, for the five minutes it has (0082)
    and not exists (select 1 from public.accounts leaver join private.recovery_exports e on e.user_id = leaver.user_id
      where leaver.person_id = person
        and (e.outcome = 'given' or (e.outcome = 'handing_out' and e.asked_at > now() - interval '5 minutes')))
    -- the file exists since 2026-11-17 and is written down since 2026-12-09 (0082), so nobody can say it of
    -- an older account: that one counts as if the file was given
    and not exists (select 1 from public.accounts leaver join public.odp_managed_accounts m on m.user_id = leaver.user_id
      where leaver.person_id = person and m.created_at < '2026-12-10 00:00+00')
  order by p.position, p.id limit 1
$$;
revoke all on function private.account_heir(text, text) from public, anon, authenticated;

-- 2. What an assistant changes in the words of a profile, and hiding and showing it, goes through odp-managed
-- as pictures do, which also writes it into the record in the member's account: one more operation, 'change'.
-- Otherwise the function is the one of 0056.
create or replace function public.prepare_assistant_home_operation(p_key text, p_operation text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  ac public.accounts;
  u auth.users;
begin
  if p_operation is null or not (p_operation = any (array[
    'create-profile', 'change', 'list-media', 'add-picture', 'add-video', 'remove-media',
    'reorder-media', 'change-picture-kind', 'home-settings', 'set-backup', 'download-profile'
  ])) then
    perform private.fail('bad_input', 'That profile home operation is not available.');
  end if;
  -- The first profile is made before any household or mandate can exist, so the person's own key
  -- may make it; everything else at the home needs the mandate.
  if p_operation <> 'create-profile' then
    perform private.require_may(a, 'post_listings', 'manage the profile home');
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
revoke all on function public.prepare_assistant_home_operation(text, text) from public, anon, authenticated;
-- the server calls these with the assistant's key; the other three it may call since 0056
grant execute on function public.prepare_assistant_home_operation(text, text),
  public.update_partner(text, text, jsonb, jsonb, text, text, text),
  public.update_profile(jsonb, text, text, text, text, text) to service_role;

-- Signing in with a code from the email, and the unfinished account. Someone who arrives without the
-- sign-up form (a code sent to a new address, later a Google or Discord login) gets an accounts row
-- marked unfinished: no name, age or consent is invented for it. Every member function reaches the
-- person through private.actor() or private.my_person(), so those two refuse an unfinished account
-- and no door can skip the finish step. finish_sign_up() is how an account becomes finished.

-- ---------------------------------------------------------------------------------------------
-- 1. the mark

alter table public.accounts add column finished_at timestamptz;
update public.accounts set finished_at = created_at;

alter table public.accounts
  alter column name drop not null,
  alter column age drop not null,
  alter column adult_confirmed_at drop not null,
  alter column consent_at drop not null;

-- A finished account is exactly as complete as every account was before this migration.
alter table public.accounts add constraint accounts_finished_complete check (
  finished_at is null
  or (name is not null and age is not null and adult_confirmed_at is not null and consent_at is not null));

-- ---------------------------------------------------------------------------------------------
-- 2. the details a finished account needs; the trigger and finish_sign_up() both use this

-- The plain-words problem with the details, or null when they are fine.
create function private.sign_up_problem(p_name text, p_age integer, p_adult boolean, p_consent boolean)
returns text
language sql immutable set search_path = '' as $$
  select case
    when p_name is null or p_name = '' or char_length(p_name) > 40
      then 'Tell us your first name (at most 40 characters).'
    when p_age is null or p_age < 18 then 'Cherishly is for adults: you need to be 18 or older.'
    when p_age > 120 then 'Check your age.'
    when not coalesce(p_adult, false) then 'Confirm that you are 18 or older.'
    when not coalesce(p_consent, false)
      then 'Cherishly needs your consent to store what you share about your sex life and orientation.'
  end
$$;
revoke all on function private.sign_up_problem(text, integer, boolean, boolean) from public;

-- The sign-up form sends age, adult and consent along with the name; those are checked as before.
-- Anything else (a code to a new address, a provider login) has none of them: the account starts
-- unfinished, with the provider's name if there is one.
create or replace function private.on_auth_user_created() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}');
  n text := left(private.trim(m ->> 'name'), 41);
  ag integer;
  tv text := nullif(left(private.trim(m ->> 'terms'), 20), '');
  problem text;
begin
  if not (m ? 'age' or m ? 'adult' or m ? 'consent') then
    n := nullif(left(private.trim(coalesce(m ->> 'name', m ->> 'full_name')), 40), '');
    insert into public.accounts (user_id, person_id, name) values (new.id, private.uid('p'), n);
    return new;
  end if;
  begin
    ag := (m ->> 'age')::integer;
  exception when others then
    ag := null;
  end;
  problem := private.sign_up_problem(n, ag, coalesce(m ->> 'adult', '') = 'true',
                                     coalesce(m ->> 'consent', '') = 'true');
  if problem is not null then raise exception '%', problem; end if;
  if tv !~ '^\d{4}-\d{2}-\d{2}$' then tv := null; end if;
  insert into public.accounts (user_id, person_id, name, age, adult_confirmed_at, consent_at,
                               terms_accepted_at, terms_version, finished_at)
  values (new.id, private.uid('p'), n, ag, now(), now(), case when tv is not null then now() end, tv, now());
  return new;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. finishing

create function public.finish_sign_up(
  p_name text, p_age integer, p_adult boolean, p_consent boolean, p_terms text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.accounts;
  n text := left(private.trim(p_name), 41);
  tv text := nullif(left(private.trim(p_terms), 20), '');
  problem text;
begin
  if auth.uid() is null then
    perform private.fail('not_signed_in', 'Sign in first. Your session may have ended.');
  end if;
  select * into a from public.accounts where user_id = auth.uid() for update;
  if a.user_id is null then
    perform private.fail('not_signed_in', 'Sign in first. Your session may have ended.');
  end if;
  if a.finished_at is not null then return jsonb_build_object('ok', true); end if;
  problem := private.sign_up_problem(n, p_age, p_adult, p_consent);
  if problem is not null then perform private.fail('bad_input', problem); end if;
  if tv !~ '^\d{4}-\d{2}-\d{2}$' then tv := null; end if;
  update public.accounts
  set name = n, age = p_age, adult_confirmed_at = now(), consent_at = now(),
      terms_accepted_at = case when tv is not null then now() end, terms_version = tv,
      finished_at = now()
  where user_id = a.user_id;
  return jsonb_build_object('ok', true);
end
$$;
revoke all on function public.finish_sign_up(text, integer, boolean, boolean, text) from public, anon;
grant execute on function public.finish_sign_up(text, integer, boolean, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. the two ways to know who is asking refuse an unfinished account

create or replace function private.actor(p_key text) returns private.actor
language plpgsql stable security definer set search_path = '' as $$
declare
  a private.actor;
begin
  if p_key is not null and p_key <> '' then
    if char_length(p_key) > 200 then
      perform private.fail('bad_key', 'This assistant address does not work (any more). Make a new one on Your porch in the app.');
    end if;
    select ac.person_id, 'assistant', ac.user_id into a
    from public.assistant_keys k join public.accounts ac on ac.user_id = k.user_id
    where k.key_hash = private.key_hash(p_key) and ac.finished_at is not null;
    if a.person_id is null then
      perform private.fail('bad_key', 'This assistant address does not work (any more). Make a new one on Your porch in the app.');
    end if;
    return a;
  end if;
  select ac.person_id, 'person', ac.user_id into a
  from public.accounts ac where ac.user_id = auth.uid();
  if a.person_id is null then
    perform private.fail('not_signed_in', 'Sign in first. Your session may have ended.');
  end if;
  if not exists (select 1 from public.accounts ac where ac.user_id = a.user_id and ac.finished_at is not null) then
    perform private.fail('unfinished', 'Finish signing up first.');
  end if;
  return a;
end
$$;

create or replace function private.my_person() returns text
language sql stable security definer set search_path = '' as $$
  select a.person_id from public.accounts a where a.user_id = auth.uid() and a.finished_at is not null
$$;

create or replace function public.assistant_key_ok(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_key is not null and char_length(p_key) <= 200
     and exists (select 1 from public.assistant_keys k
                 join public.accounts a on a.user_id = k.user_id
                 where k.key_hash = private.key_hash(p_key) and a.finished_at is not null)
$$;

-- The one function an unfinished account may call: the app asks it who is signed in and whether
-- that person still has to finish. An unfinished account has no profile, so the household, the
-- unread count and the held notice come out empty by themselves.
create or replace function public.my_account() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'person_id', a.person_id, 'name', coalesce(a.name, ''), 'email', u.email, 'age', coalesce(a.age, 0),
    'finished', a.finished_at is not null,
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

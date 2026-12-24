-- 0.5.5: the date of birth instead of "Your age (18 or older)". A label that names the limit
-- teaches a younger person which number to type, so the sign-up forms now ask a neutral date of
-- birth (the FTC's guidance on age screens) and the database checks it again here, never trusting
-- the browser: under 18 is refused from the date itself. The date is kept on the account, and the
-- age every reader already uses (accounts.age, and people.age for the account's own person) is kept
-- in step with birthdays by private.refresh_birthday_ages(), run every night by a pg_cron job made
-- by hand at release (schedules are never made in a migration):
--
--   select cron.schedule('cherishly-birthday-ages', '7 0 * * *', 'select private.refresh_birthday_ages()');
--
-- Accounts without a date of birth (made before 0.5.5, or through the age path below) keep their
-- age as it is. Partners without a login of their own keep an optional age, as before.
--
-- Backward compatible on purpose: the site that is live when this is applied still sends an age
-- (sign-up metadata `age`, finish_sign_up(p_age ...)), and it keeps working until the new site is
-- published. A later migration takes the age path away.

alter table public.accounts add column birth_date date;
alter table public.accounts add constraint accounts_birth_date_sane check (birth_date >= date '1900-01-01');

-- Full years from the birth date to the day (the day itself counts as the birthday).
create function private.age_on(p_birth date, p_day date) returns integer
language sql immutable set search_path = '' as $$
  select extract(year from age(p_day, p_birth))::integer
$$;
revoke all on function private.age_on(date, date) from public;

-- The plain-words problem with a date of birth, or null when it is an adult's. "Today" is the
-- date on the earliest side of the world (UTC+14), so someone whose 18th birthday is today where
-- they live is never refused here after the browser let them through.
create function private.birth_date_problem(p_birth date) returns text
language sql stable set search_path = '' as $$
  select case
    when p_birth is null then 'Enter your date of birth.'
    when p_birth > (now() at time zone 'Pacific/Kiritimati')::date
      or private.age_on(p_birth, current_date) > 120 then 'Check your date of birth.'
    when private.age_on(p_birth, (now() at time zone 'Pacific/Kiritimati')::date) < 18
      then 'Sorry, Cherishly is only for adults.'
  end
$$;
revoke all on function private.birth_date_problem(date) from public;

-- A date of birth as the sign-up form sends it ("YYYY-MM-DD"), or null for anything else.
create function private.birth_date_from(p_text text) returns date
language plpgsql immutable set search_path = '' as $$
begin
  if p_text is null or p_text !~ '^\d{4}-\d{2}-\d{2}$' then return null; end if;
  return p_text::date;
exception when others then
  return null;
end
$$;
revoke all on function private.birth_date_from(text) from public;

-- ---------------------------------------------------------------------------------------------
-- The sign-up form's account: a date of birth (0.5.5), or the age the site before it sends.

create or replace function private.on_auth_user_created() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}');
  n text := left(private.trim(m ->> 'name'), 41);
  ag integer;
  bd date;
  tv text := nullif(left(private.trim(m ->> 'terms'), 20), '');
  problem text;
begin
  if not (m ? 'age' or m ? 'adult' or m ? 'consent' or m ? 'birth_date') then
    n := nullif(left(private.trim(coalesce(m ->> 'name', m ->> 'full_name')), 40), '');
    insert into public.accounts (user_id, person_id, name) values (new.id, private.uid('p'), n);
    return new;
  end if;
  if m ? 'birth_date' then
    -- 0.5.5: the date decides, whatever else the metadata says; an adult's date is the confirmation
    bd := private.birth_date_from(m ->> 'birth_date');
    problem := case when bd is null then 'Check your date of birth.' else private.birth_date_problem(bd) end;
    if problem is not null then raise exception '%', problem; end if;
    ag := private.age_on(bd, current_date);
    problem := private.sign_up_problem(n, greatest(ag, 18), true, coalesce(m ->> 'consent', '') = 'true');
  else
    -- the site before 0.5.5, until it is published again
    begin
      ag := (m ->> 'age')::integer;
    exception when others then
      ag := null;
    end;
    problem := private.sign_up_problem(n, ag, coalesce(m ->> 'adult', '') = 'true',
                                       coalesce(m ->> 'consent', '') = 'true');
  end if;
  if problem is not null then raise exception '%', problem; end if;
  if tv !~ '^\d{4}-\d{2}-\d{2}$' then tv := null; end if;
  insert into public.accounts (user_id, person_id, name, age, birth_date, adult_confirmed_at, consent_at,
                               terms_accepted_at, terms_version, finished_at)
  values (new.id, private.uid('p'), n, greatest(ag, 18), bd, now(), now(),
          case when tv is not null then now() end, tv, now());
  return new;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- The finish step after a code sign-in (/welcome), with a date of birth. The age version stays for
-- the site before 0.5.5; PostgREST tells the two apart by their argument names.

create function public.finish_sign_up(p_name text, p_birth_date date, p_consent boolean, p_terms text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.accounts;
  n text := left(private.trim(p_name), 41);
  tv text := nullif(left(private.trim(p_terms), 20), '');
  ag integer;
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
  problem := private.birth_date_problem(p_birth_date);
  if problem is not null then perform private.fail('bad_input', problem); end if;
  -- under 18 cannot reach this line; greatest() covers the day UTC is still on the 17th birthday's eve
  ag := greatest(private.age_on(p_birth_date, current_date), 18);
  problem := private.sign_up_problem(n, ag, true, p_consent);
  if problem is not null then perform private.fail('bad_input', problem); end if;
  -- an account never finishes without a record of which terms it accepted
  if tv is null or tv !~ '^\d{4}-\d{2}-\d{2}$' then
    perform private.fail('bad_input', 'Accept the terms of use to finish signing up.');
  end if;
  update public.accounts
  set name = n, age = ag, birth_date = p_birth_date, adult_confirmed_at = now(), consent_at = now(),
      terms_accepted_at = now(), terms_version = tv, finished_at = now()
  where user_id = a.user_id;
  return jsonb_build_object('ok', true);
end
$$;
revoke all on function public.finish_sign_up(text, date, boolean, text) from public, anon;
grant execute on function public.finish_sign_up(text, date, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The account's own person on a profile always shows the account's age once a date of birth is
-- kept, whoever writes the row: odp-bind re-reads every profile from its Open Dating space every
-- half hour and writes the record's age back, and that record only learns a birthday when the
-- member saves the profile again. People without an account of their own (partners, profiles read
-- from another home) are left alone.

create function private.person_age_from_account() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v integer;
begin
  select a.age into v from public.accounts a where a.person_id = new.id and a.birth_date is not null;
  if v is not null then new.age := v; end if;
  return new;
end
$$;
revoke all on function private.person_age_from_account() from public, anon, authenticated;
create trigger people_age_from_account before insert or update of age on public.people
  for each row execute function private.person_age_from_account();

-- ---------------------------------------------------------------------------------------------
-- Birthdays: the age of every account with a date of birth, and of its own person on a profile.
-- Returns how many accounts changed. Nothing else reads or changes: the profile check (people's
-- words, not ages) is not queued by it. An age the table cannot hold (past 120) is left as it is,
-- so one very old date never stops the round for everyone.

create function private.refresh_birthday_ages() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  changed integer;
begin
  update public.accounts a set age = private.age_on(a.birth_date, current_date)
  where a.birth_date is not null and a.age is distinct from private.age_on(a.birth_date, current_date)
    and private.age_on(a.birth_date, current_date) between 18 and 120;
  get diagnostics changed = row_count;
  update public.people p set age = a.age
  from public.accounts a
  where a.birth_date is not null and p.id = a.person_id and p.age is distinct from a.age;
  return changed;
end
$$;
revoke all on function private.refresh_birthday_ages() from public, anon, authenticated;

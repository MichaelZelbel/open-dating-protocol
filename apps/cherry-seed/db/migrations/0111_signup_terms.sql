-- Both account creation paths require a terms version before finishing a sign-up.
-- Code sign-ins without sign-up metadata still start unfinished, as before.

create function private.terms_version_of(p_version text) returns text
language sql stable set search_path = '' as $$
  select case when v ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and pg_input_is_valid(v, 'pg_catalog.date')
              then v end
  from (select private.trim(p_version) as v) as input
$$;
revoke all on function private.terms_version_of(text) from public, anon, authenticated;

create or replace function private.on_auth_user_created() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}');
  n text := left(private.trim(m ->> 'name'), 41);
  ag integer;
  bd date;
  tv text := private.terms_version_of(m ->> 'terms');
  problem text;
begin
  if not (m ? 'age' or m ? 'adult' or m ? 'consent' or m ? 'birth_date') then
    n := nullif(left(private.trim(coalesce(m ->> 'name', m ->> 'full_name')), 40), '');
    insert into public.accounts (user_id, person_id, name) values (new.id, private.uid('p'), n);
    return new;
  end if;
  -- the date decides, whatever else the metadata says; an adult's date is the confirmation. A
  -- sign-up without a date (an age number, a tick) is refused: there is no other way to say adult.
  bd := private.birth_date_from(m ->> 'birth_date');
  problem := case when m ->> 'birth_date' is null then private.birth_date_problem(null)
                  when bd is null then 'Check your date of birth.'
                  else private.birth_date_problem(bd) end;
  if problem is not null then raise exception '%', problem; end if;
  ag := private.age_on(bd, current_date);
  problem := private.sign_up_problem(n, greatest(ag, 18), true, coalesce(m ->> 'consent', '') = 'true');
  if problem is not null then raise exception '%', problem; end if;
  if tv is null then raise exception 'Accept the terms of use to finish signing up.'; end if;
  insert into public.accounts (user_id, person_id, name, age, birth_date, adult_confirmed_at, consent_at,
                               terms_accepted_at, terms_version, finished_at)
  values (new.id, private.uid('p'), n, greatest(ag, 18), bd, now(), now(), now(), tv, now());
  return new;
end
$$;

create or replace function public.finish_sign_up(p_name text, p_birth_date date, p_consent boolean, p_terms text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.accounts;
  n text := left(private.trim(p_name), 41);
  tv text := private.terms_version_of(p_terms);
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
  if tv is null then
    perform private.fail('bad_input', 'Accept the terms of use to finish signing up.');
  end if;
  update public.accounts
  set name = n, age = ag, birth_date = p_birth_date, adult_confirmed_at = now(), consent_at = now(),
      terms_accepted_at = now(), terms_version = tv, finished_at = now()
  where user_id = a.user_id;
  return jsonb_build_object('ok', true);
end
$$;

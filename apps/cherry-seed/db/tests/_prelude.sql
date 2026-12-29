-- Put in front of every test file by `node scripts/db.mjs test`. Everything here, the test users
-- included, is rolled back at the end of each file.
--
-- To act as someone:   select t.as_user('<uuid>'); set local role authenticated;
-- As a visitor:        select t.as_anon(); set local role anon;
-- Back to the owner:   reset role;

create schema t;
grant usage on schema t to anon, authenticated;

create function t.ok(cond boolean, what text) returns void
language plpgsql as $$
begin
  if cond is not true then raise exception 'FAIL: %', what; end if;
end
$$;

-- The statement must be refused, with this code (the hint of a protocol refusal) or this text.
create function t.refused(stmt text, code text, what text) returns void
language plpgsql as $$
declare
  h text;
  m text;
begin
  begin
    execute stmt;
  exception when others then
    get stacked diagnostics h = pg_exception_hint, m = message_text;
    if code is not null and coalesce(h, '') <> code and position(code in m) = 0 then
      raise exception 'FAIL: % (refused with "%" / "%", expected "%")', what, h, m, code;
    end if;
    return;
  end;
  raise exception 'FAIL: % (it was not refused)', what;
end
$$;

-- A confirmed test user, with the metadata the sign-up form sends. The trigger makes the account.
-- The sign-up sends a date of birth (0102 took the age number away). The age number is all the tests
-- below this line care about, so the test user keeps the date out of its row: its age is the number
-- given, as it was for every test written before 0.5.5. 48_birth_date.sql and 60_closed_no_age_number.sql
-- test the date itself (t.born, or an insert into auth.users).
create function t.user(id uuid, email text, name text, age integer default 30) returns void
language plpgsql as $$
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          email_confirmed_at, raw_user_meta_data, raw_app_meta_data,
                          created_at, updated_at)
  values (id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', email, '',
          now(), jsonb_build_object('name', name, 'consent', true, 'terms', '2026-11-23', 'birth_date',
                 to_char(current_date - make_interval(years => age) - interval '2 days', 'YYYY-MM-DD')),
          '{"provider":"email","providers":["email"]}', now(), now());
  update public.accounts set birth_date = null where user_id = id;
end
$$;

create function t.as_user(id uuid) returns void
language sql as $$
  select set_config('request.jwt.claims',
                    json_build_object('sub', id, 'role', 'authenticated')::text, true)
$$;

create function t.as_anon() returns void
language sql as $$
  select set_config('request.jwt.claims', '{"role":"anon"}', true)
$$;

create function t.person(id uuid) returns text
language sql security definer as $$
  select person_id from public.accounts where user_id = id
$$;

-- A listing input as the wizard sends it.
create function t.listing(meet text[], open_to text[], places text[], headline text) returns jsonb
language sql immutable as $$
  select jsonb_build_object('meet', meet, 'open_to', open_to, 'where', places, 'headline', headline)
$$;

grant execute on all functions in schema t to anon, authenticated;

-- Who was here before the test began. A real database is never empty: the tests count and change only the
-- rows of their own people ("household_id not in (select id from t.before)"), never a stranger's.
create table t.before as select id as hh from public.households;
grant select on t.before to anon, authenticated, service_role;

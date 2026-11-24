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
create function t.user(id uuid, email text, name text, age integer default 30) returns void
language sql as $$
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          email_confirmed_at, raw_user_meta_data, raw_app_meta_data,
                          created_at, updated_at)
  values (id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', email, '',
          now(), jsonb_build_object('name', name, 'age', age, 'adult', true, 'consent', true),
          '{"provider":"email","providers":["email"]}', now(), now())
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

-- A light input as the wizard sends it.
create function t.light(meet text[], open_to text[], places text[], headline text) returns jsonb
language sql immutable as $$
  select jsonb_build_object('meet', meet, 'open_to', open_to, 'where', places, 'headline', headline)
$$;

grant execute on all functions in schema t to anon, authenticated;

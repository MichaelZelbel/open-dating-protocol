-- Small honest fixes: the say-yes switch starts off, and an account cannot finish sign-up without
-- a terms version.

-- a new account that saves a mandate without naming say_yes gets it off
select t.user('00000000-0000-4000-8000-000000000f21', 'ana39@test.invalid', 'Ana', 30);
select t.as_user('00000000-0000-4000-8000-000000000f21');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Ana looks for men'));
select public.set_mandate('{"browse":true,"answer_likes":true}', 10);
reset role;

do $$
begin
  if (private.mandate_of(t.person('00000000-0000-4000-8000-000000000f21')) -> 'may' ->> 'say_yes')::boolean then
    raise exception 'FAIL: the say-yes switch should start off';
  end if;
  if (private.mandate_of('nobody') -> 'may' ->> 'say_yes')::boolean then
    raise exception 'FAIL: no saved choice should read as off';
  end if;
end $$;

-- an unfinished account (as after a code sign-in) cannot finish without terms
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
                        raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values ('00000000-0000-4000-8000-000000000f22', '00000000-0000-0000-0000-000000000000',
        'authenticated', 'authenticated', 'bo39@test.invalid', '', now(), '{}',
        '{"provider":"email","providers":["email"]}', now(), now());
select t.as_user('00000000-0000-4000-8000-000000000f22');
set local role authenticated;
select t.refused($$select public.finish_sign_up('Bo', date '1990-01-01', true, '')$$, 'bad_input', 'Accept the terms');
select t.refused($$select public.finish_sign_up('Bo', date '1990-01-01', true, 'last week')$$, 'bad_input', 'Accept the terms');
select public.finish_sign_up('Bo', date '1990-01-01', true, '2026-01-01');
reset role;
do $$
begin
  if (select terms_version from public.accounts where user_id = '00000000-0000-4000-8000-000000000f22') is distinct from '2026-01-01' then
    raise exception 'FAIL: the terms version should be recorded';
  end if;
end $$;

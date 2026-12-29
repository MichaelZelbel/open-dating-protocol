-- Every new finished account records acceptance of a valid terms version.
create function t.signup_with_terms(id uuid, email text, terms text) returns void
language sql as $$
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          email_confirmed_at, raw_user_meta_data, raw_app_meta_data,
                          created_at, updated_at)
  values (id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', email, '',
          now(), jsonb_strip_nulls(jsonb_build_object('name', 'Sam', 'consent', true, 'terms', terms,
                 'birth_date', to_char(current_date - interval '30 years', 'YYYY-MM-DD'))),
          '{"provider":"email","providers":["email"]}', now(), now())
$$;

select t.refused($q$select t.signup_with_terms('00000000-0000-4000-8000-000000006801', 'terms-signup@test.invalid', null)$q$,
                 'Accept the terms of use', 'email sign-up requires a terms version');
select t.refused($q$select t.signup_with_terms('00000000-0000-4000-8000-000000006801', 'terms-signup@test.invalid', '2026-02-30')$q$,
                 'Accept the terms of use', 'email sign-up requires a calendar date');
select t.signup_with_terms('00000000-0000-4000-8000-000000006801', 'terms-signup@test.invalid', '2026-12-24');
select t.ok((select finished_at is not null and terms_accepted_at is not null and terms_version = '2026-12-24'
             from public.accounts where user_id = '00000000-0000-4000-8000-000000006801'),
            'email sign-up keeps the accepted version and time');

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
                        raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values ('00000000-0000-4000-8000-000000006802', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'terms-code@test.invalid', '', now(), '{}', '{}', now(), now());
select t.ok((select finished_at is null and terms_accepted_at is null and terms_version is null
             from public.accounts where user_id = '00000000-0000-4000-8000-000000006802'),
            'code sign-in still starts an unfinished account');
select t.as_user('00000000-0000-4000-8000-000000006802');
set local role authenticated;
select t.refused($q$select public.finish_sign_up('Sam', (current_date - interval '30 years')::date, true, '2026-02-30')$q$,
                 'Accept the terms of use', 'finishing after code sign-in uses the same validation');
select public.finish_sign_up('Sam', (current_date - interval '30 years')::date, true, '2026-11-23');
reset role;
select t.ok((select finished_at is not null and terms_accepted_at is not null and terms_version = '2026-11-23'
             from public.accounts where user_id = '00000000-0000-4000-8000-000000006802'),
            'finishing after code sign-in keeps the accepted version and time');

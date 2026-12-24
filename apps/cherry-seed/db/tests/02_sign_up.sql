-- Every login is an adult who gave explicit consent, however the sign-up was sent.

select t.refused($$select t.user('00000000-0000-4000-8000-0000000000c1', 'young@test.invalid', 'Young', 17)$$,
                 'only for adults', 'under 18 is refused');
select t.refused($$insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
                   values ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-0000-0000-000000000000',
                           'authenticated', 'authenticated', 'noconsent@test.invalid',
                           '{"name":"No","birth_date":"1990-01-01"}', now(), now())$$,
                 'consent', 'no consent, no account');
select t.refused($$insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
                   values ('00000000-0000-4000-8000-0000000000c3', '00000000-0000-0000-0000-000000000000',
                           'authenticated', 'authenticated', 'noname@test.invalid',
                           '{"birth_date":"1990-01-01","consent":true}', now(), now())$$,
                 'first name', 'a first name is needed');

select t.user('00000000-0000-4000-8000-0000000000a1', 'anna@test.invalid', 'Anna', 29);
select t.ok((select age from public.accounts where user_id = '00000000-0000-4000-8000-0000000000a1') = 29,
            'a valid sign-up makes the account');
select t.ok((select consent_at is not null from public.accounts where user_id = '00000000-0000-4000-8000-0000000000a1'),
            'with the time of consent');

select t.user('00000000-0000-4000-8000-0000000000e1', 'eve@test.invalid', 'Eve');
select t.as_user('00000000-0000-4000-8000-0000000000e1');
set local role authenticated;
select t.ok((select count(*) from public.accounts) = 1, 'a person reads only their own account');
select t.ok((public.my_account() ->> 'email') = 'eve@test.invalid', 'my_account is the signed-in person');
select t.ok((public.my_account() ->> 'household_id') is null, 'no account yet');
reset role;

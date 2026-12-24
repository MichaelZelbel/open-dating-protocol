-- Messages a person can see name the site Cherishly, never its old name (migration 0008).

select t.refused($$select t.user('00000000-0000-4000-8000-0000000000d1', 'teen@test.invalid', 'Teen', 16)$$,
                 'Cherishly is only for adults', 'the age refusal says Cherishly');
select t.refused($$insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
                   values ('00000000-0000-4000-8000-0000000000d2', '00000000-0000-0000-0000-000000000000',
                           'authenticated', 'authenticated', 'noconsent2@test.invalid',
                           '{"name":"No","birth_date":"1990-01-01"}', now(), now())$$,
                 'Cherishly needs your consent', 'the consent refusal says Cherishly');

select t.user('00000000-0000-4000-8000-0000000000d3', 'vera@test.invalid', 'Vera');
select t.as_user('00000000-0000-4000-8000-0000000000d3');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.listing(array['women'], array['talk_flirt'], array['vrchat'], 'Vera in VR'));
select t.refused($q$select public.verify_person()$q$, 'which Cherishly does not have yet',
                 'the verification refusal says Cherishly');
reset role;

select t.ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
    and p.prosrc ~ 'Porchlight'
), 'no function in public or private still says Porchlight');

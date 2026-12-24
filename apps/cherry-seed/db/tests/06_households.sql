-- Households: a refused listing leaves no half-made account; whoever runs the account fills in the
-- partners; delete account removes the person and their login; the household carries on with
-- whoever is signed in, its listings off, and goes when nobody is.

select t.user('00000000-0000-4000-8000-0000000000b1', 'ben@test.invalid', 'Ben', 35);
select t.user('00000000-0000-4000-8000-0000000000b2', 'bea@test.invalid', 'Bea', 33);

select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
-- "dating" is a single's choice, not a couple's: refused, and the couple is not made either
select t.refused($q$select public.finish_wizard('{"kind":"couple","me":{"gender":"man"},"partners":[{"name":"Bea","gender":"woman"}]}', t.listing(array['women'], array['dating'], array['vrchat'], 'Hello there'))$q$,
                 'bad_input', 'a listing that does not fit the household is refused');
select t.ok((public.my_account() ->> 'household_id') is null, 'and leaves no half-made household');
select t.refused($q$select public.finish_wizard('{"kind":"couple","me":{"gender":"man"},"partners":[]}', t.listing(array['women'], array['social'], array['vrchat'], 'Hello there'))$q$,
                 'bad_input', 'a couple needs a partner');
select public.finish_wizard(
  '{"kind":"couple","me":{"gender":"man"},"partners":[{"name":"Bea","gender":"woman"}]}',
  t.listing(array['women'], array['social'], array['vrchat'], 'Hello there'));
-- with a profile already, the wizard makes no second one: one account, one profile
select t.refused($q$select public.finish_wizard('{"kind":"single","me":{"gender":"man"},"partners":[]}', t.listing(array['women'], array['social'], array['vrchat'], 'Again'))$q$,
                 'has_profile', 'an account has one profile');
select t.ok((select count(*) from public.households h
             where exists (select 1 from public.people p where p.household_id = h.id
                           and p.id = t.person('00000000-0000-4000-8000-0000000000b1'))) = 1,
            'no second household');
select t.ok((select kind from public.households where id = public.my_account() ->> 'household_id') = 'couple',
            'the couple stays a couple');
select set_config('t.hh', public.my_account() ->> 'household_id', false);
select t.ok((select count(*) from public.listings where household_id = current_setting('t.hh')) = 1,
            'and the account keeps its one profile');
select set_config('t.bea0', (select id from public.people where name = 'Bea'
  and household_id = public.my_account() ->> 'household_id'), false);
select public.update_partner(current_setting('t.bea0'), p_age => '34');
select t.ok((select age from public.people where id = current_setting('t.bea0')) = 34, 'Ben fills in Bea''s age');
select t.refused($q$select public.update_partner(current_setting('t.bea0'), p_age => '17')$q$, 'bad_input',
                 'partners are 18 or older too');
select t.refused($q$select public.update_partner('p_kit', 'Kit')$q$, 'not_found', 'only people on your own account');
select public.update_profile(p_about => 'Two people who like VR.', p_home_base => 'Cologne');
select t.ok((select about from public.households where id = public.my_account() ->> 'household_id') = 'Two people who like VR.',
            'the account writes the household''s words');
select set_config('t.token', public.my_invites() -> 0 ->> 'token', false);
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000b2');
set local role authenticated;
select public.accept_invite(current_setting('t.token'));
select set_config('t.bea', public.my_account() ->> 'person_id', false);
select t.ok((public.my_account() ->> 'household_id') = current_setting('t.hh'), 'Bea joins with her own login');
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select t.refused($q$select public.update_partner(current_setting('t.bea'), 'Beatrix')$q$, 'has_login',
                 'a partner with a login changes their own details');
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000b2');
set local role authenticated;
select public.delete_my_account();
reset role;

select t.ok(not exists (select 1 from auth.users where id = '00000000-0000-4000-8000-0000000000b2'),
            'the login is gone');
select t.ok(not exists (select 1 from public.accounts where user_id = '00000000-0000-4000-8000-0000000000b2'),
            'and the account');
select t.ok(not exists (select 1 from public.people where id = current_setting('t.bea')), 'and the person');

select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select t.ok((select kind from public.households where id = public.my_account() ->> 'household_id') = 'single',
            'the couple carries on as a single');
select t.ok((select status from public.listings where headline = 'Hello there'
             and household_id = public.my_account() ->> 'household_id') = 'off',
            'its listings go off');
select t.ok((select display_name from public.households where id = public.my_account() ->> 'household_id') = 'Ben',
            'and its name follows the people left');
select public.delete_my_account();
reset role;

select t.ok(not exists (select 1 from public.households where id = current_setting('t.hh')),
            'an empty household is removed');
select t.ok(not exists (select 1 from public.listings where household_id = current_setting('t.hh')),
            'with its listings');

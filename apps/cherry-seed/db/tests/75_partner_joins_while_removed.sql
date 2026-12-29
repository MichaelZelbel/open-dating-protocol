-- 0116: a partner who accepts the invite at the moment somebody changes who is in the profile is not deleted.
-- Two sessions are needed to see that happen; what one session can see is the reason it cannot: the change
-- holds the rows of every invite and every person of the profile before it decides who goes. (xmax is the
-- transaction that last locked a row. The change runs in one of its own here, a savepoint, so a row it held
-- says so, and a row it only read keeps the old number.)

select t.user('00000000-0000-4000-8000-000000075a01', 'ola.75@test.invalid', 'Ola', 29);
select t.user('00000000-0000-4000-8000-000000075b02', 'pim.75@test.invalid', 'Pim', 30);

select t.as_user('00000000-0000-4000-8000-000000075a01');
set local role authenticated;
select set_config('t.l', public.finish_wizard(
  '{"kind":"group","me":{"genders":["Woman"]},"partners":[{"name":"Pim","genders":["Man"]},{"name":"Quinn","genders":["Woman"]}]}',
  t.listing(array['men'], array['friendship'], array['vrchat'], 'Ola75 and two more')) ->> 'id', false);
select set_config('t.token', (select i ->> 'token' from jsonb_array_elements(public.my_invites()) i where i ->> 'name' = 'Pim'), false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000075b02');
set local role authenticated;
select public.accept_invite(current_setting('t.token'));
reset role;
select set_config('t.hh', household_id, false) from public.listings where id = current_setting('t.l');

-- Pim has joined, Quinn's invite is open
select set_config('t.pim', (select xmax::text from public.people where household_id = current_setting('t.hh') and name = 'Pim'), false);
select set_config('t.invite', (select xmax::text from public.invites where household_id = current_setting('t.hh')), false);
savepoint the_change;

select t.as_user('00000000-0000-4000-8000-000000075a01');
set local role authenticated;
select set_config('t.partners', (select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'genders', p.genders))::text
  from public.people p where p.household_id = current_setting('t.hh') and p.name <> 'Ola'), false);
select public.finish_wizard(jsonb_build_object('kind', 'group', 'partners', current_setting('t.partners')::jsonb),
  t.listing(array['men'], array['friendship'], array['vrchat'], 'Ola75 again'), current_setting('t.l'));
reset role;
select t.ok((select xmax::text <> current_setting('t.pim') from public.people where household_id = current_setting('t.hh') and name = 'Pim'),
            'a change of who is in the profile holds everybody in it, also those it leaves as they are');
select t.ok((select xmax::text <> current_setting('t.invite') from public.invites where household_id = current_setting('t.hh')),
            'and the open invites, so nobody accepts one meanwhile');

-- and somebody who has joined is not taken out by it
select t.as_user('00000000-0000-4000-8000-000000075a01');
set local role authenticated;
select t.refused($q$select public.finish_wizard('{"kind":"single","partners":[]}',
  t.listing(array['men'], array['friendship'], array['vrchat'], 'Ola75 alone'), current_setting('t.l'))$q$,
  'has_login', 'Pim has a login of his own');
reset role;
select t.ok((select count(*) from public.people where household_id = current_setting('t.hh')) = 3, 'all three are still here');

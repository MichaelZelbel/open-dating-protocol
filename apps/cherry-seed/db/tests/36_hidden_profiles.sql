-- Hidden profiles stay hidden (0.3.0): another household's listing reaches a viewer, through the
-- app's read, the assistant's read and the table itself, only while Browse would show it. A like
-- keeps its household (likes and chats still read) but not a listing that stopped fitting.

select t.user('00000000-0000-4000-8000-000000000e01', 'ann36@test.invalid', 'Ann', 30);
select t.user('00000000-0000-4000-8000-000000000e02', 'bob36@test.invalid', 'Bob', 33);
select t.user('00000000-0000-4000-8000-000000000e03', 'cat36@test.invalid', 'Cat', 33);

select t.as_user('00000000-0000-4000-8000-000000000e01');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Ann looks for men'));
select set_config('t.ann', public.my_account() ->> 'household_id', false);
select set_config('t.key', public.rotate_assistant_key(), false);
select public.set_mandate('{"browse":true}', 10);
reset role;
select t.as_user('00000000-0000-4000-8000-000000000e02');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Woman'], array['dating'], array['vrchat'], 'Bob looks for women'));
select set_config('t.bob', public.my_account() ->> 'household_id', false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000000e03');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Cat looks for men'));
select set_config('t.cat', public.my_account() ->> 'household_id', false);
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction

-- what Ann is handed: from the app's read, from the assistant's read, and from the tables
create function t.ann_listings() returns text[] language sql as $$
  select coalesce(array_agg(l ->> 'headline'), '{}')
  from jsonb_array_elements(public.browse_view() -> 'state' -> 'listings') l
$$;
create function t.ann_households() returns text[] language sql as $$
  select coalesce(array_agg(h ->> 'display_name'), '{}')
  from jsonb_array_elements(public.browse_view() -> 'state' -> 'households') h
$$;
create function t.ann_door_listings() returns text[] language sql as $$
  select coalesce(array_agg(l ->> 'headline'), '{}')
  from jsonb_array_elements(public.assistant_view(current_setting('t.key')) -> 'state' -> 'listings') l
$$;
grant execute on all functions in schema t to anon, authenticated;

select t.as_user('00000000-0000-4000-8000-000000000e01');
set local role authenticated;
select t.ok('Bob looks for women' = any (t.ann_listings()), 'a profile that fits both ways reaches the app');
select t.ok(not 'Cat looks for men' = any (t.ann_listings()), 'a profile for someone else never reaches the app');
select t.ok(not 'Cat' = any (t.ann_households()), 'nor does its household or its people');
select t.ok(not exists (select 1 from public.people where household_id = current_setting('t.cat')), 'nor the table of people');
select t.ok(not exists (select 1 from public.listings where headline = 'Cat looks for men'),
            'the profile cannot be opened by its id: the table answers as if it did not exist');
select t.ok(exists (select 1 from public.listings where headline = 'Bob looks for women'), 'the matching one can');
reset role;
select t.as_anon();
set local role anon;
select t.ok('Bob looks for women' = any (t.ann_door_listings()), 'the assistant door hands over the same matching profile');
select t.ok(not 'Cat looks for men' = any (t.ann_door_listings()), 'and not the hidden one');
reset role;

-- a like keeps Bob's household and the like, but not his listing once it stops fitting
select t.as_user('00000000-0000-4000-8000-000000000e01');
set local role authenticated;
select public.send_like((select id from public.listings where headline = 'Bob looks for women'),
  'Your words in VRChat sound lovely and I would like to say hello.');
reset role;
select t.as_user('00000000-0000-4000-8000-000000000e02');
set local role authenticated;
select public.edit_listing((select id from public.listings where headline = 'Bob looks for women'),
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Bob looks for men now'));
reset role;
delete from private.profile_checks;

select t.as_user('00000000-0000-4000-8000-000000000e01');
set local role authenticated;
select t.ok(not 'Bob looks for men now' = any (t.ann_listings()), 'a profile that stopped welcoming the viewer is no longer handed over, even after a like');
select t.ok('Bob' = any (t.ann_households()), 'but the like still has its household');
select t.ok(exists (select 1 from jsonb_array_elements(public.browse_view() -> 'state' -> 'likes') k
                    where k ->> 'to_household_id' = current_setting('t.bob')), 'and the like itself');
select t.ok(not exists (select 1 from public.listings where headline = 'Bob looks for men now'), 'the table agrees');
reset role;
select t.as_anon();
set local role anon;
select t.ok(not 'Bob looks for men now' = any (t.ann_door_listings()), 'the assistant door agrees');
reset role;

-- a profile its owner switched off is hidden the same way
select t.as_user('00000000-0000-4000-8000-000000000e02');
set local role authenticated;
select public.edit_listing((select id from public.listings where household_id = current_setting('t.bob')),
  t.listing(array['Woman'], array['dating'], array['vrchat'], 'Bob looks for women again'));
reset role;
delete from private.profile_checks;
select t.as_user('00000000-0000-4000-8000-000000000e01');
set local role authenticated;
select t.ok('Bob looks for women again' = any (t.ann_listings()), 'it fits again, so it is handed over again');
reset role;
select t.as_user('00000000-0000-4000-8000-000000000e02');
set local role authenticated;
select public.remove_listing((select id from public.listings where household_id = current_setting('t.bob')));
reset role;
select t.as_user('00000000-0000-4000-8000-000000000e01');
set local role authenticated;
select t.ok(not 'Bob looks for women again' = any (t.ann_listings()), 'switched off by its owner: not handed over');
select t.ok(not exists (select 1 from public.listings where household_id = current_setting('t.bob')), 'and not readable by id');
reset role;

-- the owner still reads their own profile
select t.as_user('00000000-0000-4000-8000-000000000e02');
set local role authenticated;
select t.ok(exists (select 1 from public.listings where household_id = current_setting('t.bob')), 'the owner reads their own profile');
reset role;

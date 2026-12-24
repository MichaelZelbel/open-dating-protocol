-- Matching is an overlap of exact words: no hidden groups. A Femboy is not a Man here.

select t.user('00000000-0000-4000-8000-0000000000a1', 'fem@test.invalid', 'Fen', 24);
select t.user('00000000-0000-4000-8000-0000000000a2', 'man@test.invalid', 'Max', 33);
select t.user('00000000-0000-4000-8000-0000000000a3', 'own@test.invalid', 'Own', 28);

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Femboy"]},"partners":[]}',
  t.listing(array['Femboy'], array['dating'], array['vrchat'], 'Fen looks for femboys'));
select set_config('t.fhh', public.my_account() ->> 'household_id', false);
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000a2');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Max looks for men'));
select set_config('t.mhh', public.my_account() ->> 'household_id', false);
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000a3');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Sparkle"]},"partners":[]}',
  t.listing(array['Another word', 'Femboy'], array['dating'], array['vrchat'], 'Own looks around'));
select set_config('t.ohh', public.my_account() ->> 'household_id', false);
reset role;

select t.ok((select meet = array['Femboy'] from public.listings where headline = 'Fen looks for femboys'),
            'who to meet is stored as the exact words');
select t.ok(not private.listing_welcomes((select l from public.listings l where headline = 'Max looks for men'),
                                       current_setting('t.fhh')),
            'someone seeking Man does not welcome a Femboy');
select t.ok(not private.listing_welcomes((select l from public.listings l where headline = 'Fen looks for femboys'),
                                       current_setting('t.mhh')),
            'someone seeking Femboy does not welcome a Man');
select t.ok(private.listing_welcomes((select l from public.listings l where headline = 'Own looks around'),
                                   current_setting('t.fhh')),
            'ticking Femboy welcomes a Femboy');
select t.ok(private.listing_welcomes((select l from public.listings l where headline = 'Fen looks for femboys'),
                                   current_setting('t.fhh')),
            'a Femboy seeking Femboy welcomes a Femboy');
select t.ok(not private.listing_welcomes((select l from public.listings l where headline = 'Fen looks for femboys'),
                                       current_setting('t.ohh')),
            'a person with their own word is not found without Another word');

-- the old group names still work as aliases and become exact words
select t.as_user('00000000-0000-4000-8000-0000000000a2');
set local role authenticated;
select public.edit_listing((select id from public.listings where household_id = current_setting('t.mhh')),
  t.listing(array['women', 'Men', 'nonbinary'], array['dating'], array['call'], 'Aliases'));
reset role;
select t.ok((select meet = array['Woman', 'Man', 'Non-binary'] from public.listings where headline = 'Aliases'),
            'women, men and nonbinary are read as one word each');
select t.as_user('00000000-0000-4000-8000-0000000000a2');
set local role authenticated;
select t.refused($q$select public.edit_listing((select id from public.listings where household_id = current_setting('t.mhh')), t.listing(array['nobody'], array['dating'], array['call'], 'Bad'))$q$,
                 'meet needs', 'an unknown word is refused');
reset role;
select t.refused($q$update public.listings set meet = array['women'] where headline = 'Aliases'$q$, 'violates check',
                 'the table refuses the old group names');

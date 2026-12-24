-- The Also words (Furry, Robot, Drone, Cyborg) and the new gender words are stored and matched as
-- exact words like every other word. A person ticking Woman and Drone is welcomed by someone seeking
-- Woman and by someone seeking Drone, and by nobody seeking only Robot.

select t.user('00000000-0000-4000-8000-0000000000b1', 'dra@test.invalid', 'Dra', 27);
select t.user('00000000-0000-4000-8000-0000000000b2', 'seekw@test.invalid', 'Seekw', 30);
select t.user('00000000-0000-4000-8000-0000000000b3', 'seekd@test.invalid', 'Seekd', 31);
select t.user('00000000-0000-4000-8000-0000000000b4', 'seekr@test.invalid', 'Seekr', 32);

select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman","drone","Xenogender","catgender"]},"partners":[]}',
  t.listing(array['Woman'], array['dating'], array['vrchat'], 'Dra looks for women'));
select set_config('t.dhh', public.my_account() ->> 'household_id', false);
reset role;
select t.ok((select genders = array['Woman', 'Drone', 'Xenogender', 'Catgender'] from public.people where name = 'Dra'),
            'the new words are stored spelled as listed');

select t.as_user('00000000-0000-4000-8000-0000000000b2');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Woman', 'Furry'], array['dating'], array['vrchat'], 'Seekw looks for women'));
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000b3');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Drone', 'Cyborg', 'Robot'], array['dating'], array['vrchat'], 'Seekd looks for drones'));
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000b4');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Robot', 'Furry'], array['dating'], array['vrchat'], 'Seekr looks for robots'));
reset role;

select t.ok(private.listing_welcomes((select l from public.listings l where headline = 'Seekw looks for women'),
                                   current_setting('t.dhh')),
            'seeking Woman welcomes a Woman who is also a Drone');
select t.ok(private.listing_welcomes((select l from public.listings l where headline = 'Seekd looks for drones'),
                                   current_setting('t.dhh')),
            'seeking Drone welcomes the same person');
select t.ok(not private.listing_welcomes((select l from public.listings l where headline = 'Seekr looks for robots'),
                                       current_setting('t.dhh')),
            'seeking Robot or Furry does not welcome a Drone');

-- Anyone (every word for a person) is stored in full: 22 words plus couples and groups is 24.
select t.as_user('00000000-0000-4000-8000-0000000000b4');
set local role authenticated;
select public.edit_listing((select id from public.listings where household_id = (public.my_account() ->> 'household_id')),
  t.listing(array['Woman', 'Man', 'Trans woman (MTF)', 'Trans man (FTM)', 'Non-binary', 'Genderqueer', 'Genderfluid', 'Agender', 'Bigender', 'Two-spirit', 'Femboy', 'Tomboy', 'Demigirl', 'Demiboy', 'Questioning', 'Catgender', 'Xenogender', 'Furry', 'Robot', 'Drone', 'Cyborg', 'Another word', 'couples', 'groups'], array['dating'], array['call'], 'Everyone'));
reset role;
select t.ok((select cardinality(meet) = 24 from public.listings where headline = 'Everyone'),
            'every word, Another word, couples and groups fit the 24 the table allows');
select t.ok(private.listing_welcomes((select l from public.listings l where headline = 'Everyone'),
                                   current_setting('t.dhh')),
            'ticking every word welcomes a Drone');
select t.refused($q$update public.listings set meet = array['Mermaid'] where headline = 'Everyone'$q$, 'violates check',
                 'a word that is not listed is still refused by the table');

-- Old data: "Anyone" saved before the new words existed is widened to the new words too.
update public.listings set meet = array['Woman', 'Man', 'Trans woman (MTF)', 'Trans man (FTM)', 'Non-binary', 'Genderqueer', 'Genderfluid', 'Agender', 'Bigender', 'Two-spirit', 'Femboy', 'Tomboy', 'Demigirl', 'Demiboy', 'Questioning', 'Another word']
where headline = 'Everyone';
update public.listings set meet = meet || array['Catgender', 'Xenogender', 'Furry', 'Robot', 'Drone', 'Cyborg']
where meet @> array['Woman', 'Man', 'Trans woman (MTF)', 'Trans man (FTM)', 'Non-binary', 'Genderqueer', 'Genderfluid', 'Agender', 'Bigender', 'Two-spirit', 'Femboy', 'Tomboy', 'Demigirl', 'Demiboy', 'Questioning', 'Another word']
  and headline = 'Everyone';
select t.ok((select cardinality(meet) = 22 from public.listings where headline = 'Everyone'),
            'the old Anyone gains the six new words (the same statement as migration 0038)');

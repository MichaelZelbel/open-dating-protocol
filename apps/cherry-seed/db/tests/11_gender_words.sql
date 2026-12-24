-- "I am" is stored as exactly the words chosen, several allowed; the old form is an alias.

select t.user('00000000-0000-4000-8000-0000000000a1', 'anna@test.invalid', 'Anna', 29);
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.finish_wizard(
  '{"kind":"couple","me":{"genders":["Trans woman (MTF)","Woman"]},"partners":[{"name":"Ari","genders":["agender","Sparkle"],"age":30}]}',
  t.listing(array['Woman'], array['social', 'invite_single'], array['vrchat'], 'Words for who we are'));
reset role;

select t.ok((select genders = array['Trans woman (MTF)', 'Woman'] from public.people where name = 'Anna'),
            'a person keeps exactly the words chosen, in order');
select t.ok((select genders = array['Agender', 'Sparkle'] from public.people where name = 'Ari'),
            'a listed word is spelled as listed, an own word as typed');

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.update_profile(p_genders => '["Femboy"]');
reset role;
select t.ok((select genders = array['Femboy'] from public.people where name = 'Anna'),
            'the words can be changed');
select public.update_profile(p_gender => 'woman');
select t.ok((select genders = array['Woman'] from public.people where name = 'Anna'),
            'the old gender form is read as one plain word');
select t.refused($$select public.update_profile(p_genders => '[]')$$, 'at least one', 'an empty list is refused');
select t.refused($$select public.update_profile(p_genders => '["Another word"]')$$, 'word you use',
                 'Another word is a choice, never a stored word');
select t.refused($$select public.update_profile(p_gender => 'other', p_gender_word => '')$$,
                 'word you use', 'the old other still needs its word');
select t.refused($$select public.update_profile(p_genders => '["a","b","c","d","e","f","g"]')$$, 'at most 6',
                 'at most six words');
select t.refused($q$update public.people set genders = '{}' where name = 'Anna'$q$, 'violates check',
                 'the table refuses an empty list too');

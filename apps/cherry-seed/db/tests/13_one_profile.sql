-- One account, one profile (2026-11-16). A second profile is refused, through the function and by
-- the table itself. The profile editor changes the account's people with the profile, in one go.
-- An extra profile from before was put away, not deleted: it is off, never in Browse, cannot come
-- back, and stays only for the likes and chats that point at it.

-- the extras that were there are put away
select t.ok(not exists (select household_id from public.listings where retired_at is null
                        group by household_id having count(*) > 1), 'no account has two profiles');
select t.ok(not exists (select 1 from public.listings where retired_at is not null and status = 'on'),
            'a put-away profile is off');

select t.user('00000000-0000-4000-8000-0000000000a1', 'ana@test.invalid', 'Ana', 29);
select t.user('00000000-0000-4000-8000-0000000000b1', 'ben@test.invalid', 'Ben', 35);
select t.user('00000000-0000-4000-8000-0000000000b2', 'bea@test.invalid', 'Bea', 33);

-- Ben makes a couple's profile with Bea, and says a few words about them
select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select public.finish_wizard(
  '{"kind":"couple","me":{"genders":["Man"]},"partners":[{"name":"Bea","genders":["Woman"],"age":33}],"about":"We like VR.","home_base":"Cologne"}',
  t.listing(array['Woman'], array['social', 'invite_single'], array['vrchat'], 'Ben and Bea'));
select set_config('t.hh', public.my_account() ->> 'household_id', false);
select set_config('t.bl', (select id from public.listings where household_id = current_setting('t.hh')), false);
select set_config('t.bea', (select id from public.people where name = 'Bea'
  and household_id = current_setting('t.hh')), false);
select t.ok((select about = 'We like VR.' and home_base = 'Cologne' from public.households
             where id = current_setting('t.hh')), 'a new profile takes "about" and home base too');
select t.refused($q$select public.create_listing(t.listing(array['Woman'], array['social'], array['vrchat'], 'A second one'))$q$,
                 'has_profile', 'a second profile is refused');
select t.refused($q$select public.finish_wizard(null, t.listing(array['Woman'], array['social'], array['vrchat'], 'A second one'))$q$,
                 'has_profile', 'also through the wizard');
reset role;
select t.refused($q$insert into public.listings (id, household_id, meet, open_to, places, headline, posted_via)
                   values ('li_t_second', current_setting('t.hh'), array['Woman'], array['social'], array['vrchat'], 'Second', 'person')$q$,
                 'listings_one_per_household', 'the table itself holds one profile per account');

-- the editor: people, words and profile change together
select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select public.finish_wizard(
  jsonb_build_object('kind', 'group', 'me', jsonb_build_object('genders', array['Man', 'Genderfluid']),
    'partners', jsonb_build_array(
      jsonb_build_object('id', current_setting('t.bea'), 'name', 'Beatrix', 'genders', array['Woman'], 'age', 34),
      jsonb_build_object('name', 'Cem', 'genders', array['Man'])),
    'about', 'Three of us now.', 'home_base', ''),
  t.listing(array['Woman'], array['social', 'same_room'], array['vrchat'], 'Three of us'),
  current_setting('t.bl'));
reset role;
select t.ok((select kind from public.households where id = current_setting('t.hh')) = 'group', 'the couple is a group now');
select t.ok((select name = 'Beatrix' and age = 34 from public.people where id = current_setting('t.bea')),
            'a partner''s name and age change');
select t.ok(exists (select 1 from public.people where household_id = current_setting('t.hh') and name = 'Cem' and not joined),
            'a new partner is added');
select t.ok((select genders = array['Man', 'Genderfluid'] from public.people
             where id = t.person('00000000-0000-4000-8000-0000000000b1')), 'Ben''s own words change');
select t.ok((select about = 'Three of us now.' and home_base is null from public.households where id = current_setting('t.hh')),
            '"about" and home base change, an empty home base is none');
select t.ok((select headline from public.listings where id = current_setting('t.bl')) = 'Three of us',
            'and the profile, the same one');
select t.ok((select count(*) from public.listings where household_id = current_setting('t.hh')) = 1, 'still one profile');
select t.ok((select string_agg(name, ',' order by position) from public.people where household_id = current_setting('t.hh'))
            = 'Ben,Beatrix,Cem', 'everyone keeps their place, new people come after');

-- a couple again: Cem is left out, so he goes, with his invite link
select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select public.my_invites();
select set_config('t.cem', (select id from public.people where name = 'Cem' and household_id = current_setting('t.hh')), false);
select t.refused($q$select public.finish_wizard('{"kind":"couple","partners":[]}', t.listing(array['Woman'], array['social'], array['vrchat'], 'Ben and Bea'), current_setting('t.bl'))$q$,
                 'bad_input', 'a couple needs its partner');
select t.refused($q$select public.finish_wizard(jsonb_build_object('kind', 'couple', 'partners', jsonb_build_array(jsonb_build_object('id', current_setting('t.bea'), 'name', 'Bea', 'genders', array['Woman']))),
                   t.listing(array['Woman'], array['dating'], array['vrchat'], 'Ben and Bea'), current_setting('t.bl'))$q$,
                 'bad_input', 'a profile that does not fit is refused');
select t.ok((select kind from public.households where id = current_setting('t.hh')) = 'group',
            'and a refused save changes nothing, the people included');
select public.finish_wizard(
  jsonb_build_object('kind', 'couple',
    'partners', jsonb_build_array(jsonb_build_object('id', current_setting('t.bea'), 'name', 'Bea', 'genders', array['Woman']))),
  t.listing(array['Woman'], array['social', 'invite_single'], array['vrchat'], 'Ben and Bea'),
  current_setting('t.bl'));
select set_config('t.token', public.my_invites() -> 0 ->> 'token', false);
reset role;
select t.ok(not exists (select 1 from public.people where id = current_setting('t.cem')), 'a partner left out goes');
select t.ok(not exists (select 1 from public.invites where person_id = current_setting('t.cem')), 'with the invite link');
select t.ok((select age from public.people where id = current_setting('t.bea')) = 0, 'an age left empty is none');
select t.ok((select genders = array['Man', 'Genderfluid'] from public.people
             where id = t.person('00000000-0000-4000-8000-0000000000b1')), 'without "me" Ben''s words stay');

-- Bea joins with her own login: her details are hers, and only she can leave
select t.as_user('00000000-0000-4000-8000-0000000000b2');
set local role authenticated;
select public.accept_invite(current_setting('t.token'));
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select t.refused($q$select public.finish_wizard('{"kind":"single","partners":[]}', t.listing(array['Woman'], array['dating'], array['vrchat'], 'Just Ben'), current_setting('t.bl'))$q$,
                 'has_login', 'a partner with a login of their own is not removed by someone else');
select public.finish_wizard(
  jsonb_build_object('kind', 'couple',
    'partners', jsonb_build_array(jsonb_build_object('id', current_setting('t.bea'), 'name', 'Someone else', 'genders', array['Man']))),
  t.listing(array['Woman'], array['social', 'invite_single'], array['vrchat'], 'Ben and Bea'),
  current_setting('t.bl'));
reset role;
select t.ok((select name = 'Bea' and genders = array['Woman'] from public.people where id = current_setting('t.bea')),
            'nor are her details changed');
-- the site that is live before this change edits without the people: only the profile changes
select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select public.finish_wizard(null, t.listing(array['Woman'], array['social', 'invite_single'], array['vrchat'], 'Ben and Bea, again'),
                            current_setting('t.bl'));
reset role;
select t.ok((select headline from public.listings where id = current_setting('t.bl')) = 'Ben and Bea, again'
            and (select kind from public.households where id = current_setting('t.hh')) = 'couple',
            'an edit without the people leaves them as they are');
select t.as_anon();
set local role anon;
select t.refused($q$select public.finish_wizard('{"kind":"single"}', '{}', 'li_x')$q$, 'permission denied',
                 'the assistant door cannot change who is in a profile');
reset role;

-- a put-away profile: Ana likes Ben and Bea's profile, then it is put away for a newer one
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['couples'], array['talk_flirt', 'meet_couple'], array['vrchat'], 'Ana in VR'));
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction
set local role authenticated;
select set_config('t.ak', public.send_like(current_setting('t.bl'), 'You two sound lovely, may I join an evening?') ->> 'id', false);
reset role;
update public.listings set status = 'off', retired_at = now() where id = current_setting('t.bl');
insert into public.listings (id, household_id, meet, open_to, places, headline, posted_via)
values ('li_t_newer', current_setting('t.hh'), array['Woman'], array['social', 'invite_single'], array['vrchat'], 'Ben and Bea, newer', 'person');
insert into public.listings (id, household_id, meet, open_to, places, headline, posted_via, status, retired_at)
values ('li_t_unliked', current_setting('t.hh'), array['Woman'], array['social'], array['vrchat'], 'Never liked', 'person', 'off', now());
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction

select t.as_user('00000000-0000-4000-8000-0000000000b1');
set local role authenticated;
select t.refused($q$select public.edit_listing(current_setting('t.bl'), t.listing(array['Woman'], array['social'], array['vrchat'], 'Back'))$q$,
                 'retired', 'a put-away profile cannot be changed');
select t.refused($q$select public.turn_back_on(current_setting('t.bl'))$q$, 'retired', 'nor shown again');
select t.ok(exists (select 1 from jsonb_array_elements(public.browse_view() -> 'state' -> 'listings') l
                    where l ->> 'id' = current_setting('t.bl') and (l ->> 'retired')::boolean),
            'it is listed, marked as put away, because a like points at it');
select t.ok(not exists (select 1 from jsonb_array_elements(public.browse_view() -> 'state' -> 'listings') l
                        where l ->> 'id' = 'li_t_unliked'), 'one nobody liked is not listed');
select t.ok((public.answer_like(current_setting('t.ak'), 'yes') ->> 'status') = 'matched',
            'the like on it can still be answered');
reset role;

select t.ok(not private.listing_visible(t.person('00000000-0000-4000-8000-0000000000a1'),
              (select l from public.listings l where l.id = current_setting('t.bl'))), 'it is not in Browse');
select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select t.ok(exists (select 1 from public.listings where id = current_setting('t.bl')), 'Ana still sees what she liked');
select t.ok((public.read_messages(public.list_conversations() -> 0 ->> 'id') -> 'messages' -> 0 ->> 'text')
            = 'You two sound lovely, may I join an evening?', 'and the chat it opened starts with her message');
reset role;

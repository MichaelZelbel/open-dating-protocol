-- An older scripted example (a household marked example that is not one of the ten samples) holds
-- no like and no chat for anyone: a yes to its like and a message to it are refused in the app's
-- own sentence, through the person's door and the assistant's key alike; a no still works.

select t.user('00000000-0000-4000-8000-000000000f11', 'zoe38@test.invalid', 'Zoe', 30);
select t.as_user('00000000-0000-4000-8000-000000000f11');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Zoe looks for men'));
select set_config('t.zoe', public.my_account() ->> 'household_id', false);
select set_config('t.zl', (select id from public.listings where household_id = public.my_account() ->> 'household_id'), false);
select set_config('t.key', public.rotate_assistant_key(), false);
select public.set_mandate('{"browse":true,"send_likes":true,"answer_likes":true,"chat":true,"say_yes":true}', 10);
reset role;
delete from private.profile_checks;

-- an old scripted example, with a waiting like to Zoe and a chat with her
select set_config('t.ex', 'hh_t_old_example', false);
insert into public.households (id, kind, display_name, about, picture, picture_kind, verified, example, example_reply)
values (current_setting('t.ex'), 'single', 'Old example', '', '', 'none', false, true, null);

insert into public.likes (id, listing_id, from_household_id, to_household_id, reason, sent_via, status)
values ('kn_t_old', current_setting('t.zl'), current_setting('t.ex'), current_setting('t.zoe'),
        'Twenty characters at the very least here.', 'person', 'waiting');
insert into public.conversations (id, household_a, household_b, like_id)
values ('c_t_old', least(current_setting('t.ex'), current_setting('t.zoe')),
        greatest(current_setting('t.ex'), current_setting('t.zoe')), 'kn_t_old');

select t.as_user('00000000-0000-4000-8000-000000000f11');
set local role authenticated;
select t.refused($q$select public.answer_like('kn_t_old', 'yes')$q$, 'sample_profile', 'a yes to an example''s like is refused');
select t.refused($q$select public.answer_like('kn_t_old', 'yes_as_friends')$q$, 'No person receives likes or messages here.', 'also as friends, in the app''s sentence');
select t.refused($q$select public.send_message('c_t_old', 'Hello there, are you real?')$q$, 'sample_profile', 'a message to an example is refused');
reset role;
select t.as_anon();
set local role anon;
select t.refused($q$select public.answer_like('kn_t_old', 'yes', current_setting('t.key'))$q$, 'sample_profile', 'the assistant''s key is refused the same way');
select t.refused($q$select public.send_message('c_t_old', 'Hello there, are you real?', current_setting('t.key'))$q$, 'sample_profile', 'and for the message');
reset role;
select t.as_user('00000000-0000-4000-8000-000000000f11');
set local role authenticated;
select t.ok((public.answer_like('kn_t_old', 'no') ->> 'status') = 'declined', 'saying no is still allowed');
reset role;
select t.ok(not exists (select 1 from public.messages where conversation_id = 'c_t_old' and household_id = current_setting('t.zoe')), 'nothing was written to it');

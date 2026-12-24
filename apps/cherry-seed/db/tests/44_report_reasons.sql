-- Report reasons and a no that is final (0073). A report says why: harassment, hate, a fake
-- profile, someone who may be under 18, selling something, or something else; only "something
-- else" needs words. The email to support names the reason first, and marks harassment and someone
-- who may be under 18 as urgent. Harassment reports from two accounts do not hold a profile (the
-- two-report "selling" hold is Cherishly's own, tested in 44_closed_selling_hold.sql). Once a
-- profile said no to a like, the profile that sent it cannot like it again; a like the sender
-- withdrew is not a no.

select t.user('00000000-0000-4000-8000-0000000004a1', 'anna44@test.invalid', 'Anna');
select t.user('00000000-0000-4000-8000-0000000004d1', 'dan44@test.invalid', 'Dan');
select t.user('00000000-0000-4000-8000-0000000004e1', 'eve44@test.invalid', 'Eve');
select t.user('00000000-0000-4000-8000-0000000004f1', 'finn44@test.invalid', 'Finn');

select t.as_user('00000000-0000-4000-8000-0000000004a1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.listing(array['men'], array['dating'], array['vrchat'], 'Anna44 in VR'));
select set_config('t.ahh', public.my_account() ->> 'household_id', false);
reset role;

select t.as_user('00000000-0000-4000-8000-0000000004e1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.listing(array['men'], array['dating'], array['vrchat'], 'Eve44 in VR'));
reset role;

select t.as_user('00000000-0000-4000-8000-0000000004d1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"man"},"partners":[]}',
  t.listing(array['women'], array['dating'], array['vrchat'], 'Dan44 in VR'));
select set_config('t.dhh', public.my_account() ->> 'household_id', false);
reset role;

select t.as_user('00000000-0000-4000-8000-0000000004f1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"man"},"partners":[]}',
  t.listing(array['women'], array['dating'], array['vrchat'], 'Finn44 in VR'));
select set_config('t.fhh', public.my_account() ->> 'household_id', false);
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction

-- Dan and Finn each like Anna and Eve, so both women know both men.
select t.as_user('00000000-0000-4000-8000-0000000004d1');
set local role authenticated;
select set_config('t.dk', public.send_like((select id from public.listings where headline = 'Anna44 in VR'),
  'Your listing made me smile, shall we meet in VRChat?') ->> 'id', false);
select public.send_like((select id from public.listings where headline = 'Eve44 in VR'),
  'Your listing made me smile, shall we meet in VRChat?');
reset role;

select t.as_user('00000000-0000-4000-8000-0000000004f1');
set local role authenticated;
select public.send_like((select id from public.listings where headline = 'Anna44 in VR'),
  'Hello Anna, I would love to explore a world with you.');
select set_config('t.fk', public.send_like((select id from public.listings where headline = 'Eve44 in VR'),
  'Hello Eve, I would love to explore a world with you.') ->> 'id', false);
reset role;

-- ---------------------------------------------------------------------------------------------
-- a no is final

select t.as_user('00000000-0000-4000-8000-0000000004a1');
set local role authenticated;
select public.answer_like(current_setting('t.dk'), 'no');
reset role;

select t.as_user('00000000-0000-4000-8000-0000000004d1');
set local role authenticated;
select t.refused($q$select public.send_like((select id from public.listings where headline = 'Anna44 in VR'), 'Please give me one more chance, I mean it kindly.')$q$,
                 'declined_before', 'after a no, the profile cannot be liked again');
select t.refused($q$select public.send_like((select id from public.listings where headline = 'Anna44 in VR'), 'Please give me one more chance, I mean it kindly.')$q$,
                 'They said not this time. You cannot like this profile again.', 'in plain words');
reset role;
select t.ok((select count(*) from public.likes where from_household_id = current_setting('t.dhh')
             and to_household_id = current_setting('t.ahh')) = 1, 'no second like was stored');

select t.as_user('00000000-0000-4000-8000-0000000004a1');
set local role authenticated;
select public.send_like((select id from public.listings where headline = 'Dan44 in VR'),
  'I changed my mind, would you like to meet after all?');
reset role;
select t.ok(exists (select 1 from public.likes where from_household_id = current_setting('t.ahh')
                    and to_household_id = current_setting('t.dhh') and status = 'waiting'),
            'the one who said no may still like the other later');

select t.as_user('00000000-0000-4000-8000-0000000004f1');
set local role authenticated;
select public.withdraw_like(current_setting('t.fk'));
select public.send_like((select id from public.listings where headline = 'Eve44 in VR'),
  'Sorry, that went out too early. Hello again, Eve!');
reset role;
select t.ok((select count(*) from public.likes where from_household_id = current_setting('t.fhh')
             and status = 'waiting') = 2, 'a like the sender withdrew is not a no');

-- ---------------------------------------------------------------------------------------------
-- report reasons

select t.ok(private.report_kind_label('harassment') = 'Harassment or unwanted sexual messages', 'harassment label');
select t.ok(private.report_kind_label('hate') = 'Hate or slurs', 'hate label');
select t.ok(private.report_kind_label('fake') = 'A fake profile or a scam', 'fake label');
select t.ok(private.report_kind_label('underage') = 'Someone who may be under 18', 'underage label');
select t.ok(private.report_kind_label('selling') = 'Selling something', 'selling label');
select t.ok(private.report_kind_label('other') = 'Something else', 'other label');
select t.ok(private.report_kind_label('spam') is null, 'no label for a kind that does not exist');
select t.ok(private.report_subject('underage', 'Anna', 'Dan') = 'Urgent report: Someone who may be under 18. Anna reported Dan',
            'a report about someone who may be under 18 is marked urgent, reason first');
select t.ok(private.report_subject('harassment', 'Anna', 'Dan') = 'Urgent report: Harassment or unwanted sexual messages. Anna reported Dan',
            'so is harassment');
select t.ok(private.report_subject('fake', 'Anna', 'Dan') = 'Report: A fake profile or a scam. Anna reported Dan',
            'the others name the reason first, without the mark');

select t.as_user('00000000-0000-4000-8000-0000000004a1');
set local role authenticated;
select t.refused($q$select public.report_household(current_setting('t.dhh'), '  ', null, false, 'other')$q$,
                 'bad_input', 'something else needs words');
select t.refused($q$select public.report_household(current_setting('t.dhh'), 'Spam.', null, false, 'spam')$q$,
                 'bad_input', 'an unknown reason is refused');
select public.report_household(current_setting('t.dhh'), '', null, false, 'underage');
select public.report_household(current_setting('t.dhh'), '', null, false, 'harassment');
select public.report_household(current_setting('t.fhh'), '', null, false, 'hate');
select public.report_household(current_setting('t.fhh'), 'Pictures from a stock photo site.', null, false, 'fake');
reset role;

select t.ok((select reason from public.reports where reported_household_id = current_setting('t.dhh') and kind = 'underage')
            = 'Someone who may be under 18', 'a report without words keeps its reason as the words');
select t.ok((select reason from public.reports where kind = 'fake') = 'Pictures from a stock photo site.',
            'words given are kept');
select t.ok((select count(*) from public.reports where household_id = current_setting('t.ahh')) = 4,
            'all four reports are kept');
select t.ok((select count(*) from private.email_log where kind = 'report' and household_id = current_setting('t.ahh')) = 4,
            'and each is mailed to support');
select t.refused($q$update public.reports set kind = 'spam' where kind = 'hate'$q$, 'reports_kind_check',
                 'the table takes only the six reasons');

-- Two accounts reporting harassment do not hold a profile.
select t.as_user('00000000-0000-4000-8000-0000000004e1');
set local role authenticated;
select public.report_household(current_setting('t.dhh'), 'He keeps sending me rude messages.', null, false, 'harassment');
reset role;
select t.ok((select held_at from public.households where id = current_setting('t.dhh')) is null,
            'harassment reports from two accounts do not hold the profile');

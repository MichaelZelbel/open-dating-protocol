-- A copy of the app tells its database who it is (set_own_app): its id at every home, name, site and support address.
create function t.own_app(change jsonb default '{}') returns void language sql as $$
  select public.set_own_app('{"id": "city-walks", "name": "Tom & Ida''s Walks", "site_url": "https://walks.example.org",
    "support_email": "help@walks.example.org", "mail_outbox": true}'::jsonb || change)
$$;
select t.own_app();

select t.user('00000000-0000-4000-8000-000000000901', 'ida@own-id.test.invalid', 'Ida');
insert into public.odp_managed_accounts(user_id, did, handle, encrypted_secret)
values ('00000000-0000-4000-8000-000000000901', 'did:plc:idaownidtest', 'ida.test.invalid', 'only-test');

create function t.tags(app text, who text) returns jsonb language sql immutable as $$
  select jsonb_build_object('tags', jsonb_build_array('dominant'), 'show', true, 'visibility', who, 'appIds', jsonb_build_array(app))
$$;

-- the app itself, for a member who shares with nobody else
select t.ok(public.prepare_intimate_space_settings('00000000-0000-4000-8000-000000000901', t.tags('city-walks', 'matches'))
  ? 'tag_labels', 'a member can save tags for the app they use');
select t.ok(public.prepare_intimate_space_settings('00000000-0000-4000-8000-000000000901', t.tags('city-walks', 'reciprocal'))
  ? 'tag_labels', 'sharing before a match works in the app itself');
select t.ok(public.prepare_intimate_space_settings('00000000-0000-4000-8000-000000000901') #>> '{profile_apps,app_ids,0}'
  = 'city-walks', 'the app a member starts with is this app');

-- an app called cherishly is another app here
select t.refused($q$select public.prepare_intimate_space_settings('00000000-0000-4000-8000-000000000901', t.tags('cherishly', 'matches'))$q$,
  'bad_tags', 'another app needs the member''s choice first');
select t.refused($q$select public.prepare_intimate_space_settings('00000000-0000-4000-8000-000000000901', t.tags('cherishly', 'reciprocal'))$q$,
  'bad_tags', 'another app never reads tags before a match');

-- ---------------------------------------------------------------------------------------------
-- a report reaches the person who runs this copy

select t.user('00000000-0000-4000-8000-000000000902', 'max@own-id.test.invalid', 'Max');
select t.user('00000000-0000-4000-8000-000000000903', 'eva@own-id.test.invalid', 'Eva');
select t.as_user('00000000-0000-4000-8000-000000000902');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Woman'], array['dating'], array['vrchat'], 'Max looks for women'));
select set_config('t.max', public.my_account() ->> 'household_id', false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000000903');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Eva looks for men'));
reset role;
delete from private.profile_checks;
delete from private.mail_outbox;
set local role authenticated;
select t.ok((public.report_household(current_setting('t.max'), 'He asked me for money.', null, false, 'other') ->> 'ok')::boolean,
  'a member reports a profile');
reset role;
select t.ok((select count(*) = 1 and bool_and(m.to_address = 'help@walks.example.org' and m.body like '%He asked me for money.%')
             from private.mail_outbox m), 'the report waits as one mail to the support address');

select private.notify_held(current_setting('t.max'), 'test', 'Something in it breaks the rules.');
select t.ok((select m.to_address = 'max@own-id.test.invalid' and m.body like '%write to help@walks.example.org.%'
                and m.body like '%https://walks.example.org/terms%' and m.body like '%Tom & Ida''s Walks account%'
                and m.html like '%Tom &amp; Ida%' and m.body || m.html || m.subject not ilike '%cherishly%'
             from private.mail_outbox m order by m.id desc limit 1), 'a mail to a member names this app, its site and its support address');

-- the mail job: each mail once, a failed one later, none lost
select private.send_email('ida@own-id.test.invalid', 'Twice', '<p>x</p>', 'x', 'same-key');
select private.send_email('ida@own-id.test.invalid', 'Twice', '<p>x</p>', 'x', 'same-key');
select t.ok((select count(*) = 3 from private.mail_outbox), 'the same mail asked for twice waits once');
select t.ok((select count(*) = 2 from private.take_mails(2)), 'the job takes the mails that are due');
select t.ok((select count(*) = 1 from private.take_mails(10)), 'and never one that is already being sent');
select t.ok((select bool_and(m.attempts = 1 and m.next_try_at > now()) from private.mail_outbox m), 'a mail that was not sent is tried again later');
update private.mail_outbox set next_try_at = now(), attempts = 40;
select t.ok((select bool_and(m.next_try_at <= now() + interval '6 hours') from private.take_mails(10) m), 'at least every six hours');

-- refusals and sign-up sentences name this app
select t.refused($q$select private.fail('x', 'Edit it in Cherishly or write to support@cherishly.love.')$q$, 'x', 'a refusal keeps its code');
do $$
begin
  perform private.fail('x', 'Edit it in Cherishly or write to support@cherishly.love.');
exception when others then
  perform t.ok(sqlerrm = 'Edit it in Tom & Ida''s Walks or write to help@walks.example.org.', 'and names this app: ' || sqlerrm);
end
$$;
select t.ok(private.sign_up_problem('Ida', 17, true, true) = 'Tom & Ida''s Walks is for adults: you need to be 18 or older.', 'so do the sign-up forms');
select t.ok(private.birth_date_problem((now() - interval '10 years')::date) = 'Sorry, Tom & Ida''s Walks is only for adults.', 'the date of birth too');
select t.ok(pg_get_functiondef('private.remove_person(text)'::regprocedure) like '%private.brand(''Written by someone who has left Cherishly.'')%',
  'and the note a leaving person leaves');

-- without a support address nobody is sent to Cherishly's
select t.own_app('{"support_email": null, "mail_outbox": false}');
select t.ok(private.brand('Write to support@cherishly.love.') = 'Write to the operator of this site.', 'no support address: plain words');

-- ---------------------------------------------------------------------------------------------
-- what is refused, and who may set it

select t.refused($q$select t.own_app('{"id": "Not An Id"}')$q$, 'bad_input', 'an id is a plain word');
select t.refused($q$select t.own_app('{"name": " "}')$q$, 'bad_input', 'a name is needed');
select t.refused($q$select t.own_app('{"site_url": "walks.example.org"}')$q$, 'bad_input', 'an address starts with https://');
select t.refused($q$select t.own_app('{"site_url": "https://walks.example.org/x\"><b>"}')$q$, 'bad_input', 'and is only the address');
select t.refused($q$select t.own_app('{"support_email": "nobody"}')$q$, 'bad_input', 'a support address is an email address');
select t.refused($q$select t.own_app('{"support_email": null}')$q$, 'bad_input', 'mails need a support address');
select t.own_app('{"site_url": "http://localhost:3000"}');
select t.own_app(jsonb_build_object('name', repeat('long name ', 12)));
select t.ok(char_length(private.app_setting_text('app_name')) <= 60, 'a long name is cut, never a reason not to start');
select t.ok(not has_function_privilege('authenticated', 'public.set_own_app(jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.set_own_app(jsonb)', 'execute')
  and not has_table_privilege('authenticated', 'private.mail_outbox', 'select')
  and not has_function_privilege('authenticated', 'private.take_mails(integer)', 'execute'), 'only the server sets it or reads the mails');

-- without the settings everything is as it was on Cherishly
delete from private.app_settings where key in ('app_id', 'app_name', 'site_url', 'support_email', 'mail_outbox');
delete from private.mail_outbox;
select t.ok(private.own_app_id() = 'cherishly', 'without a setting the app is Cherishly');
select t.ok(private.brand('Cherishly, https://cherishly.love/terms, support@cherishly.love') = 'Cherishly, https://cherishly.love/terms, support@cherishly.love',
  'with its own words');
select private.send_email('ida@own-id.test.invalid', 'Hello', '<p>x</p>', 'x', null);
select t.ok(not exists (select 1 from private.mail_outbox), 'and nothing in the outbox');

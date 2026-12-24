-- This file belongs to a migration (0083_review_fixes.sql). Every assistant address's calls are
-- counted: at most 60 in a minute and 5,000 in 24 hours, refused past either with
-- 'too_many_calls' and a plain sentence, one call counted once however many keyed functions it
-- runs, a refused call not counted, another address and the person's own session calls never
-- limited by it, rows older than a day deleted, a replaced or deleted address's rows gone with it,
-- and a call in a read-only transaction refused. A closed profile cannot make a new assistant
-- address. Deleting an account takes the profile's names out of the place where other profiles'
-- activity lines name it, only where the name is unambiguous, and leaves everything else alone.
-- A mail can carry an idempotency key.

select t.user('00000000-0000-4000-8000-000000830001', 'kim83@test.invalid', 'Kim', 30);
select t.user('00000000-0000-4000-8000-000000830002', 'lou83@test.invalid', 'Lou', 31);

select t.as_user('00000000-0000-4000-8000-000000830001');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Woman'], array['dating'], array['vrchat'], 'Kim83 looks for women'));
select set_config('t.kim', public.my_account() ->> 'household_id', false);
select set_config('t.key', public.rotate_assistant_key(), false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000830002');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Lou83 looks for men'));
select set_config('t.lkey', public.rotate_assistant_key(), false);
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction

-- ---------------------------------------------------------------------------------------------
-- a limit per assistant address

-- A test runs in one transaction, which the limit takes for one call: clearing the marker below
-- makes the next keyed call a call of its own, as each request to the door is.
select t.as_anon();
set local role anon;
select public.assistant_view(current_setting('t.key'));
reset role;
select t.ok((select count(*) from private.key_calls where key_hash = private.key_hash(current_setting('t.key'))) = 1,
            'a keyed call is counted');
select public.my_settings(current_setting('t.key'));
select t.ok((select count(*) from private.key_calls where key_hash = private.key_hash(current_setting('t.key'))) = 1,
            'more keyed functions in the same call do not count again');

insert into private.key_calls (key_hash) select private.key_hash(current_setting('t.key')) from generate_series(1, 58);
select set_config('cherishly.key_call', '', true);
select public.assistant_view(current_setting('t.key'));
select set_config('cherishly.key_call', '', true);
select t.refused($q$select public.my_settings(current_setting('t.key'))$q$, 'too_many_calls',
                 'the 61st call in a minute is refused');
select t.refused($q$select public.assistant_view(current_setting('t.key'))$q$,
                 'This assistant address has made 60 calls in the last minute, the most one address may make. Wait a minute, then try again.',
                 'in plain words, assistant_view too');
select t.ok((select count(*) from private.key_calls where key_hash = private.key_hash(current_setting('t.key'))) = 60,
            'a refused call is not counted');
select t.ok(public.assistant_view(current_setting('t.lkey')) is not null, 'another address is not limited by it');
select t.as_user('00000000-0000-4000-8000-000000830001');
set local role authenticated;
select t.ok(public.list_conversations() is not null, 'the person''s own calls, with their session, are not limited');
reset role;

update private.key_calls set at = at - interval '61 seconds' where key_hash = private.key_hash(current_setting('t.key'));
select set_config('cherishly.key_call', '', true);
select public.assistant_view(current_setting('t.key'));
select t.ok((select count(*) from private.key_calls where key_hash = private.key_hash(current_setting('t.key'))
             and at > now() - interval '1 minute') = 1, 'a new minute starts a new count');

-- 61 calls so far; 4,939 more an hour ago make 5,000 in 24 hours
insert into private.key_calls (key_hash, at)
select private.key_hash(current_setting('t.key')), now() - interval '1 hour' from generate_series(1, 4939);
select set_config('cherishly.key_call', '', true);
select t.refused($q$select public.assistant_view(current_setting('t.key'))$q$, 'too_many_calls',
                 'the call after 5,000 in 24 hours is refused');
select t.refused($q$select public.assistant_view(current_setting('t.key'))$q$,
                 'This assistant address has made 5,000 calls in the last 24 hours, the most one address may make. Wait a few hours, then try again.',
                 'in plain words');
update private.key_calls set at = now() - interval '25 hours' where key_hash = private.key_hash(current_setting('t.key'));
select set_config('cherishly.key_call', '', true);
select t.ok(public.assistant_view(current_setting('t.key')) is not null, 'once they are a day old the address works again');
select t.ok(not exists (select 1 from private.key_calls where key_hash = private.key_hash(current_setting('t.key'))
                        and at <= now() - interval '24 hours'), 'and its rows older than a day are deleted');

select t.as_user('00000000-0000-4000-8000-000000830001');
set local role authenticated;
select set_config('t.key2', public.rotate_assistant_key(), false);
reset role;
select t.ok(not exists (select 1 from private.key_calls where key_hash = private.key_hash(current_setting('t.key'))),
            'a new address takes the old one''s counted calls with it');

select t.ok(position('limit_key_calls' in pg_get_functiondef('private.actor(text)'::regprocedure)) > 0
        and position('a := private.actor(p_key); -- 0083' in pg_get_functiondef('public.assistant_view(text)'::regprocedure))
            < position('perform private.settle()' in pg_get_functiondef('public.assistant_view(text)'::regprocedure)),
            'assistant_view checks the key and its limit before it writes anything');
select t.ok((select bool_and(provolatile = 'v') from pg_proc where oid in (
              'public.my_settings(text)'::regprocedure, 'public.my_blocks(text)'::regprocedure,
              'public.my_intimate_tags(text)'::regprocedure,
              'public.intimate_space_assistant_user(text, boolean)'::regprocedure,
              'public.prepare_assistant_tag_write(text, text, jsonb)'::regprocedure)),
            'the keyed functions that were STABLE run read-write now');
select t.ok(not has_table_privilege('anon', 'private.key_calls', 'select')
        and not has_table_privilege('authenticated', 'private.key_calls', 'select'), 'nobody reads the counts');

-- ---------------------------------------------------------------------------------------------
-- a closed profile gets no new assistant address

update public.households set held_at = now(), held_by = 'operator', held_rule = 'ai_check',
  held_reason = 'Held for the test.' where id = current_setting('t.kim');
select t.as_user('00000000-0000-4000-8000-000000830001');
set local role authenticated;
select t.ok(public.rotate_assistant_key() like 'plk_%', 'a held profile can still make a new assistant address');
reset role;
select public.review_held_profile(current_setting('t.kim'), 'close');
select t.as_user('00000000-0000-4000-8000-000000830001');
set local role authenticated;
select t.refused($q$select public.rotate_assistant_key()$q$, 'profile_closed',
                 'a closed profile''s login cannot make a new assistant address');
select t.refused($q$select public.rotate_assistant_key()$q$,
                 'Your profile is closed, so it cannot get a new assistant address.', 'in plain words');
reset role;
select t.ok(not exists (select 1 from public.assistant_keys where user_id = '00000000-0000-4000-8000-000000830001'),
            'so it has none');

-- ---------------------------------------------------------------------------------------------
-- a deleted profile's names leave other profiles' activity lines

-- Ada and her partner Bea (no login) leave together when Ada deletes her account. Cal met them;
-- Dov met them and also met a member called Bea of another profile; Rae never met them.
select t.user('00000000-0000-4000-8000-000000830011', 'ada83@test.invalid', 'Ada', 30);
select t.user('00000000-0000-4000-8000-000000830012', 'cal83@test.invalid', 'Cal', 31);
select t.user('00000000-0000-4000-8000-000000830013', 'dov83@test.invalid', 'Dov', 32);
select t.user('00000000-0000-4000-8000-000000830014', 'bea83@test.invalid', 'Bea', 33);
select t.user('00000000-0000-4000-8000-000000830015', 'rae83@test.invalid', 'Rae', 34);
select t.as_user('00000000-0000-4000-8000-000000830011');
set local role authenticated;
select public.finish_wizard(
  '{"kind":"couple","me":{"genders":["Woman"]},"partners":[{"name":"Bea","genders":["Woman"],"age":33}]}',
  t.listing(array['Man'], array['social'], array['vrchat'], 'Ada83 and Bea'));
select set_config('t.ada', public.my_account() ->> 'household_id', false);
select set_config('t.adakey', public.rotate_assistant_key(), false);
reset role;
select t.ok((select display_name from public.households where id = current_setting('t.ada')) = 'Ada and Bea',
            'their profile is called Ada and Bea');
select t.as_user('00000000-0000-4000-8000-000000830012');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Woman'], array['dating'], array['vrchat'], 'Cal83 looks for women'));
select set_config('t.cal', public.my_account() ->> 'household_id', false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000830013');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Woman'], array['dating'], array['vrchat'], 'Dov83 looks for women'));
select set_config('t.dov', public.my_account() ->> 'household_id', false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000830014');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Bea83 looks for men'));
select set_config('t.bea', public.my_account() ->> 'household_id', false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000830015');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Rae83 looks for men'));
select set_config('t.rae', public.my_account() ->> 'household_id', false);
reset role;
delete from private.profile_checks;
select set_config('t.calp', (select person_id::text from public.accounts where user_id = '00000000-0000-4000-8000-000000830012'), false);
select set_config('t.dovp', (select person_id::text from public.accounts where user_id = '00000000-0000-4000-8000-000000830013'), false);

-- who met whom (a block is enough), and the lines the app writes about it
insert into public.blocks (household_id, blocked_household_id, blocked_by, via) values
  (current_setting('t.cal'), current_setting('t.ada'), current_setting('t.calp'), 'person'),
  (current_setting('t.dov'), current_setting('t.ada'), current_setting('t.dovp'), 'person'),
  (current_setting('t.dov'), current_setting('t.bea'), current_setting('t.dovp'), 'person');
select private.log(current_setting('t.cal'), null, 'person', 'Ada and Bea liked.');
select private.log(current_setting('t.cal'), current_setting('t.calp'), 'person', 'Cal said yes to Ada and Bea. Your chat is open.');
select private.log(current_setting('t.cal'), current_setting('t.calp'), 'person', 'Cal liked on Ada and Bea''s listing.');
select private.log(current_setting('t.cal'), current_setting('t.calp'), 'person', 'Cal blocked Ada and Bea.');
select private.log(current_setting('t.cal'), current_setting('t.calp'), 'person', 'Cal unblocked Ada and Bea.');
select private.log(current_setting('t.dov'), current_setting('t.dovp'), 'person', 'Dov blocked Ada and Bea.');
select private.log(current_setting('t.dov'), current_setting('t.dovp'), 'person', 'Dov blocked Bea.');
select private.log(current_setting('t.rae'), null, 'person', 'Ada and Bea liked.');

-- Ada's address makes a call before she goes
select set_config('cherishly.key_call', '', true);
select public.assistant_view(current_setting('t.adakey'));
select t.as_user('00000000-0000-4000-8000-000000830011');
set local role authenticated;
select public.delete_my_account();
reset role;

select t.ok(not exists (select 1 from public.households where id = current_setting('t.ada')), 'the whole profile is gone');
select t.ok(exists (select 1 from public.activity where household_id = current_setting('t.cal') and text = 'Someone who left liked.'),
            'a line that started with their names now starts with someone who left');
select t.ok(exists (select 1 from public.activity where household_id = current_setting('t.cal')
                    and text = 'Cal said yes to someone who left. Your chat is open.'),
            'a line keeps the name of the member who wrote it');
select t.ok(exists (select 1 from public.activity where household_id = current_setting('t.cal')
                    and text = 'Cal liked on someone who left''s listing.')
        and exists (select 1 from public.activity where household_id = current_setting('t.cal')
                    and text = 'Cal blocked someone who left.'), 'the partner without a login goes with the profile');
select t.ok(exists (select 1 from public.activity where household_id = current_setting('t.cal') and text = 'Cal unblocked Ada and Bea.'),
            'a line about an unblock is not one that is changed');
select t.ok(exists (select 1 from public.activity where household_id = current_setting('t.dov')
                    and text = 'Dov blocked someone who left and Bea.')
        and exists (select 1 from public.activity where household_id = current_setting('t.dov') and text = 'Dov blocked Bea.'),
            'where another profile met has a Bea too, Bea stays: only Ada is unambiguous there');
select t.ok(exists (select 1 from public.activity where household_id = current_setting('t.rae') and text = 'Ada and Bea liked.'),
            'a profile that never met theirs is not touched');
select t.ok(not exists (select 1 from private.key_calls where key_hash = private.key_hash(current_setting('t.adakey'))),
            'a deleted account''s address takes its counted calls with it');

select t.ok(private.line_without_names('Ada and Bea liked.', null, false, array['Ada']) = 'Someone who left and Bea liked.',
            'one name of a profile''s list');
select t.ok(private.line_without_names('Cal said yes, as friends, to Ada. Your chat is open.', 'Cal', true, array['Ada'])
              = 'Cal said yes, as friends, to someone who left. Your chat is open.', 'an answer as friends');
select t.ok(private.line_without_names('Cal said not this time to Ada, Bea and Cleo.', 'Cal', true, array['Bea'])
              = 'Cal said not this time to Ada, someone who left and Cleo.', 'a name in the middle of a list');
select t.ok(private.line_without_names('Cal reported J.R. (the second).', 'Cal', true, array['J.R. (the second)'])
              = 'Cal reported someone who left.', 'a name with dots and brackets is taken as it is written');
select t.ok(private.line_without_names('Ann and Anna-Lena liked.', null, false, array['Anna']) = 'Ann and Anna-Lena liked.',
            'only whole names of the list');
select t.ok(private.line_without_names('Ada changed the picture.', 'Ada', true, array['Ada']) = 'Ada changed the picture.'
        and private.line_without_names('Carl blocked Ada.', 'Cal', true, array['Ada']) = 'Carl blocked Ada.',
            'a line that names no other profile, or whose writer is not the one given, is left alone');
select t.ok(not private.forgettable_name('Your') and not private.forgettable_name('liked')
        and not private.forgettable_name('A') and private.forgettable_name('Ada'),
            'a name that is one letter or a word of the lines is never taken out');
select t.ok(not private.forgettable_name('Anna and Ben') and not private.forgettable_name('Anna, Ben')
        and private.forgettable_name('Anna-Ben') and private.forgettable_name('Ben Andersen'),
            'nor a name that reads as a list of names, which could rewrite the lines about another profile');

select t.ok(private.forget_names('Ann and Anna met Anna-Lena.', array['Anna'], 'someone who left') = 'Ann and someone who left met Anna-Lena.',
            'free text: only whole names are replaced');
select t.ok(private.forget_names('Carl liked on Anna''s listing.', array['Anna'], 'someone who left', 'Carl') = 'Carl liked on someone who left''s listing.',
            'free text: a name before ''s is replaced too');
select t.ok(private.forget_names('A line with Al in it.', array['A'], 'someone who left') = 'A line with Al in it.',
            'free text: a one-letter name is left alone');

-- ---------------------------------------------------------------------------------------------
-- a mail with an idempotency key. Only where pg_net is a stand-in that never sends (a test copy
-- with a stand-in vault) is the request made and read back; elsewhere nothing is asked of pg_net.

do $$
declare
  v_keyed bigint;
  v_plain bigint;
begin
  if to_regclass('net._http_response') is null and to_regclass('vault.secrets') is not null then
    -- a real vault takes a secret only through its own function; a stand-in is a plain table
    if to_regprocedure('vault.create_secret(text, text, text, uuid)') is not null then
      if not exists (select 1 from vault.secrets s where s.name = 'resend_send_key') then
        perform vault.create_secret('re_test_83', 'resend_send_key');
      end if;
    else
      execute $q$insert into vault.secrets (name, secret) values ('resend_send_key', 're_test_83') on conflict (name) do nothing$q$;
    end if;
    v_keyed := private.send_email('key83@test.invalid', 's', 'h', 't', 'cherishly-test-83');
    v_plain := private.send_email('key83@test.invalid', 's', 'h', 't');
    perform t.ok((select q.headers ->> 'Idempotency-Key' = 'cherishly-test-83' from net.http_request_queue q where q.id = v_keyed),
                 'a mail with a key carries it as the Idempotency-Key header');
    perform t.ok((select not (q.headers ? 'Idempotency-Key') and q.headers ? 'Authorization'
                  from net.http_request_queue q where q.id = v_plain), 'a mail without one is sent as before');
  end if;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- a call in a read-only transaction (PostgREST runs a GET that way) could not write its row, so
-- an assistant address is refused there. Last, because nothing can be written after it.

select set_config('cherishly.key_call', '', true);
set transaction read only;
select t.refused($q$select public.my_settings(current_setting('t.lkey'))$q$, 'read_only_call',
                 'a read-only call with an assistant address is refused');

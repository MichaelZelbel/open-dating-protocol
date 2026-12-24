-- Leaving, and deleting everything (0108): what stays with the people somebody wrote with, what stays
-- in a profile when one of its people goes, whose the account is then, when leaving is refused, and
-- coming back. The work at the home is tested in odp-managed/last-member-retire.test.ts.

grant usage on schema t to service_role;
delete from private.chat_copies where household_id not in (select hh from t.before);

-- Helpers --------------------------------------------------------------------------------------------

create function t.account(id uuid, did text, managed boolean) returns void language plpgsql as $$
begin
  if managed then
    insert into public.odp_managed_accounts (user_id, did, handle, encrypted_secret)
    values (id, did, substr(did, 9, 12) || '.test.invalid', 'sealed for ' || did);
  else
    perform public.connect_odp_account(id, did);
  end if;
  insert into public.odp_profile_links (household_id, did, profile_uri, listing_uri, author_user_id)
  values (private.household_of(t.person(id)), did,
    'at:space/' || did || '/com.opendatingprotocol.datingSpace/profile/' || did || '/com.opendatingprotocol.profile/self',
    'at:space/' || did || '/com.opendatingprotocol.datingSpace/profile/' || did || '/com.opendatingprotocol.listing/2222222222222', id);
  insert into public.odp_member_links (person_id, household_id, member_key)
  select p.id, p.household_id, 'key-' || lower(p.name) from public.people p where p.household_id = private.household_of(t.person(account.id))
  on conflict (person_id) do nothing;
  -- the member's app reads the account at once: before that nobody sees the profile (67_block_first.sql)
  if not managed then perform private.chats_were_read(private.household_of(t.person(id)), did); end if;
end
$$;
create function t.hh(id uuid) returns text language sql stable as $$ select private.household_of(t.person(id)) $$;
create function t.single(id uuid, words text) returns void language plpgsql as $$
begin
  perform t.as_user(id);
  set local role authenticated;
  perform public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
    t.listing(array['women', 'men', 'couples'], array['dating', 'meet_couple'], array['vrchat'], words));
  reset role;
end $$;
create function t.couple(id uuid, partner_id uuid, partner text, words text) returns void language plpgsql as $$
declare token text; begin
  perform t.as_user(id);
  set local role authenticated;
  perform public.finish_wizard(jsonb_build_object('kind', 'couple', 'me', '{"genders":["Man"]}'::jsonb,
      'partners', jsonb_build_array(jsonb_build_object('name', partner, 'genders', '["Woman"]'::jsonb))),
    t.listing(array['women'], array['social', 'invite_single'], array['vrchat'], words));
  token := public.my_invites() -> 0 ->> 'token';
  perform t.as_user(partner_id);
  perform public.accept_invite(token);
  reset role;
end $$;
create function t.checked() returns void language plpgsql as $$
begin -- published profiles count as checked: the 30-second window cannot pass inside one transaction
  delete from private.profile_checks;
  if to_regclass('private.publish_guards') is not null then execute 'delete from private.publish_guards'; end if;
end $$;
create function t.match(liker uuid, headline_liked text, liked uuid, words text) returns text language plpgsql as $$
declare lk text; begin
  perform t.as_user(liker);
  set local role authenticated;
  lk := public.send_like((select l.id from public.listings l where l.headline = headline_liked), words) ->> 'id';
  perform t.as_user(liked);
  perform public.answer_like(lk, 'yes');
  reset role;
  return (select c.id from public.conversations c where t.hh(liker) in (c.household_a, c.household_b) and t.hh(liked) in (c.household_a, c.household_b));
end $$;
create function t.say(id uuid, cid text, words text) returns void language plpgsql as $$
begin perform t.as_user(id); set local role authenticated; perform public.send_message(cid, words); reset role; end $$;
create function t.earlier(id uuid) returns jsonb language plpgsql as $$
declare r jsonb; begin
  perform t.as_user(id); set local role authenticated; r := public.list_earlier_chats(); reset role; return r;
end $$;
create function t.old(id uuid, chat text) returns jsonb language plpgsql as $$
declare r jsonb; begin
  perform t.as_user(id); set local role authenticated; r := public.read_earlier_chat(chat); reset role; return r;
end $$;
create function t.open_chats(id uuid) returns jsonb language plpgsql as $$
declare r jsonb; begin
  perform t.as_user(id); set local role authenticated; r := public.list_conversations(); reset role; return r;
end $$;
create function t.read(id uuid, cid text) returns jsonb language plpgsql as $$
declare r jsonb; begin
  perform t.as_user(id); set local role authenticated; r := public.read_messages(cid, null, null, 200); reset role; return r;
end $$;
create function t.leaving(id uuid) returns jsonb language plpgsql as $$
declare r jsonb; begin
  set local role service_role; r := public.leaving_of_member(id); reset role; return r;
end $$;
create function t.leave(id uuid) returns void language plpgsql as $$
begin perform t.as_user(id); set local role authenticated; perform public.leave_cherishly(); reset role; end $$;
create function t.delete_account(id uuid) returns void language plpgsql as $$
begin perform t.as_user(id); set local role authenticated; perform public.delete_my_account(); reset role; end $$;
create function t.words(chat jsonb) returns text[] language sql immutable as $$
  select coalesce(array_agg(m ->> 'text' order by n), '{}') from jsonb_array_elements(chat -> 'messages') with ordinality x (m, n)
$$;
-- The lines of this file are written at one moment, so their order says nothing.
create function t.all_of(words text[]) returns text language sql immutable as $$ select (select array_agg(w order by w) from unnest(words) w)::text $$;
create function t.fields(j jsonb) returns text[] language sql immutable as $$
  with recursive all_of (k, v) as (
    select null::text, j
    union all
    select x.k, x.v from all_of a cross join lateral (
      select e.key as k, e.value as v from jsonb_each(case when jsonb_typeof(a.v) = 'object' then a.v else '{}' end) e
      union all
      select null, i.value from jsonb_array_elements(case when jsonb_typeof(a.v) = 'array' then a.v else '[]' end) i) x)
  select coalesce(array_agg(distinct k order by k), '{}') from all_of where k is not null
$$;
-- What the home would hold after the writer has written everything that waits: the records by name.
create temp table home (did text, key text, record jsonb, primary key (did, key));
grant select on home to authenticated;
create function t.write_all(id uuid) returns void language sql as $$
  insert into home
  select l.did, c.entry ->> 'key', c.entry -> 'record' from public.odp_profile_links l
  join private.chat_copies e on e.household_id = l.household_id cross join lateral (select private.chat_copy_json(e) as entry) c
  where l.household_id = t.hh($1)
  on conflict (did, key) do update set record = excluded.record;
  delete from private.chat_copies where household_id = t.hh($1);
$$;
-- What the member's app brings in from there after they came back.
create function t.bring(id uuid, d text) returns void language plpgsql as $$
begin
  perform t.as_user(id);
  set local role authenticated;
  perform public.bring_chats(d, (select coalesce(jsonb_agg(h.record || jsonb_build_object('key', h.key)), '[]') from home h where h.did = d and not h.record ? 'text'));
  perform public.connect_my_chats(d);
  perform public.bring_chat_messages(d, (select coalesce(jsonb_agg(h.record || jsonb_build_object('key', h.key)), '[]') from home h where h.did = d and h.record ? 'text'),
    jsonb_build_object('newest', (select max(h.key) from home h where h.did = d and h.record ? 'text'), 'rest', null, 'whole', true));
  perform public.connect_my_chats(d);
  reset role;
end $$;
create function t.a() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000066a1'::uuid $$;
create function t.b() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000066b1'::uuid $$;
create function t.c() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000066c1'::uuid $$;
create function t.c2() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000066c2'::uuid $$;
create function t.d() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000066d1'::uuid $$;
create function t.e() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000066e1'::uuid $$;
create function t.e2() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000066e2'::uuid $$;
create function t.block(id uuid, other uuid) returns void language plpgsql as $$
begin perform t.as_user(id); set local role authenticated; perform public.block_household(t.hh(other), null); reset role; end $$;
create function t.browses(id uuid, other uuid) returns boolean language sql stable as $$ select private.sees_household(t.person(id), t.hh(other)) $$;
grant execute on all functions in schema t to anon, authenticated, service_role;

-- Anna, Ben, Dora, and two couples: Carl with Cleo, Eli with Fay --------------------------------------

select t.user(t.a(), 'anna66@test.invalid', 'Annabella', 31);
select t.user(t.b(), 'ben66@test.invalid', 'Benedict', 35);
select t.user(t.c(), 'carl66@test.invalid', 'Carlton', 35);
select t.user(t.c2(), 'cleo66@test.invalid', 'Cleopatra', 33);
select t.user(t.d(), 'dora66@test.invalid', 'Dorothea', 30);
select t.user(t.e(), 'eli66@test.invalid', 'Elisabeth', 36);
select t.user(t.e2(), 'fay66@test.invalid', 'Fayette', 34);
select t.single(t.a(), 'Anna66 in VR');
select t.single(t.b(), 'Ben66 in VR');
select t.single(t.d(), 'Dora66 in VR');
select t.couple(t.c(), t.c2(), 'Cleopatra', 'The two of us 66');
select t.couple(t.e(), t.e2(), 'Fayette', 'We are two 66');
select t.account(t.a(), 'did:plc:annaaaaaaaaaaaaaaaaaaaaa', true);
select t.account(t.b(), 'did:plc:benaaaaaaaaaaaaaaaaaaaaa', true);
select t.account(t.d(), 'did:plc:doraaaaaaaaaaaaaaaaaaaaa', false);
select t.account(t.c(), 'did:plc:carlaaaaaaaaaaaaaaaaaaaa', true);
select t.account(t.e(), 'did:plc:eliaaaaaaaaaaaaaaaaaaaaa', false);
select t.checked();

select set_config('t.ab', t.match(t.b(), 'Anna66 in VR', t.a(), 'Hello Anna, shall we go for a walk?'), false);
select t.say(t.a(), current_setting('t.ab'), 'I would like that.');
select t.say(t.b(), current_setting('t.ab'), 'I am Benedict, by the way.');
select set_config('t.ad', t.match(t.d(), 'Anna66 in VR', t.a(), 'Hello Anna, I like your profile.'), false);
select set_config('t.ac', t.match(t.c2(), 'Anna66 in VR', t.a(), 'Hello from the two of us, Anna.'), false);
select t.say(t.c(), current_setting('t.ac'), 'And this is him.');
select t.say(t.a(), current_setting('t.ac'), 'Nice to meet you both.');
select set_config('t.ae', t.match(t.e(), 'Anna66 in VR', t.a(), 'Hello Anna, we are new here.'), false);
select t.say(t.e2(), current_setting('t.ae'), 'We both are.');

-- What stands in the way of leaving --------------------------------------------------------------------

select t.ok(t.leaving(t.b()) = jsonb_build_object('alone', true, 'account', 'managed', 'waiting', 4), 'the page is told what waits');
select t.ok(t.leaving(t.c()) ->> 'alone' = 'false' and t.leaving(t.c2()) ->> 'account' = 'someone_else', 'and who is not alone, or has no account of their own');
select t.ok(t.leaving(t.d()) ->> 'account' = 'own', 'and whose account is their own');
update public.odp_managed_accounts set own_password_at = now() where user_id = t.b();
select t.ok(t.leaving(t.b()) ->> 'account' = 'own_password', 'or was closed to this app');
update public.odp_managed_accounts set own_password_at = null where user_id = t.b();
select t.refused(format('select t.leave(%L)', t.b()), 'copies_waiting', 'nobody leaves while a message is not in their account');
select t.refused(format('select t.leave(%L)', t.c()), 'no_own_account', 'nor with somebody else in the profile');
select t.write_all(t.b());
select t.refused(format('select t.leave(%L)', t.b()), 'still_shown', 'nor before the profile is off the app');
select t.ok(t.hh(t.b()) is not null and jsonb_array_length(t.open_chats(t.a())) = 4, 'a refusal changes nothing');
-- the profile is hidden before the last step; whoever stays after all has it as it was
savepoint hidden;
create temp table ben_was as select to_jsonb(h) - 'last_active' as profile, (select jsonb_agg(to_jsonb(p) order by p.id) from public.people p where p.household_id = h.id) as people,
  (select jsonb_agg(to_jsonb(l) - 'status' order by l.id) from public.listings l where l.household_id = h.id) as listings
  from public.households h where h.id = t.hh(t.b());
select t.ok(t.browses(t.a(), t.b()), 'Anna sees Ben');
select public.hide_odp_profile(t.hh(t.b()));
select t.ok(not exists (select 1 from public.listings l where l.household_id = t.hh(t.b()) and l.status = 'on')
        and not exists (select 1 from public.odp_profile_links l where l.household_id = t.hh(t.b()) and l.active), 'then nobody finds him');
select t.ok((select (w.profile, w.people, w.listings) = (to_jsonb(h) - 'last_active', (select jsonb_agg(to_jsonb(p) order by p.id) from public.people p where p.household_id = h.id),
  (select jsonb_agg(to_jsonb(l) - 'status' order by l.id) from public.listings l where l.household_id = h.id)) from ben_was w, public.households h where h.id = t.hh(t.b())), 'and not a word of his profile is changed');
rollback to savepoint hidden;

-- Nobody writes copies while everything is deleted
select t.ok(private.lease_chat_copies(t.hh(t.a())) ->> 'claim' is not null and not public.hold_chat_copies(t.a()), 'a writer at work is waited for');
update private.chat_copy_accounts set lease_until = now() - interval '1 second' where household_id = t.hh(t.a());
select t.ok(public.hold_chat_copies(t.a()) and public.hold_chat_copies(t.a()), 'then the hold is there, and can be asked for again');
select t.ok(public.claim_chat_copies(t.a()) ->> 'user_id' is distinct from t.a()::text, 'and no writer gets anything');
update private.chat_copy_accounts set lease_until = null where household_id = t.hh(t.a());

-- Anna blocks Dora, who then leaves and comes back with the same account ----------------------------------

select t.write_all(t.d());
savepoint her_block;
select t.block(t.a(), t.d());
select t.ok(jsonb_array_length(t.open_chats(t.a())) = 3 and t.earlier(t.a()) = '[]', 'Anna blocks Dora: the chat is gone from her lists');
select public.hide_odp_profile(t.hh(t.d()));
select set_config('t.dora', t.hh(t.d()), false);
select t.leave(t.d());
select t.ok(t.earlier(t.a()) = '[]' and jsonb_array_length(t.open_chats(t.a())) = 3, 'it does not come back when Dora leaves');
select t.ok(not exists (select 1 from private.chat_halves h where to_jsonb(h)::text ~ current_setting('t.dora')), 'and nothing kept of it names her profile');
select t.user(t.d(), 'dora66@test.invalid', 'Dodo', 30);
select t.single(t.d(), 'Dora66 is back');
select t.account(t.d(), 'did:plc:doraaaaaaaaaaaaaaaaaaaaa', false);
select t.checked();
select t.ok(t.browses(t.a(), t.d()), 'before her chats are here nobody can know her');
select t.bring(t.d(), 'did:plc:doraaaaaaaaaaaaaaaaaaaaa');
select t.ok(private.blocked_between(t.hh(t.a()), t.hh(t.d())) and not t.browses(t.a(), t.d()) and not t.browses(t.d(), t.a()), 'then the block holds again, both ways');
select t.ok(jsonb_array_length(t.open_chats(t.a())) = 3 and t.open_chats(t.d()) = '[]' and jsonb_array_length(t.earlier(t.d())) = 1, 'and the chat stays closed');
rollback to savepoint her_block;

-- Ben leaves -----------------------------------------------------------------------------------------

select set_config('t.before', t.words(t.read(t.a(), current_setting('t.ab')))::text, false);
select set_config('t.ben', t.hh(t.b()) || '|' || t.person(t.b()), false);

-- a profile that is deleted by hand, or by anything that does not know of chats, leaves them behind as well
savepoint by_hand;
select set_config('t.ben_hh', t.hh(t.b()), false);
delete from public.people where household_id = current_setting('t.ben_hh');
delete from public.households where id = current_setting('t.ben_hh');
select t.ok(jsonb_array_length(t.earlier(t.a())) = 1 and t.words(t.old(t.a(), t.earlier(t.a()) -> 0 ->> 'id'))::text = current_setting('t.before'), 'whatever deletes a profile, the other side keeps the words');
select t.ok(not exists (select 1 from private.chat_halves h where to_jsonb(h)::text ~ current_setting('t.ben')), 'and nothing kept of the chat names it');
rollback to savepoint by_hand;

select public.hide_odp_profile(t.hh(t.b()));
select t.leave(t.b());
select t.ok(not exists (select 1 from auth.users where id = t.b()) and not exists (select 1 from public.odp_managed_accounts where user_id = t.b())
        and not exists (select 1 from public.odp_profile_links where did = 'did:plc:benaaaaaaaaaaaaaaaaaaaaa')
        and not exists (select 1 from public.people where id = split_part(current_setting('t.ben'), '|', 2)), 'nothing here opens or names his account');
create temp table left_chat as select t.earlier(t.a()) -> 0 as row, t.old(t.a(), t.earlier(t.a()) -> 0 ->> 'id') as chat;
select t.ok(jsonb_array_length(t.earlier(t.a())) = 1 and jsonb_array_length(t.open_chats(t.a())) = 3, 'his chat is only to be read');
select t.ok((select t.words(chat)::text = current_setting('t.before') from left_chat), 'with every word');
select t.ok((select (row || chat)::text !~* ('benna|benaaa|key-ben|' || current_setting('t.ben') || '|' || current_setting('t.ab')) from left_chat), 'without his name, account or chat number');
select t.ok((select replace((row || chat)::text, 'I am Benedict, by the way.', '') !~* 'bened' from left_chat), 'but for the words he wrote himself');
select t.ok(not exists (select 1 from private.chat_halves h where h.household_id = t.hh(t.a()) and h.speakers::text ~ current_setting('t.ben'))
        and not exists (select 1 from private.kept_messages k where k.person_id ~ current_setting('t.ben')), 'nor is any of it kept beside them');

-- Dora deletes everything: Anna sees the same
select t.delete_account(t.d());
select t.ok(jsonb_array_length(t.earlier(t.a())) = 2 and (t.earlier(t.a()))::text !~* 'doro|doraaa', 'deleting everything leaves the text too');

-- and so does the chat of somebody who blocked her in another app
select t.write_all(t.c());
update private.chat_halves set secret_at = now() - interval '1 hour' where household_id not in (select hh from t.before);
update home set record = (record - 'mine') || '{"blocked": true}' where did = 'did:plc:carlaaaaaaaaaaaaaaaaaaaa' and not record ? 'text';
savepoint blocked_her;
select t.bring(t.c(), 'did:plc:carlaaaaaaaaaaaaaaaaaaaa');
select t.ok(jsonb_array_length(t.earlier(t.a())) = 3 and (select count(distinct t.fields(r - 'last_message')) = 1 from jsonb_array_elements(t.earlier(t.a())) r), 'a chat that was blocked looks the same in the list');
select t.ok((select count(distinct t.fields(t.old(t.a(), r ->> 'id') -> 'conversation')) = 1 from jsonb_array_elements(t.earlier(t.a())) r), 'and when it is read');
rollback to savepoint blocked_her;

-- Ben comes back with the same account ------------------------------------------------------------------

create function t.ben_returns() returns void language plpgsql as $$
begin
  perform t.user(t.b(), 'ben66@test.invalid', 'Benno', 35);
  perform t.single(t.b(), 'Ben66 is back');
  perform t.account(t.b(), 'did:plc:benaaaaaaaaaaaaaaaaaaaaa', false);
  perform t.checked();
  update private.chat_halves set secret_at = now() - interval '1 hour' where household_id not in (select hh from t.before);
  perform t.bring(t.b(), 'did:plc:benaaaaaaaaaaaaaaaaaaaaa');
end $$;
savepoint returns;
select t.ben_returns();
select t.ok(t.open_chats(t.b()) -> 0 -> 'other' ->> 'display_name' = 'Annabella' and exists (
  select 1 from jsonb_array_elements(t.open_chats(t.a())) c where c -> 'other' ->> 'display_name' = 'Benno'), 'the chat opens again');
select t.ok(t.all_of(t.words(t.read(t.b(), t.open_chats(t.b()) -> 0 ->> 'id'))) = t.all_of(current_setting('t.before')::text[]), 'with every word, for him');
select t.ok(t.all_of(t.words(t.read(t.a(), t.open_chats(t.b()) -> 0 ->> 'id'))) = t.all_of(current_setting('t.before')::text[]), 'and for her');
rollback to savepoint returns;

-- he had blocked her before he left
savepoint his_block;
update home set record = (record - 'mine') || '{"blocked": true, "ended": true}' where did = 'did:plc:benaaaaaaaaaaaaaaaaaaaaa' and not record ? 'text';
select t.ben_returns();
select t.ok(t.open_chats(t.b()) = '[]' and private.blocked_between(t.hh(t.a()), t.hh(t.b())), 'a block he made goes with him and comes back with him');
select t.ok(not t.browses(t.a(), t.b()), 'and she does not see him');
rollback to savepoint his_block;

-- One of a couple leaves -------------------------------------------------------------------------------

select set_config('t.before', t.words(t.read(t.a(), current_setting('t.ac')))::text, false);
select set_config('t.cleo', t.person(t.c2()), false);
select t.write_all(t.c());
savepoint couple;
select t.ok(public.shared_account(t.c2()) is null, 'the account is not Cleo''s to hand on');
select t.delete_account(t.c2());
select t.ok(t.words(t.read(t.a(), current_setting('t.ac')))::text = current_setting('t.before')
        and t.words(t.read(t.c(), current_setting('t.ac')))::text = current_setting('t.before'), 'the couple''s chat stays whole on both sides');
select t.ok((t.read(t.a(), current_setting('t.ac')) || t.read(t.c(), current_setting('t.ac')))::text !~* ('cleo|' || current_setting('t.cleo')), 'and says no longer who wrote her lines');
select t.ok((select m ->> 'mine' = 'true' and m ->> 'person_id' is null from jsonb_array_elements(t.read(t.c(), current_setting('t.ac')) -> 'messages') m where m ->> 'text' like 'Hello from the two%'), 'they are still the couple''s own');
select t.ok((select array_agg(private.chat_copy_json(e) -> 'record' ->> 'text') = array['Hello from the two of us, Anna.']
               and bool_and(not private.chat_copy_json(e) -> 'record' ? 'person' and (private.chat_copy_json(e) -> 'record' ->> 'mine')::boolean)
             from private.chat_copies e where e.household_id = t.hh(t.c())), 'the account''s own copy is told to forget her as well');
select t.ok(not exists (select 1 from private.chat_halves h where current_setting('t.cleo') = any (h.speakers) or 'key-cleopatra' = any (h.speakers)), 'no number leads to her');
select t.ok(t.leaving(t.c()) = '{"alone": true, "account": "managed", "waiting": 1}', 'Carl is alone in it now');
-- her lines are not taken for his when the chat is only to be read
select private.leave_chats_behind(t.hh(t.a()));
select t.ok((select m ->> 'person' is null from jsonb_array_elements(t.old(t.c(), t.earlier(t.c()) -> 0 ->> 'id') -> 'messages') m where m ->> 'text' like 'Hello from the two%')
        and (select m ->> 'person' = 'Carlton' from jsonb_array_elements(t.old(t.c(), t.earlier(t.c()) -> 0 ->> 'id') -> 'messages') m where m ->> 'text' = 'And this is him.'), 'nor are they his in a chat to read');
rollback to savepoint couple;

-- The one whose account it is leaves: it stays with the other
savepoint owner;
select t.ok(public.shared_account(t.c()) = '{"did": "did:plc:carlaaaaaaaaaaaaaaaaaaaa", "email": "cleo66@test.invalid"}', 'Cleo goes on with the account');
select t.delete_account(t.c());
select t.ok(exists (select 1 from public.odp_managed_accounts m join public.odp_profile_links l on l.author_user_id = m.user_id and l.did = m.did
                    where m.user_id = t.c2() and l.household_id = t.hh(t.c2())), 'its credential and the profile are hers now');
select t.ok(t.leaving(t.c2()) = '{"alone": true, "account": "managed", "waiting": 1}' and private.chat_copies_managed(t.hh(t.c2())), 'its chats are still written, and she can leave with them');
select t.ok(t.words(t.read(t.a(), current_setting('t.ac')))::text = current_setting('t.before'), 'the chat is whole');
rollback to savepoint owner;

-- unless the other has an account already: then the profile starts a new one, with all its chats
savepoint no_heir;
insert into public.odp_managed_accounts (user_id, did, handle, encrypted_secret) values (t.c2(), 'did:plc:cleoaaaaaaaaaaaaaaaaaaaa', 'cleo.test.invalid', 'sealed');
select t.ok(public.shared_account(t.c()) = '{"did": "did:plc:carlaaaaaaaaaaaaaaaaaaaa", "email": null}', 'nobody can go on with it');
select t.delete_account(t.c());
select t.ok(not exists (select 1 from public.odp_profile_links where household_id = t.hh(t.c2())) and t.leaving(t.c2()) -> 'account' = 'null', 'the profile has no account then');
rollback to savepoint no_heir;

-- An account that is the leaver's own goes with them
select t.write_all(t.e());
select t.ok(public.shared_account(t.e()) is null, 'an own account is never handed on');
select set_config('t.eli', t.person(t.e()), false);
select t.delete_account(t.e());
select t.ok((select count(*) from private.chat_copies e where e.household_id = t.hh(t.e2())) = 3, 'the chat and both its lines wait for the couple''s next account');
insert into public.odp_managed_accounts (user_id, did, handle, encrypted_secret) values (t.e2(), 'did:plc:fayaaaaaaaaaaaaaaaaaaaaa', 'fay.test.invalid', 'sealed');
insert into public.odp_profile_links (household_id, did, profile_uri, listing_uri, author_user_id)
select t.hh(t.e2()), d, s || '.profile/self', s || '.listing/2222222222222', t.e2()
from (select d, 'at:space/' || d || '/com.opendatingprotocol.datingSpace/profile/' || d || '/com.opendatingprotocol' as s from (values ('did:plc:fayaaaaaaaaaaaaaaaaaaaaa')) v (d)) x;
select t.ok((select h.peer from private.chat_halves h where h.household_id = t.hh(t.a()) and h.conversation_id = current_setting('t.ae'))
            = (select private.chat_commitment(h.secret, 'did:plc:fayaaaaaaaaaaaaaaaaaaaaa') from private.chat_halves h where h.household_id = t.hh(t.e2())), 'and the other side learns of it');
select t.ok(not exists (select 1 from private.chat_copies e where e.household_id = t.hh(t.e2()) and e.person_id = current_setting('t.eli')), 'without the one who left');
select t.ok(public.connect_odp_account(t.a(), 'did:plc:eliaaaaaaaaaaaaaaaaaaaaa') = 'other_account' and not exists (select 1 from public.odp_profile_links where did = 'did:plc:eliaaaaaaaaaaaaaaaaaaaaa'), 'whose account is free for them to come back with');

-- A partner who had a password of their own there: the account leaves with them too
savepoint own_password;
update public.odp_managed_accounts set own_password_at = now() where user_id = t.c();
select t.ok(public.shared_account(t.c()) is null, 'nor is one with a password of its owner');
select t.delete_account(t.c());
select t.ok(not exists (select 1 from public.odp_profile_links where household_id = t.hh(t.c2())), 'it goes with them');
rollback to savepoint own_password;

-- Nobody gets at any of this from outside
select t.as_user(t.a());
set local role authenticated;
select t.refused('select public.shared_account(auth.uid())', 'permission denied', 'the server''s functions are the server''s');
select t.refused('select public.leaving_of_member(auth.uid())', 'permission denied', 'all of them');
select t.refused('select public.hold_chat_copies(auth.uid())', 'permission denied', 'the hold too');
select t.ok(public.hold_my_chat_copies(), 'a member may hold their own');
select t.refused('select * from private.departures', 'permission denied', 'and nobody reads who left');
reset role;
select t.as_anon();
set local role anon;
select t.refused('select public.leaving_of_member(t.a())', 'permission denied', 'nobody asks about another member');
select t.refused('select public.leave_cherishly()', 'permission denied', 'and leaves nothing');
reset role;

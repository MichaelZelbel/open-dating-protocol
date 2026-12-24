-- A block made in another app holds from the first moment (0107, section 5): who comes in with an account
-- of their own is seen by nobody and sees nobody until every chat of that account was read here and
-- matched. Each case asks the same ways to reach somebody, before and after: Browse (the rows and
-- browse_view), an assistant's search, and a like (the member's, the assistant's, and the bare row).
-- The app's own part is tested in src/lib/open-dating/chat-import.test.ts.

grant usage on schema t to service_role;

-- Helpers --------------------------------------------------------------------------------------------

create function t.anna() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000067a1'::uuid $$;
create function t.ben() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000067b1'::uuid $$;
create function t.vera() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000067e1'::uuid $$;
create function t.cleo() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000067c1'::uuid $$;
create function t.carl() returns uuid language sql immutable as $$ select '00000000-0000-4000-8000-0000000067c2'::uuid $$;
create function t.name(id uuid) returns text language sql immutable as $$
  select case id when t.anna() then 'anna' when t.ben() then 'ben' when t.vera() then 'vera' when t.cleo() then 'cleo' else 'carl' end
$$;
create function t.did(id uuid) returns text language sql immutable as $$ select 'did:plc:' || rpad(t.name(id), 24, 'a') $$;
create function t.hh(id uuid) returns text language sql stable security definer as $$ select private.household_of(t.person(id)) $$;
create function t.listing_id(id uuid) returns text language sql stable security definer as $$
  select l.id from public.listings l where l.household_id = t.hh($1) and l.retired_at is null
$$;
create table t.keys (id uuid primary key, key text);

create function t.checked() returns void language plpgsql as $$
begin -- published profiles count as checked: the 30-second window cannot pass inside one transaction
  delete from private.profile_checks;
  if to_regclass('private.publish_guards') is not null then execute 'delete from private.publish_guards'; end if;
end $$;
-- The profile is linked to the account, and it passed the check every profile waits for (that is not tested here).
create function t.link(id uuid) returns void language sql as $$
  insert into public.odp_profile_links (household_id, did, profile_uri, listing_uri, author_user_id)
  values (t.hh(id), t.did(id),
    'at:space/' || t.did(id) || '/com.opendatingprotocol.datingSpace/profile/' || t.did(id) || '/com.opendatingprotocol.profile/self',
    'at:space/' || t.did(id) || '/com.opendatingprotocol.datingSpace/profile/' || t.did(id) || '/com.opendatingprotocol.listing/2222222222222', id);
  select t.checked();
$$;
create function t.assistant_of(id uuid) returns void language plpgsql as $$
declare k text; begin
  perform t.as_user(id);
  set local role authenticated;
  k := public.rotate_assistant_key();
  perform public.set_mandate('{"browse":true,"send_likes":true}', 10);
  reset role;
  insert into t.keys values (id, k) on conflict on constraint keys_pkey do update set key = excluded.key;
end $$;
-- Everybody here fits everybody, and has an assistant that may look and like.
create function t.profile_of(id uuid) returns void language plpgsql as $$
begin
  perform t.as_user(id);
  set local role authenticated;
  perform public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
    t.listing(array['women', 'men', 'couples'], array['dating', 'meet_couple'], array['vrchat'], initcap(t.name(id)) || '67 in VR'));
  reset role;
  perform t.assistant_of(id);
  perform t.checked();
end $$;
-- Someone arrives with an account of their own, or gets one from the app (`made`: how long ago).
create function t.comes_with_own(id uuid) returns void language plpgsql as $$
begin
  perform t.user(id, t.name(id) || '67@test.invalid', initcap(t.name(id)), 33);
  perform t.ok(public.connect_odp_account(id, t.did(id)) = 'connected', t.name(id) || ' connects');
  perform t.profile_of(id);
  perform t.link(id);
end $$;
create function t.comes_without(id uuid, made interval) returns void language plpgsql as $$
begin
  perform t.user(id, t.name(id) || '67@test.invalid', initcap(t.name(id)), 33);
  perform t.profile_of(id);
  insert into public.odp_managed_accounts (user_id, did, handle, encrypted_secret, created_at)
  values (id, t.did(id), t.name(id) || '67.test.invalid', 'sealed', now() - made);
  perform t.link(id);
end $$;

-- Every way `id` could find or reach `other`: the names of those that work, or 'nothing'.
create function t.reaches(id uuid, other uuid) returns text language plpgsql as $$
declare
  found text[] := '{}';
  target text := t.hh(other);
  listing text := t.listing_id(other);
  me text := t.hh(id);
  k text := (select x.key from t.keys x where x.id = reaches.id);
begin
  perform t.as_user(id);
  set local role authenticated;
  if exists (select 1 from public.listings l where l.household_id = target)
     or exists (select 1 from public.households h where h.id = target)
     or exists (select 1 from public.people p where p.household_id = target) then found := found || 'browse'::text; end if;
  if position(target in (public.browse_view())::text) > 0 then found := found || 'browse_view'::text; end if;
  begin
    perform public.send_like(listing, 'Shall we meet in VRChat this week?');
    raise exception 'sent' using errcode = 'P0099';
  exception when sqlstate 'P0099' then found := found || 'like'::text; when others then null; end;
  perform t.as_anon();
  set local role anon;
  if position(target in (public.assistant_view(k))::text) > 0 then found := found || 'search'::text; end if;
  begin
    perform public.send_like(listing, 'Shall we meet in VRChat this week?', k);
    raise exception 'sent' using errcode = 'P0099';
  exception when sqlstate 'P0099' then found := found || 'assistant like'::text; when others then null; end;
  reset role;
  begin
    insert into public.likes (id, from_household_id, to_household_id, listing_id, reason, sent_via, sent_by)
    values ('lk_bare67', me, target, listing, 'Shall we meet in VRChat this week?', 'person', t.person(id));
    raise exception 'sent' using errcode = 'P0099';
  exception when sqlstate 'P0099' then found := found || 'bare like'::text; when others then null; end;
  return coalesce(nullif(array_to_string(found, ', '), ''), 'nothing');
end $$;
create function t.all_ways() returns text language sql immutable as $$ select 'browse, browse_view, like, search, assistant like, bare like' $$;
create function t.waits(id uuid) returns boolean language plpgsql as $$
declare v jsonb; begin
  perform t.as_user(id); set local role authenticated; v := public.browse_view() -> 'me'; reset role; return coalesce((v -> 'reading')::boolean, false);
end $$;

-- The chat Anna and Ben had in Harbor, as it stands in the account of one of them. It began `hours` ago.
create function t.secret(word text) returns text language sql immutable as $$ select private.base64url(sha256(convert_to(word, 'UTF8'))) $$;
create function t.record(id uuid, blocked boolean default false, hours integer default 1000) returns jsonb language sql stable security definer as $$
  select jsonb_strip_nulls(jsonb_build_object('key', case when record.id = t.anna() then '3kaaaaaaaaaa2' else '3kaaaaaaaaaa3' end,
    'createdAt', private.iso(now() - make_interval(hours => hours)), 'app', 'Harbor', 'kind', 'date',
    'mine', case when not blocked then t.secret(t.name(record.id)) end,
    'own', case when blocked then private.chat_commitment(t.secret(t.name(record.id)), t.did(record.id)) end,
    'blocked', case when blocked then true end, 'ended', case when blocked then true end,
    'peer', private.chat_commitment(t.secret(t.name(o.id)), t.did(o.id))))
  from (select case when record.id = t.anna() then t.ben() else t.anna() end as id) o -- the other one
$$;
-- What the member's app does right after connecting and whenever it starts: the chats, and that this was all.
create function t.reads(id uuid, chats jsonb) returns void language plpgsql as $$
begin
  perform t.as_user(id);
  set local role authenticated;
  if chats <> '[]' then perform public.bring_chats(t.did(id), chats); end if;
  perform public.connect_my_chats(t.did(id), true);
  reset role;
end $$;
-- Strangers may be in the database (a live one is never empty): accounts the app made that were never read
-- are due too, as soon as any chat waits. Only the five of this test are counted; a stranger's account is
-- claimed and left as it is (the claim moves its time to ask again by three minutes, and the transaction
-- is rolled back).
create function t.mine(c jsonb) returns boolean language sql immutable as $$
  select (c ->> 'user_id')::uuid in (t.anna(), t.ben(), t.vera(), t.cleo(), t.carl())
$$;
-- The next account of this test's people that the server is asked to read, or null.
create function t.claim() returns jsonb language plpgsql as $$
declare c jsonb; begin
  loop
    c := public.claim_chat_reading();
    if c is null or t.mine(c) then return c; end if;
  end loop;
end $$;
-- What the server does for accounts the app made: takes one after the other until none is due.
-- `accounts`: what their homes have, by user. Answers whose it read.
create function t.server_reads(accounts jsonb default '{}') returns text language plpgsql as $$
declare c jsonb; who text[] := '{}'; begin
  set local role service_role;
  loop
    c := t.claim();
    exit when c is null;
    who := who || t.name((c ->> 'user_id')::uuid);
    if accounts ? (c ->> 'user_id') then
      perform public.bring_account_chats((c ->> 'user_id')::uuid, c ->> 'did', accounts -> (c ->> 'user_id'));
    end if;
    perform public.finish_chat_reading((c ->> 'user_id')::uuid, c ->> 'did', true);
  end loop;
  reset role;
  return (select coalesce(string_agg(w, ', ' order by w), 'nobody') from unnest(who) w);
end $$;
create function t.chats_of(id uuid) returns integer language plpgsql as $$
declare n integer; begin
  perform t.as_user(id); set local role authenticated; n := jsonb_array_length(public.list_conversations()); reset role; return n;
end $$;
create function t.apart() returns boolean language sql as $$
  select t.reaches(t.anna(), t.ben()) = 'nothing' and t.reaches(t.ben(), t.anna()) = 'nothing' and t.chats_of(t.anna()) = 0 and t.chats_of(t.ben()) = 0
$$;
grant execute on all functions in schema t to anon, authenticated, service_role;

-- Vera has been here for long, with an account the app made; she is anybody else.
select t.comes_without(t.vera(), interval '10 minutes');

-- Only the app's own ways -----------------------------------------------------------------------------

select t.ok(not has_function_privilege('authenticated', x.f, 'execute') and not has_function_privilege('anon', x.f, 'execute')
        and has_function_privilege('service_role', x.f, 'execute'), x.f || ' is the server''s')
from unnest(array['public.claim_chat_reading()', 'public.bring_account_chats(uuid,text,jsonb)', 'public.finish_chat_reading(uuid,text,boolean)']) x (f);

-- Before the account was read --------------------------------------------------------------------------

savepoint nobody_yet;
select t.user(t.anna(), 'anna67@test.invalid', 'Anna', 33);
select public.connect_odp_account(t.anna(), t.did(t.anna()));
select t.profile_of(t.anna());
select t.ok(t.waits(t.anna()) and t.reaches(t.vera(), t.anna()) = 'nothing' and t.reaches(t.anna(), t.vera()) = 'nothing',
  'the profile is hidden from its first moment, before it is linked to the account');
select t.link(t.anna());
select t.ok(t.waits(t.anna()) and not t.waits(t.vera()) and t.reaches(t.vera(), t.anna()) = 'nothing' and t.reaches(t.anna(), t.vera()) = 'nothing',
  'and after it: nobody finds her, and she finds nobody');
select t.ok(not exists (select 1 from public.listings l where l.household_id = t.hh(t.anna()) and l.status <> 'on')
  and t.reaches(t.anna(), t.anna()) ~ '^browse, browse_view', 'her own profile is there for her, and it is on');
select t.as_user(t.anna());
set local role authenticated;
select t.refused(format('select public.send_like(%L, %L)', t.listing_id(t.vera()), 'Shall we meet in VRChat this week?'), 'reading_chats', 'she is told why her like does not go');
select public.bring_chats(t.did(t.anna()), jsonb_build_array(t.record(t.anna())));
select public.connect_my_chats(t.did(t.anna()));
reset role;
select t.ok(t.waits(t.anna()) and t.reaches(t.vera(), t.anna()) = 'nothing', 'one page of chats is not all of them');
select t.reads(t.anna(), jsonb_build_array(t.record(t.anna())));
select t.ok(not t.waits(t.anna()) and t.reaches(t.vera(), t.anna()) = t.all_ways() and t.reaches(t.anna(), t.vera()) = t.all_ways(),
  'once all of them were read she is here like everybody');
-- which reading counts
update private.chat_readings set chats_at = now() - interval '2 days' where household_id = t.hh(t.anna());
select t.ok(t.waits(t.anna()), 'a reading from before the account was connected does not count');
update public.odp_connected_accounts set connected_at = now() - interval '3 days' where user_id = t.anna();
select public.connect_odp_account(t.anna(), t.did(t.anna()));
select t.ok(not t.waits(t.anna()), 'allowing the same account again does not hide her again');
update private.chat_readings set did = 'did:plc:anotheraaaaaaaaaaaaaaaaa' where household_id = t.hh(t.anna());
select t.ok(t.waits(t.anna()), 'nor does the reading of another account');
rollback to savepoint nobody_yet;

-- An account without any chat counts as read when its app says so.
select t.comes_with_own(t.anna());
select t.ok(t.waits(t.anna()), 'she waits');
select t.reads(t.anna(), '[]');
select t.ok(not t.waits(t.anna()) and t.reaches(t.vera(), t.anna()) = t.all_ways(), 'and is here once there was nothing to read');
rollback to savepoint nobody_yet;

-- Both come with their own accounts, and one blocked the other in Harbor, or both ----------------------

create function t.both_come(first uuid, second uuid, anna_blocks boolean, ben_blocks boolean) returns void language plpgsql as $$
declare
  what text := format('%s first, %s', t.name(first), case when anna_blocks and ben_blocks then 'both blocked' when anna_blocks then 'Anna blocked' when ben_blocks then 'Ben blocked' else 'nobody blocked' end);
  chats jsonb := jsonb_build_object(t.anna()::text, jsonb_build_array(t.record(t.anna(), anna_blocks)), t.ben()::text, jsonb_build_array(t.record(t.ben(), ben_blocks)));
begin
  perform t.comes_with_own(first);
  perform t.comes_with_own(second);
  perform t.ok(t.apart() and t.reaches(t.vera(), first) = 'nothing' and t.reaches(first, t.vera()) = 'nothing', what || ': before anything was read');
  perform t.reads(first, chats -> (first::text));
  perform t.ok(t.reaches(t.vera(), first) = t.all_ways() and t.reaches(first, t.vera()) = t.all_ways(), what || ': the first is read and here');
  perform t.ok(t.apart(), what || ': they do not find each other while the second waits');
  perform t.reads(second, chats -> (second::text));
  perform t.ok(t.reaches(t.vera(), second) = t.all_ways(), what || ': the second is here');
  if anna_blocks or ben_blocks then
    perform t.ok(t.apart(), what || ': and they never find each other');
    perform t.reads(first, chats -> (first::text));
    perform t.ok(t.apart(), what || ': nor later');
  else
    perform t.ok(t.reaches(t.anna(), t.ben()) = t.all_ways() and t.reaches(t.ben(), t.anna()) = t.all_ways(), what || ': they find each other');
  end if;
end $$;
do $$
declare o boolean; b integer; begin
  foreach o in array array[true, false] loop
    for b in 0..3 loop
      begin
        perform t.both_come(case when o then t.anna() else t.ben() end, case when o then t.ben() else t.anna() end, b in (1, 3), b in (2, 3));
        raise exception 'done' using errcode = 'P0098';
      exception when sqlstate 'P0098' then null; end;
    end loop;
  end loop;
end $$;

-- A like that was sent, and a chat that was open, when the block arrives --------------------------------

savepoint here_before;
select t.comes_with_own(t.ben());
select t.reads(t.ben(), jsonb_build_array(t.record(t.ben())));
select t.comes_without(t.anna(), interval '5 minutes');
select t.ok(t.server_reads() = 'nobody' and t.reaches(t.ben(), t.anna()) = t.all_ways() and t.reaches(t.anna(), t.ben()) = t.all_ways(), 'they see each other here');
select t.as_user(t.ben());
set local role authenticated;
select set_config('t.like', public.send_like(t.listing_id(t.anna()), 'Shall we meet in VRChat this week?') ->> 'id', true);
reset role;
savepoint a_like;
-- a like of her own she can take back at any time
select t.as_user(t.anna());
set local role authenticated;
select set_config('t.hers', public.send_like(t.listing_id(t.vera()), 'Shall we meet in VRChat this week?') ->> 'id', true);
reset role;
update public.odp_managed_accounts set own_password_at = now() where user_id = t.anna();
select public.connect_odp_account(t.anna(), t.did(t.anna()));
select t.ok(t.waits(t.anna()), 'she waits');
select t.as_user(t.anna());
set local role authenticated;
select t.ok(public.withdraw_like(current_setting('t.hers')) ->> 'status' = 'withdrawn', 'and can take back the like she sent before');
reset role;
rollback to savepoint a_like;
-- Anna now connects the account as her own; in Harbor she had blocked him
update public.odp_managed_accounts set own_password_at = now() where user_id = t.anna();
select public.connect_odp_account(t.anna(), t.did(t.anna()));
select t.ok(t.waits(t.anna()) and t.reaches(t.vera(), t.anna()) = 'nothing', 'who connects a new account is hidden until it was read, a member of long standing too');
select t.reads(t.anna(), jsonb_build_array(t.record(t.anna(), true)));
select t.ok((select k.status = 'withdrawn' from public.likes k where k.id = current_setting('t.like')), 'the like he had sent is taken back');
select t.as_user(t.anna());
set local role authenticated;
select t.ok(not exists (select 1 from public.likes) and position(t.hh(t.ben()) in (public.browse_view())::text) = 0, 'she does not see it');
select t.refused(format('select public.answer_like(%L, %L)', current_setting('t.like'), 'yes'), null, 'and cannot answer it');
reset role;
select t.ok(t.apart(), 'and neither finds the other');
rollback to savepoint a_like;
select t.as_user(t.anna());
set local role authenticated;
select public.answer_like(current_setting('t.like'), 'yes');
reset role;
select t.ok(t.chats_of(t.anna()) = 1 and t.chats_of(t.ben()) = 1, 'or she said yes, and they have a chat here');
update public.odp_managed_accounts set own_password_at = now() where user_id = t.anna();
select public.connect_odp_account(t.anna(), t.did(t.anna()));
select t.reads(t.anna(), jsonb_build_array(t.record(t.anna(), true)));
select t.ok(t.apart() and (select c.closed_at is not null from public.conversations c where c.household_a in (t.hh(t.anna()), t.hh(t.ben()))), 'then the chat ends');
select t.as_user(t.ben());
set local role authenticated;
select t.refused(format('select public.send_message(%L, %L)', (select c.id from public.conversations c), 'Hello?'), null, 'and he cannot write in it');
reset role;
rollback to savepoint here_before;

-- Accounts the app made ---------------------------------------------------------------------------------
-- Ben's account was made here a year ago; with it he has used Harbor too. Nobody but the server and his own
-- browser can read it, and he is not here.

create function t.app_made_it(anna_blocks boolean, ben_blocks boolean, known boolean) returns void language plpgsql as $$
declare
  what text := format('an account made here, %s, %s', case when anna_blocks and ben_blocks then 'both blocked' when anna_blocks then 'Anna blocked' when ben_blocks then 'Ben blocked' else 'nobody blocked' end,
    case when known then 'its chat was read before' else 'never read' end);
  bens jsonb := jsonb_build_object(t.ben()::text, jsonb_build_array(t.record(t.ben(), ben_blocks)));
begin
  perform t.comes_without(t.ben(), interval '1 year');
  if known then
    -- when it was read there was no block yet
    perform t.reads(t.ben(), jsonb_build_array(t.record(t.ben())));
    update private.chat_readings set chats_at = now() - interval '20 days', ask_at = null where household_id = t.hh(t.ben());
    update private.chat_halves set secret_at = now() - interval '20 days' where household_id = t.hh(t.ben());
  end if;
  perform t.ok(t.reaches(t.vera(), t.ben()) = t.all_ways() and t.reaches(t.ben(), t.vera()) = t.all_ways(), what || ': he is not hidden');
  perform t.ok(t.server_reads() = 'nobody', what || ': and nobody has to read his account');
  perform t.comes_with_own(t.anna());
  perform t.ok(t.apart(), what || ': before hers was read');
  perform t.reads(t.anna(), jsonb_build_array(t.record(t.anna(), anna_blocks)));
  if known and anna_blocks then
    perform t.ok(t.apart() and t.server_reads(bens) = 'nobody', what || ': his half is here, so it is clear at once');
  else
    perform t.ok(t.apart(), what || ': she is here, and they do not find each other before his was read again');
    perform t.ok(t.reaches(t.vera(), t.anna()) = t.all_ways() and t.reaches(t.vera(), t.ben()) = t.all_ways()
      and t.reaches(t.anna(), t.vera()) = t.all_ways(), what || ': everybody else finds both');
    perform t.ok(t.server_reads(bens) = 'ben', what || ': the server reads his account, and nobody else''s');
  end if;
  if anna_blocks or ben_blocks then perform t.ok(t.apart(), what || ': then they are kept apart for good');
  else
    perform t.ok(t.reaches(t.anna(), t.ben()) = t.all_ways() and t.reaches(t.ben(), t.anna()) = t.all_ways(), what || ': then they find each other');
  end if;
  perform t.ok(t.server_reads(bens) = 'nobody', what || ': once is enough');
end $$;
do $$
declare k boolean; b integer; begin
  foreach k in array array[true, false] loop
    for b in 0..3 loop
      begin
        perform t.app_made_it(b in (1, 3), b in (2, 3), k);
        raise exception 'done' using errcode = 'P0098';
      exception when sqlstate 'P0098' then null; end;
    end loop;
  end loop;
end $$;

-- One of the two commitments says enough, as with every block: his half is known here, and hers fits it one way only.
savepoint one_way;
select t.comes_without(t.ben(), interval '1 year');
select t.reads(t.ben(), jsonb_build_array(t.record(t.ben())));
update private.chat_readings set chats_at = now() - interval '20 days', ask_at = null where household_id = t.hh(t.ben());
select t.comes_with_own(t.anna());
savepoint which_way;
select t.reads(t.anna(), jsonb_build_array(t.record(t.anna()) || jsonb_build_object('peer', t.secret('another'))));
select t.ok(t.apart() and t.server_reads(jsonb_build_object(t.ben()::text, jsonb_build_array(t.record(t.ben(), true)))) = 'ben' and t.apart(), 'she changed whom it was with');
rollback to savepoint which_way;
select t.reads(t.anna(), jsonb_build_array(t.record(t.anna()) || jsonb_build_object('mine', t.secret('another'))));
select t.ok(t.apart() and t.server_reads(jsonb_build_object(t.ben()::text, jsonb_build_array(t.record(t.ben(), true)))) = 'ben' and t.apart(), 'or her own secret');
rollback to savepoint one_way;

-- A chat that would open does not before that either.
create function t.lines(id uuid) returns void language plpgsql as $$
begin
  perform t.as_user(id);
  set local role authenticated;
  perform public.bring_chat_messages(t.did(id), jsonb_build_array(jsonb_build_object('key', '3kbbbbbbbbbb2', 'chat', t.record(id) ->> 'key', 'mine', id = t.anna(),
    'text', 'See you on Friday!', 'createdAt', to_char(now() at time zone 'UTC' - interval '900 hours', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'via', 'person')), '{"newest": "3kbbbbbbbbbb2", "rest": null, "whole": true}');
  perform public.connect_my_chats(t.did(id));
  reset role;
end $$;
select t.comes_without(t.ben(), interval '1 year');
select t.reads(t.ben(), jsonb_build_array(t.record(t.ben()))), t.lines(t.ben());
update private.chat_readings set chats_at = now() - interval '20 days', ask_at = null where household_id = t.hh(t.ben());
select t.comes_with_own(t.anna());
select t.reads(t.anna(), jsonb_build_array(t.record(t.anna()))), t.lines(t.anna());
select t.ok(t.apart(), 'their chat waits as well');
savepoint both_ways;
select t.ok(t.server_reads(jsonb_build_object(t.ben()::text, jsonb_build_array(t.record(t.ben(), true)))) = 'ben' and t.apart(), 'he had blocked her: it never opens');
rollback to savepoint both_ways;
select t.ok(t.server_reads(jsonb_build_object(t.ben()::text, jsonb_build_array(t.record(t.ben())))) = 'ben'
  and t.chats_of(t.anna()) = 1 and t.chats_of(t.ben()) = 1, 'he had not: it opens');
rollback to savepoint both_ways;

-- Who reads, and when -----------------------------------------------------------------------------------

set local role service_role;
select t.ok(t.claim() ->> 'user_id' = t.ben()::text and t.claim() is null, 'one reader gets an account');
select public.finish_chat_reading(t.ben(), t.did(t.ben()), false);
select t.ok(t.claim() is null, 'a home that did not answer is asked again later');
reset role;
select t.ok(t.apart() and (select r.ask_at between now() + interval '1 minute' and now() + interval '5 minutes' from private.chat_readings r where r.household_id = t.hh(t.ben())),
  'in a minute, and until then they do not find each other');
update private.chat_readings set ask_at = now() - interval '1 second' where household_id = t.hh(t.ben());
savepoint his_password;
update public.odp_managed_accounts set own_password_at = now() where user_id = t.ben();
select t.ok(t.server_reads() = 'nobody' and t.apart() and t.reaches(t.vera(), t.ben()) = t.all_ways(),
  'with a password of his own only he can have it read: until then only these two do not find each other');
select public.connect_odp_account(t.ben(), t.did(t.ben()));
update private.chat_readings set chats_at = now() - interval '1 day' where household_id = t.hh(t.ben());
select t.ok(t.waits(t.ben()) and t.apart(), 'he allows the app again, and his account is read first');
select t.reads(t.ben(), jsonb_build_array(t.record(t.ben(), true)));
select t.ok(not t.waits(t.ben()) and t.apart() and t.reaches(t.vera(), t.ben()) = t.all_ways(), 'which finds the block');
rollback to savepoint his_password;
select t.refused(format('select public.finish_chat_reading(%L, %L, true)', t.anna(), t.did(t.anna())), 'not_yours', 'the server says nothing of an account that is somebody''s own');
select t.refused(format('select public.finish_chat_reading(%L, %L, true)', t.vera(), t.did(t.ben())), 'not_yours', 'nor of one under another login');
do $$
begin
  delete from private.chat_copies;
  delete from vault.secrets where name in ('chat_copies_key', 'chat_copies_url');
  perform vault.create_secret('a-key-of-this-test', 'chat_copies_key');
  perform vault.create_secret('https://test.invalid/odp-managed', 'chat_copies_url');
  perform t.ok(private.run_chat_copies() is not null, 'the job calls the server for a reading alone');
  perform t.server_reads();
  perform t.ok(private.run_chat_copies() is null, 'and for nothing when all is read');
end $$;
rollback to savepoint here_before;

-- A chat that is older than the last reading by more than a day has shown then, if it was this account's.
select t.comes_without(t.ben(), interval '1 year');
select t.reads(t.ben(), '[]');
update private.chat_readings set chats_at = now() - interval '3 days', ask_at = null where household_id = t.hh(t.ben());
select t.comes_with_own(t.anna());
savepoint how_old;
select t.reads(t.anna(), jsonb_build_array(t.record(t.anna(), true, 24 * 5)));
select t.ok(t.reaches(t.ben(), t.anna()) = t.all_ways() and t.server_reads() = 'nobody', 'an old chat of hers with somebody else keeps nobody from her');
rollback to savepoint how_old;
select t.reads(t.anna(), jsonb_build_array(t.record(t.anna(), true, 24 * 2)));
select t.ok(t.apart() and t.server_reads() = 'ben', 'a chat that began since then can be his (Vera has her account since ten minutes)');
rollback to savepoint here_before;

-- Someone with an account of their own, last read before the chat began ------------------------------------
-- Only his own browser can read it, so he sees her once it has. She is not kept from seeing who is away.

select t.comes_with_own(t.ben());
select t.reads(t.ben(), '[]');
update private.chat_readings set chats_at = now() - interval '5 days' where household_id = t.hh(t.ben());
update public.odp_connected_accounts set connected_at = now() - interval '9 days' where user_id = t.ben();
select t.comes_with_own(t.anna());
savepoint he_was_away;
select t.reads(t.anna(), jsonb_build_array(t.record(t.anna(), true, 48)));
select t.ok(t.reaches(t.ben(), t.anna()) = 'nothing', 'whom she blocked since his last visit does not find her, nor does his assistant');
select t.reads(t.ben(), jsonb_build_array(t.record(t.ben(), false, 48)));
select t.ok(t.apart(), 'and after his next visit they are kept apart for good');
rollback to savepoint he_was_away;
select t.reads(t.anna(), jsonb_build_array(t.record(t.anna(), true, 48)));
select t.reads(t.ben(), '[]');
select t.ok(t.reaches(t.ben(), t.anna()) = t.all_ways() and t.reaches(t.anna(), t.ben()) = t.all_ways(), 'it was somebody else: they find each other');
rollback to savepoint he_was_away;
select t.reads(t.anna(), jsonb_build_array(t.record(t.anna(), false, 48)));
select t.ok(t.reaches(t.ben(), t.anna()) = t.all_ways(), 'a chat she did not block hides her from nobody who has an account of their own');
rollback to savepoint here_before;

-- A couple -------------------------------------------------------------------------------------------------
-- The account of the profile counts, for both of them; what else the partner has does not.

select t.user(t.cleo(), 'cleo67@test.invalid', 'Cleo', 33), t.user(t.carl(), 'carl67@test.invalid', 'Carl', 34);
select public.connect_odp_account(t.cleo(), t.did(t.cleo()));
select t.as_user(t.cleo());
set local role authenticated;
select public.finish_wizard('{"kind":"couple","me":{"genders":["Woman"]},"partners":[{"name":"Carl","genders":["Man"]}]}',
  t.listing(array['women'], array['social', 'invite_single'], array['vrchat'], 'The two of us 67'));
select set_config('t.token', public.my_invites() -> 0 ->> 'token', true);
reset role;
select t.as_user(t.carl());
set local role authenticated;
select public.accept_invite(current_setting('t.token'));
reset role;
savepoint not_linked;
delete from public.odp_connected_accounts where user_id = t.cleo();
select public.connect_odp_account(t.carl(), t.did(t.carl()));
select t.ok(not t.waits(t.cleo()) and not t.waits(t.carl()), 'the partner cannot link the profile to an account of his own, so nothing waits for it');
rollback to savepoint not_linked;
select t.link(t.cleo()), t.assistant_of(t.cleo()), t.assistant_of(t.carl());
select t.ok(t.waits(t.cleo()) and t.waits(t.carl()) and t.reaches(t.vera(), t.carl()) = 'nothing' and t.reaches(t.carl(), t.vera()) = 'nothing', 'the partner waits with her');
select t.reads(t.cleo(), '[]');
select t.ok(not t.waits(t.carl()) and t.reaches(t.vera(), t.carl()) = t.all_ways() and t.reaches(t.carl(), t.vera()) = t.all_ways(), 'and is here with her');
select public.connect_odp_account(t.carl(), t.did(t.carl()));
select t.ok(not t.waits(t.cleo()) and t.reaches(t.vera(), t.cleo()) = t.all_ways(), 'an account of his own, which this profile is not in, hides nobody');

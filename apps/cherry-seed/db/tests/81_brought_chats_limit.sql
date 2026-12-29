-- One member's records cannot keep the server reading everybody else's accounts: an account that was just
-- read is not read again at once, and no account brings in new chats without end.

grant usage on schema t to service_role;

create function t.nr(n integer) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-0000008100' || lpad(n::text, 2, '0'))::uuid $$;
create function t.did(n integer) returns text language sql immutable as $$ select 'did:plc:' || rpad('limit' || translate(n::text, '0123456789', 'abcdefghij'), 24, 'z') $$;
create function t.space(n integer) returns text language sql immutable as $$
  select 'at:space/' || t.did(n) || '/com.opendatingprotocol.datingSpace/profile/' || t.did(n)
$$;
create function t.hh(n integer) returns text language sql stable security definer as $$ select private.household_of(t.person(t.nr(n))) $$;

-- Five members with an account the app made, which was read when they came, and one with their own.
do $$
begin
  for n in 1..6 loop
    perform t.user(t.nr(n), 'limit' || n || '@test.invalid', 'Limit ' || chr(64 + n), 30);
    if n = 6 then perform public.connect_odp_account(t.nr(n), t.did(n)); end if;
    perform t.as_user(t.nr(n));
    set local role authenticated;
    perform public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
      t.listing(array['women', 'men'], array['dating'], array['vrchat'], 'Limit ' || n || ' in VR'));
    reset role;
    if n < 6 then
      insert into public.odp_managed_accounts (user_id, did, handle, encrypted_secret, created_at)
      values (t.nr(n), t.did(n), 'limit' || n || '.test.invalid', 'sealed', now() - interval '3 days');
    end if;
    insert into public.odp_profile_links (household_id, did, profile_uri, listing_uri, author_user_id)
    values (t.hh(n), t.did(n), t.space(n) || '/com.opendatingprotocol.profile/self', t.space(n) || '/com.opendatingprotocol.listing/2222222222222', t.nr(n));
  end loop;
end
$$;

-- The clock cannot move inside one transaction, so everything that was noted moves back instead.
create function t.later(i interval) returns void language sql security definer as $$
  update private.chat_readings r set chats_at = r.chats_at - i, ask_at = r.ask_at - i, chats_from = r.chats_from - i, hour_from = r.hour_from - i;
  update private.chat_halves h set secret_at = h.secret_at - i;
$$;
-- New chats of member 6, as they stand in the account: numbers a to b.
create function t.records(a integer, b integer) returns jsonb language sql stable security definer as $$
  select coalesce(jsonb_agg(jsonb_build_object('key', '3k' || translate(lpad(n::text, 11, '0'), '0123456789', 'abcdefghij'),
    'createdAt', private.iso(now()), 'app', 'Harbor', 'kind', 'date',
    'mine', private.base64url(sha256(convert_to('mine ' || n, 'UTF8'))),
    'peer', private.base64url(sha256(convert_to('peer ' || n, 'UTF8'))))), '[]')
  from generate_series(a, b) n
$$;
create function t.brings(a integer, b integer) returns jsonb language plpgsql as $$
declare answer jsonb; begin
  perform t.as_user(t.nr(6));
  set local role authenticated;
  answer := public.bring_chats(t.did(6), t.records(a, b));
  reset role;
  return answer;
end
$$;
create function t.waiting() returns bigint language sql security definer as $$
  select count(*) from private.chat_readings_due() d where d.household_id = any (array[t.hh(1), t.hh(2), t.hh(3), t.hh(4), t.hh(5)])
$$;
create function t.all_read() returns void language plpgsql as $$
begin
  set local role service_role;
  for n in 1..5 loop perform public.finish_chat_reading(t.nr(n), t.did(n), true); end loop;
  reset role;
end
$$;
create function t.kept() returns bigint language sql security definer as $$ select count(*) from private.chat_halves where household_id = t.hh(6) $$;
grant execute on all functions in schema t to authenticated, service_role;

-- How often one account is read ------------------------------------------------------------------------

select t.all_read();
select t.later(interval '1 day');
select t.ok(t.waiting() = 0, 'nobody has to be read');
select t.brings(1, 1);
select t.ok(t.waiting() = 5, 'a new chat could be with anybody, so everybody is read once');
select t.all_read();
do $$
begin
  for n in 2..5 loop
    perform t.later(interval '2 minutes');
    perform t.brings(n, n);
    perform t.ok(t.waiting() = 0, 'who was read minutes ago is not read again for the next new chat');
  end loop;
end
$$;
select t.later(interval '10 minutes');
select t.ok(t.waiting() = 5, 'but a quarter of an hour later they are: no chat stays unread');

-- How many new chats one account brings ----------------------------------------------------------------

-- the first import takes everything there is, page by page
select t.ok(t.brings(101, 200) = '{"skipped": 0}' and t.brings(201, 300) = '{"skipped": 0}' and t.brings(301, 400) = '{"skipped": 0}',
            'what an account has always held comes in at once');
select t.later(interval '2 days');
select t.ok(t.brings(401, 500) = '{"skipped": 0}' and t.brings(501, 600) = '{"skipped": 0}', 'later many new chats still do');
select set_config('t.kept', t.kept()::text, false);
select t.ok(t.brings(601, 601) = '{"skipped": 1, "safetyPending": true}', 'there is an end to it within the hour');
select t.ok(t.kept() = current_setting('t.kept')::bigint, 'and the chat waits outside');
-- what is not in could be a block: until it is, the profile is not shown
select t.ok((select r.chats_at is null from private.chat_readings r where r.household_id = t.hh(6)), 'the account does not count as read');
select t.ok(t.brings(401, 500) = '{"skipped": 0}', 'what is here already may come again');
select t.later(interval '61 minutes');
select t.ok(t.brings(601, 601) = '{"skipped": 0}' and t.kept() = current_setting('t.kept')::bigint + 1, 'an hour later the next ones come in');

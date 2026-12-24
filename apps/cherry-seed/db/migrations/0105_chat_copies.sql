-- Every message is also kept in both people's own accounts (release 0.14.0).
--
-- A chat is copied into the chat Space of each side's own account (Open Dating Protocol, chapter
-- "Chats": the records com.opendatingprotocol.chat and com.opendatingprotocol.chatMessage). The
-- database never calls a home: it only keeps the list of what still has to be written, and a writer
-- outside (the edge function odp-managed, or the browser of someone whose account Cherishly does not
-- manage) takes entries from it, writes them and says which ones the home confirmed.
--
--   private.chat_halves         one side of one chat: the key of that side's `chat` record, its own
--                               secret and its commitment to the other side. A chat has two of them,
--                               with different keys and different secrets.
--   private.message_keys        the record key of a message, the same in both copies.
--   private.chat_copies         the waiting list: one entry per record of one account. A message is
--                               complete in its entry (text, time, who), so an entry still gets
--                               written after the message, the chat or the other side is gone. The
--                               `chat` record has one entry at most, which says "write what the half
--                               says now"; a change while it is being written raises `rev`, and the
--                               writer's older answer then does not remove it.
--   private.chat_copy_accounts  per account: who is writing now (a lease that ends by itself), and
--                               when to try again after a failure.
--
-- What puts entries in (triggers, so no function of the chat changes):
--   a conversation opens        two halves with new secrets, a `chat` entry for each side
--   a message is added          an entry for each side (also the message a like carried and one an
--                               assistant wrote)
--   someone blocks              the blocker's half loses its secret and is marked blocked; its entry
--                               goes before everything else of that account. The other side's copy
--                               is not touched.
--   a closed chat opens again   both sides get a new pair of secrets. The old secret never comes
--                               back. While the other side still blocks, the chat stays closed and
--                               nothing is written.
--   a profile gets its account  the other sides' commitments to it are computed and written. Until
--                               then its own entries wait.
-- A chat with an example profile gets none of this.
--
-- Who may take entries: claim_chat_copies and finish_chat_copies, the service role alone, for
-- accounts Cherishly manages; my_chat_copies_waiting, claim_my_chat_copies and
-- finish_my_chat_copies, a signed-in person, only for the account they own themself, and only when
-- Cherishly does not manage it, or can no longer sign in to it because the person chose their own
-- password at their home. Nothing else reads these tables.
--
-- Locks are taken in one order everywhere: conversation, half, account, entry. So a block and a
-- message at the same moment wait for each other and never deadlock.
--
-- The migration itself starts copies for every open chat between two profiles that are not examples,
-- with all its messages. A chat that is closed today gets them when it opens again.
--
-- Also here (section 5): which backup home has the member's email address.
--
-- For the release step (nothing of this is done here; until it is, entries wait and nothing is lost):
--   1. a random key, for example `openssl rand -hex 32`, as the function secret ODP_CHAT_COPIES_KEY;
--   2. the same key and the function's address in the vault:
--        select vault.create_secret('<the same key>', 'chat_copies_key');
--        select vault.create_secret('https://<project>.supabase.co/functions/v1/odp-managed', 'chat_copies_url');
--   3. the job:
--        select cron.schedule('chat-copies', '* * * * *', 'select private.run_chat_copies()');

-- ---------------------------------------------------------------------------------------------
-- 1. keys, secrets, commitments

-- A number of 63 bits as a TID, the record key form of the AT Protocol.
create function private.tid(v bigint) returns text
language sql immutable strict set search_path = '' as $$
  select string_agg(substr('234567abcdefghijklmnopqrstuvwxyz', ((v >> (5 * i)) & 31)::integer + 1, 1), '' order by i desc)
  from generate_series(0, 12) as i
$$;
revoke all on function private.tid(bigint) from public, anon, authenticated;

-- The last ten bits of a message's key count up, so two messages of the same microsecond differ.
create sequence private.message_tid_clock as integer minvalue 0 maxvalue 1023 start 0 cycle;
revoke all on sequence private.message_tid_clock from public, anon, authenticated, service_role;

create function private.message_tid(p_at timestamptz) returns text
language sql volatile strict set search_path = '' as $$
  select private.tid(((extract(epoch from p_at) * 1000000)::bigint << 10) | nextval('private.message_tid_clock'))
$$;
revoke all on function private.message_tid(timestamptz) from public, anon, authenticated;

-- The key of a `chat` record is random: the two sides' keys say nothing about each other.
create function private.chat_tid() returns text
language sql volatile set search_path = '' as $$
  select private.tid(('x' || encode(extensions.gen_random_bytes(8), 'hex'))::bit(64)::bigint & 9223372036854775807)
$$;
revoke all on function private.chat_tid() from public, anon, authenticated;

create function private.base64url(b bytea) returns text
language sql immutable strict set search_path = '' as $$
  select rtrim(translate(encode(b, 'base64'), E'+/\n', '-_'), '=')
$$;
revoke all on function private.base64url(bytea) from public, anon, authenticated;

-- The protocol's commitment to the other side: without the secret nobody can test an account
-- against it.
create function private.chat_commitment(p_secret text, p_did text) returns text
language sql immutable strict set search_path = '' as $$
  select private.base64url(sha256(convert_to(
    'com.opendatingprotocol.chat.v1' || E'\n' || p_secret || E'\n' || p_did, 'UTF8')))
$$;
revoke all on function private.chat_commitment(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. tables

create table private.chat_halves (
  household_id text not null references public.households (id) on delete cascade,
  chat_key text not null check (chat_key ~ '^[2-7a-j][2-7a-z]{12}$'),
  -- the chat here; null when the other side is gone (or was never here)
  conversation_id text references public.conversations (id) on delete set null,
  kind text not null,
  created_at timestamptz not null default now(),
  secret text check (secret ~ '^[A-Za-z0-9_-]{43}$'),
  peer text check (peer ~ '^[A-Za-z0-9_-]{43}$'),
  blocked boolean not null default false,
  -- the people of the other side, in the order they first wrote: their place is their number
  speakers text[] not null default '{}',
  primary key (household_id, chat_key),
  unique (conversation_id, household_id),
  check (not (blocked and secret is not null))
);

create table private.message_keys (
  message_id text primary key references public.messages (id) on delete cascade,
  key text not null unique check (key ~ '^[2-7a-j][2-7a-z]{12}$')
);

create table private.chat_copies (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  household_id text not null,
  chat_key text not null,
  -- null: the entry is the `chat` record itself, written from its half
  message_key text,
  mine boolean,
  person_id text,
  speaker smallint check (speaker between 1 and 99),
  via text,
  body text,
  written_at timestamptz,
  urgent boolean not null default false,
  -- a `chat` entry after a new pair of secrets: it may lift a block that stands in the account
  renewed boolean not null default false,
  rev integer not null default 1,
  attempts integer not null default 0,
  next_try_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  foreign key (household_id, chat_key) references private.chat_halves (household_id, chat_key) on delete cascade,
  unique (household_id, message_key),
  check (message_key is null or (mine is not null and body is not null and written_at is not null))
);
create unique index chat_copies_one_chat_entry on private.chat_copies (household_id, chat_key)
  where message_key is null;
create index chat_copies_order on private.chat_copies (household_id, urgent desc, seq);

create table private.chat_copy_accounts (
  household_id text primary key references public.households (id) on delete cascade,
  lease_id uuid unique,
  lease_until timestamptz,
  attempts integer not null default 0,
  next_try_at timestamptz not null default now(),
  -- how the last writer ended: 'ok', 'later' (someone else was busy with the account), 'away' (the
  -- home did not answer), 'signed_out' (the home no longer takes the credential), 'refused'
  last_result text check (last_result in ('ok', 'later', 'away', 'signed_out', 'refused')),
  -- the home no longer takes the credential Cherishly keeps: the server tries again only from then on,
  -- and until it gets in, the owner's browser may write
  server_from timestamptz,
  -- the home and the backup reader the chat Space was last confirmed for
  space text
);
create index chat_copy_accounts_due on private.chat_copy_accounts (next_try_at);

alter table private.chat_halves enable row level security;
alter table private.message_keys enable row level security;
alter table private.chat_copies enable row level security;
alter table private.chat_copy_accounts enable row level security;
revoke all on private.chat_halves, private.message_keys, private.chat_copies, private.chat_copy_accounts
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. what goes on the list

-- An example profile: a made-up one of this app, or one of the protocol's fictional samples.
create function private.is_example(hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.households h where h.id = hh and h.example)
      or exists (select 1 from public.odp_sample_sources s where s.household_id = hh)
$$;
revoke all on function private.is_example(text) from public, anon, authenticated;

-- "Write this chat's record as its half says now."
create function private.queue_chat(hh text, p_chat_key text, p_urgent boolean default false,
  p_renewed boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.chat_copy_accounts (household_id) values (hh) on conflict (household_id) do nothing;
  -- a block does not wait for the end of a pause
  if p_urgent then
    update private.chat_copy_accounts set next_try_at = least(next_try_at, now()) where household_id = hh;
  end if;
  insert into private.chat_copies as e (household_id, chat_key, urgent, renewed)
  values (hh, p_chat_key, p_urgent, p_renewed)
  on conflict (household_id, chat_key) where message_key is null do update
    set rev = e.rev + 1, urgent = e.urgent or excluded.urgent, renewed = e.renewed or excluded.renewed,
        attempts = 0, next_try_at = now();
end
$$;
revoke all on function private.queue_chat(text, text, boolean, boolean) from public, anon, authenticated;

-- A message, once for each side that has a half of the chat. Nothing for a chat without halves.
create function private.queue_message(m public.messages) returns void
language plpgsql security definer set search_path = '' as $$
declare
  h private.chat_halves;
  k text;
  n integer;
begin
  for h in select * from private.chat_halves x where x.conversation_id = m.conversation_id
           order by x.household_id for update loop
    if k is null then
      insert into private.message_keys (message_id, key) values (m.id, private.message_tid(m.created_at))
      on conflict (message_id) do nothing;
      select x.key into k from private.message_keys x where x.message_id = m.id;
    end if;
    n := null;
    if h.household_id <> m.household_id and m.person_id is not null then
      n := array_position(h.speakers, m.person_id);
      if n is null then
        update private.chat_halves x set speakers = x.speakers || m.person_id
        where x.household_id = h.household_id and x.chat_key = h.chat_key
        returning cardinality(x.speakers) into n;
      end if;
      -- one person alone needs no number, and the protocol's numbers end at 99
      if n > 99 or not exists (select 1 from public.households x where x.id = m.household_id and x.kind <> 'single') then
        n := null;
      end if;
    end if;
    insert into private.chat_copy_accounts (household_id) values (h.household_id) on conflict (household_id) do nothing;
    insert into private.chat_copies (household_id, chat_key, message_key, mine, person_id, speaker, via, body, written_at)
    values (h.household_id, h.chat_key, k, h.household_id = m.household_id,
            case when h.household_id = m.household_id then m.person_id end, n, m.via, m.body, m.created_at)
    on conflict (household_id, message_key) do nothing;
  end loop;
end
$$;
revoke all on function private.queue_message(public.messages) from public, anon, authenticated;

-- Each side's commitment to the other. A half whose other side has no secret (it blocked) or no
-- account yet keeps what it has.
create function private.commit_chat_halves(cid text) returns void
language sql security definer set search_path = '' as $$
  update private.chat_halves h set peer = private.chat_commitment(o.secret, l.did)
  from private.chat_halves o join public.odp_profile_links l on l.household_id = o.household_id
  where h.conversation_id = cid and o.conversation_id = cid and o.household_id <> h.household_id
    and o.secret is not null
$$;
revoke all on function private.commit_chat_halves(text) from public, anon, authenticated;

-- Starts the copies of a chat: two halves, their entries, and every message there is already.
create function private.start_chat_copies(c public.conversations) returns void
language plpgsql security definer set search_path = '' as $$
declare
  h private.chat_halves;
  m public.messages;
begin
  if private.is_example(c.household_a) or private.is_example(c.household_b) then return; end if;
  -- a profile that gets its account at this very moment (on_account_copies) comes before or after
  perform pg_advisory_xact_lock(hashtext('chat-account:' || c.household_a));
  perform pg_advisory_xact_lock(hashtext('chat-account:' || c.household_b));
  insert into private.chat_halves (household_id, chat_key, conversation_id, kind, created_at, secret)
  select hh, private.chat_tid(), c.id, c.kind, c.created_at, private.base64url(extensions.gen_random_bytes(32))
  from unnest(array[c.household_a, c.household_b]) as hh;
  perform private.commit_chat_halves(c.id);
  for h in select * from private.chat_halves x where x.conversation_id = c.id order by x.household_id loop
    perform private.queue_chat(h.household_id, h.chat_key);
  end loop;
  for m in select * from public.messages x where x.conversation_id = c.id order by x.seq loop
    perform private.queue_message(m);
  end loop;
end
$$;
revoke all on function private.start_chat_copies(public.conversations) from public, anon, authenticated;

create function private.on_conversation_copies() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  h private.chat_halves;
  reopened boolean;
begin
  if tg_op = 'INSERT' then
    perform private.start_chat_copies(new);
    return null;
  end if;
  reopened := old.closed_at is not null and new.closed_at is null;
  if not exists (select 1 from private.chat_halves x where x.conversation_id = new.id) then
    if reopened then perform private.start_chat_copies(new); end if;
    return null;
  end if;
  if not reopened and old.kind = new.kind then return null; end if;
  perform 1 from private.chat_halves x where x.conversation_id = new.id order by x.household_id for update;
  if reopened then
    -- a new pair: neither the old secrets nor the commitments to them count any more
    update private.chat_halves x set kind = new.kind, blocked = false, peer = null,
      secret = private.base64url(extensions.gen_random_bytes(32))
    where x.conversation_id = new.id;
    perform private.commit_chat_halves(new.id);
  else
    update private.chat_halves x set kind = new.kind where x.conversation_id = new.id;
  end if;
  for h in select * from private.chat_halves x where x.conversation_id = new.id order by x.household_id loop
    perform private.queue_chat(h.household_id, h.chat_key, false, reopened);
  end loop;
  return null;
end
$$;
revoke all on function private.on_conversation_copies() from public, anon, authenticated;
create trigger conversation_opened_copies after insert on public.conversations
  for each row execute function private.on_conversation_copies();
create trigger conversation_changed_copies after update of closed_at, kind on public.conversations
  for each row when (old.closed_at is distinct from new.closed_at or old.kind is distinct from new.kind)
  execute function private.on_conversation_copies();

create function private.on_message_copies() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.queue_message(new);
  return null;
end
$$;
revoke all on function private.on_message_copies() from public, anon, authenticated;
create trigger message_added_copies after insert on public.messages
  for each row execute function private.on_message_copies();

-- A block is read from the block itself, not from the chat closing: when both sides block, the
-- second block finds the chat closed already, and its own half must lose the secret all the same.
create function private.on_block_copies() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  cid text;
  k text;
begin
  select c.id into cid from public.conversations c
  where c.household_a = least(new.household_id, new.blocked_household_id)
    and c.household_b = greatest(new.household_id, new.blocked_household_id) for update;
  if cid is null then return null; end if;
  update private.chat_halves x set blocked = true, secret = null
  where x.conversation_id = cid and x.household_id = new.household_id and not x.blocked
  returning x.chat_key into k;
  if k is not null then perform private.queue_chat(new.household_id, k, true); end if;
  return null;
end
$$;
revoke all on function private.on_block_copies() from public, anon, authenticated;
create trigger block_added_copies after insert on public.blocks
  for each row execute function private.on_block_copies();

-- A profile got its account: now the other sides can commit to it.
create function private.on_account_copies() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  h private.chat_halves;
  changed private.chat_halves[] := '{}';
begin
  -- a chat that opens at this very moment is seen here, or sees this account
  perform pg_advisory_xact_lock(hashtext('chat-account:' || new.household_id));
  for h in select o.* from private.chat_halves mine join private.chat_halves o
             on o.conversation_id = mine.conversation_id and o.household_id <> mine.household_id
           where mine.household_id = new.household_id and mine.secret is not null
           order by o.household_id, o.chat_key for update of o loop
    update private.chat_halves x set peer = private.chat_commitment(
      (select m.secret from private.chat_halves m
       where m.conversation_id = h.conversation_id and m.household_id = new.household_id), new.did)
    where x.household_id = h.household_id and x.chat_key = h.chat_key;
    changed := array_append(changed, h);
  end loop;
  foreach h in array changed loop
    perform private.queue_chat(h.household_id, h.chat_key);
  end loop;
  return null;
end
$$;
revoke all on function private.on_account_copies() from public, anon, authenticated;
create trigger account_linked_copies after insert on public.odp_profile_links
  for each row execute function private.on_account_copies();
create trigger account_changed_copies after update of did on public.odp_profile_links
  for each row when (old.did is distinct from new.did) execute function private.on_account_copies();

-- ---------------------------------------------------------------------------------------------
-- 4. taking entries and giving them back

-- True when Cherishly holds the credential of the account this profile is linked to, so its server
-- writes the copies; otherwise the owner's browser does.
create function private.chat_copies_managed(hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.odp_profile_links l
                 join public.odp_managed_accounts m on m.user_id = l.author_user_id and m.did = l.did
                 where l.household_id = hh)
$$;
revoke all on function private.chat_copies_managed(text) from public, anon, authenticated;

-- True when this account has something to write now and nobody is writing it.
create function private.chat_copies_due(a private.chat_copy_accounts) returns boolean
language sql stable security definer set search_path = '' as $$
  select (a.lease_until is null or a.lease_until < now()) and a.next_try_at <= now()
     and exists (select 1 from private.chat_copies e where e.household_id = a.household_id and e.next_try_at <= now())
$$;
revoke all on function private.chat_copies_due(private.chat_copy_accounts) from public, anon, authenticated;

-- The same, for the server.
create function private.chat_copies_due_here(a private.chat_copy_accounts) returns boolean
language sql stable security definer set search_path = '' as $$
  select (a.server_from is null or a.server_from <= now())
     and private.chat_copies_due(a) and private.chat_copies_managed(a.household_id)
$$;
revoke all on function private.chat_copies_due_here(private.chat_copy_accounts) from public, anon, authenticated;

-- One entry as the writer needs it: which record, and the record as it is written.
create function private.chat_copy_json(e private.chat_copies) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', e.id, 'rev', e.rev, 'urgent', e.urgent, 'renewed', e.renewed) ||
    case when e.message_key is null then
      (select jsonb_build_object('collection', 'com.opendatingprotocol.chat', 'key', h.chat_key,
         'record', jsonb_strip_nulls(jsonb_build_object('$type', 'com.opendatingprotocol.chat',
           'createdAt', private.iso(h.created_at), 'updatedAt', private.iso(clock_timestamp()),
           'app', private.brand('Cherishly'), 'kind', h.kind,
           'ended', case when h.blocked then true end, 'blocked', case when h.blocked then true end,
           'mine', h.secret, 'peer', h.peer)))
       from private.chat_halves h where h.household_id = e.household_id and h.chat_key = e.chat_key)
    else
      jsonb_build_object('collection', 'com.opendatingprotocol.chatMessage', 'key', e.message_key,
        'record', jsonb_strip_nulls(jsonb_build_object('$type', 'com.opendatingprotocol.chatMessage',
          'chat', e.chat_key, 'mine', e.mine,
          -- only the owner's own side is named, by the key it has in the owner's own profile
          'person', case when e.mine then (select k.member_key from public.odp_member_links k
                                           where k.person_id = e.person_id and k.household_id = e.household_id) end,
          'speaker', e.speaker, 'text', e.body, 'createdAt', private.iso(e.written_at),
          -- in a linked chat app the member writes themself (0075)
          'via', case e.via when 'telegram' then 'person' else e.via end)))
    end
$$;
revoke all on function private.chat_copy_json(private.chat_copies) from public, anon, authenticated;

-- Gives the account's entries to one writer. The caller has locked the account's row. The lease is
-- three minutes; a writer stops after one, so an old writer is never still writing when the next
-- one starts.
create function private.lease_chat_copies(hh text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  claimed uuid := gen_random_uuid();
begin
  update private.chat_copy_accounts set lease_id = claimed, lease_until = now() + interval '3 minutes'
  where household_id = hh;
  return (
    select jsonb_build_object('claim', claimed, 'did', l.did, 'entries', coalesce((
        select jsonb_agg(private.chat_copy_json(e) order by e.urgent desc, e.seq)
        from (select x.* from private.chat_copies x where x.household_id = hh and x.next_try_at <= now()
              order by x.urgent desc, x.seq limit 50) e), '[]'))
    from public.odp_profile_links l where l.household_id = hh);
end
$$;
revoke all on function private.lease_chat_copies(text) from public, anon, authenticated;

-- What became of a claim. p_done: [{"id", "rev"}] the home confirmed; p_refused: entries it refused,
-- which get their own pause; p_result: how it went with the account as a whole. A failed account
-- waits 1, 2, 4 ... minutes, an hour at most, and 5 minutes at most while a block is waiting. False
-- when the claim is not the account's current one: then nothing changes and every entry stays.
create function private.settle_chat_copies(p_claim uuid, p_done jsonb, p_refused uuid[], p_result text, p_space text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  a private.chat_copy_accounts;
  blocking boolean;
begin
  select * into a from private.chat_copy_accounts x where x.lease_id = p_claim for update;
  if not found then return false; end if;
  delete from private.chat_copies e
  using jsonb_to_recordset(coalesce(p_done, '[]')) as d(id uuid, rev integer)
  where e.id = d.id and e.rev = d.rev and e.household_id = a.household_id;
  update private.chat_copies e set attempts = e.attempts + 1,
    next_try_at = now() + private.chat_copy_pause(e.attempts + 1, e.urgent)
  where e.id = any (p_refused) and e.household_id = a.household_id;
  blocking := exists (select 1 from private.chat_copies e where e.household_id = a.household_id and e.urgent);
  update private.chat_copy_accounts x set lease_id = null, lease_until = null, last_result = p_result,
    space = coalesce(p_space, x.space),
    attempts = case p_result when 'ok' then 0 when 'later' then x.attempts else x.attempts + 1 end,
    next_try_at = case p_result when 'ok' then now() when 'later' then now() + interval '20 seconds'
                    else now() + private.chat_copy_pause(x.attempts + 1, blocking) end
  where x.household_id = a.household_id;
  return true;
end
$$;
revoke all on function private.settle_chat_copies(uuid, jsonb, uuid[], text, text) from public, anon, authenticated;

create function private.chat_copy_pause(p_attempt integer, p_urgent boolean) returns interval
language sql immutable set search_path = '' as $$
  select least(interval '1 minute' * power(2, least(p_attempt, 10) - 1),
               case when p_urgent then interval '5 minutes' else interval '1 hour' end)
$$;
revoke all on function private.chat_copy_pause(integer, boolean) from public, anon, authenticated;

-- One managed account with something to write, leased to the caller, or null. With p_user (a member's
-- app asks right after sending) only that member's own account and the accounts of the people they
-- have an open chat with; without it, every account, blocks first.
create function public.claim_chat_copies(p_user uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  hh text;
  me text := (select private.household_of(ac.person_id) from public.accounts ac where ac.user_id = p_user);
begin
  select a.household_id into hh from private.chat_copy_accounts a
  where a.household_id in (select e.household_id from private.chat_copies e) and private.chat_copies_due_here(a)
    and (p_user is null or a.household_id = me or exists (
      select 1 from public.conversations c where c.closed_at is null
        and c.household_a = least(me, a.household_id) and c.household_b = greatest(me, a.household_id)))
  order by exists (select 1 from private.chat_copies e where e.household_id = a.household_id and e.urgent) desc,
    a.next_try_at, a.household_id
  limit 1 for update of a skip locked;
  if hh is null then return null; end if;
  return private.lease_chat_copies(hh) || (
    select jsonb_build_object('user_id', l.author_user_id, 'space', a.space)
    from public.odp_profile_links l join private.chat_copy_accounts a on a.household_id = l.household_id
    where l.household_id = hh);
end
$$;
revoke all on function public.claim_chat_copies(uuid) from public, anon, authenticated;
grant execute on function public.claim_chat_copies(uuid) to service_role;

create function public.finish_chat_copies(p_claim uuid, p_done jsonb, p_refused uuid[], p_result text,
  p_space text default null) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  hh text := (select a.household_id from private.chat_copy_accounts a where a.lease_id = p_claim);
begin
  if not private.settle_chat_copies(p_claim, p_done, p_refused, p_result, p_space) then return false; end if;
  if p_result = 'signed_out' then
    -- the pause is the server's alone
    update private.chat_copy_accounts a set server_from = now() + interval '1 hour', next_try_at = now()
    where a.household_id = hh;
  elsif p_result = 'ok' then
    update private.chat_copy_accounts a set server_from = null where a.household_id = hh and a.server_from is not null;
  end if;
  return true;
end
$$;
revoke all on function public.finish_chat_copies(uuid, jsonb, uuid[], text, text) from public, anon, authenticated;
grant execute on function public.finish_chat_copies(uuid, jsonb, uuid[], text, text) to service_role;

-- The profile whose account the signed-in person owns and has to write themself: Cherishly does not
-- manage it, or no longer gets in.
create function private.my_account_to_copy() returns text
language sql stable security definer set search_path = '' as $$
  select l.household_id from public.odp_profile_links l
  where l.author_user_id = auth.uid() and l.household_id = private.household_of(private.my_person())
    and (not private.chat_copies_managed(l.household_id) or exists (
      select 1 from private.chat_copy_accounts a where a.household_id = l.household_id and a.server_from is not null))
$$;
revoke all on function private.my_account_to_copy() from public, anon, authenticated;

-- Null: this browser never has anything to write (no account, or Cherishly writes it). Otherwise
-- whether something is waiting now.
create function public.my_chat_copies_waiting() returns boolean
language sql stable security definer set search_path = '' as $$
  select case when mine.hh is not null then
    exists (select 1 from private.chat_copy_accounts a where a.household_id = mine.hh and private.chat_copies_due(a)) end
  from (select private.my_account_to_copy() as hh) mine
$$;
revoke all on function public.my_chat_copies_waiting() from public, anon, authenticated;
grant execute on function public.my_chat_copies_waiting() to authenticated;

create function public.claim_my_chat_copies() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  hh text;
begin
  select a.household_id into hh from private.chat_copy_accounts a
  where a.household_id = private.my_account_to_copy() and private.chat_copies_due(a)
  for update of a skip locked;
  if hh is null then return null; end if;
  return private.lease_chat_copies(hh);
end
$$;
revoke all on function public.claim_my_chat_copies() from public, anon, authenticated;
grant execute on function public.claim_my_chat_copies() to authenticated;

create function public.finish_my_chat_copies(p_claim uuid, p_done jsonb, p_refused uuid[], p_result text)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.chat_copy_accounts a
                 where a.lease_id = p_claim and a.household_id = private.my_account_to_copy()) then
    return false;
  end if;
  return private.settle_chat_copies(p_claim, p_done, p_refused, p_result, null);
end
$$;
revoke all on function public.finish_my_chat_copies(uuid, jsonb, uuid[], text) from public, anon, authenticated;
grant execute on function public.finish_my_chat_copies(uuid, jsonb, uuid[], text) to authenticated;

-- The job, once a minute: asks the writer to come when a managed account has something to write.
-- Does nothing when the list is empty or the release step has not set the key and the address.
create function private.run_chat_copies() returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  k text;
  u text;
begin
  if not exists (select 1 from private.chat_copy_accounts a
                 where a.household_id in (select e.household_id from private.chat_copies e)
                   and private.chat_copies_due_here(a)) then
    return null;
  end if;
  select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'chat_copies_key';
  select s.decrypted_secret into u from vault.decrypted_secrets s where s.name = 'chat_copies_url';
  if coalesce(k, '') = '' or coalesce(u, '') = '' then return null; end if;
  return net.http_post(url := u, body := jsonb_build_object('operation', 'copy-chats'),
    headers := jsonb_build_object('Authorization', 'Bearer ' || k, 'Content-Type', 'application/json'),
    timeout_milliseconds := 10000);
end
$$;
revoke all on function private.run_chat_copies() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. the member's address at the backup home

-- A backup home gets the member's confirmed email address, so after a takeover the member can sign
-- in there without this app. What is remembered here is which home confirmed to have it (a digest
-- of the address, so a changed one is sent again), and when to ask a home again that did not.
create table private.backup_emails (
  user_id uuid primary key references auth.users (id) on delete cascade,
  home text not null,
  email_hash text,
  next_try_at timestamptz not null default now()
);
alter table private.backup_emails enable row level security;
revoke all on private.backup_emails from public, anon, authenticated, service_role;

-- The address, or null when there is none that anyone reads (not confirmed, or made up by a linked
-- app). With p_unsent_at only when that home does not have it and may be asked now.
create function public.backup_email(p_user uuid, p_unsent_at text default null) returns text
language sql stable security definer set search_path = '' as $$
  select u.email::text from auth.users u
  where u.id = p_user and u.email_confirmed_at is not null and coalesce(u.email, '') <> '' and not private.ext_no_mail(u.email)
    and (p_unsent_at is null or not exists (
      select 1 from private.backup_emails b where b.user_id = u.id and b.home = p_unsent_at
        and (b.next_try_at > now() or b.email_hash = encode(sha256(convert_to(u.email, 'UTF8')), 'hex'))))
$$;
revoke all on function public.backup_email(uuid, text) from public, anon, authenticated;
grant execute on function public.backup_email(uuid, text) to service_role;

create function public.note_backup_email(p_user uuid, p_home text, p_email text, p_kept boolean) returns void
language sql security definer set search_path = '' as $$
  insert into private.backup_emails as b (user_id, home, email_hash, next_try_at)
  values (p_user, p_home, case when p_kept then encode(sha256(convert_to(p_email, 'UTF8')), 'hex') end,
          case when p_kept then now() else now() + interval '1 day' end)
  on conflict (user_id) do update
    set home = excluded.home, email_hash = excluded.email_hash, next_try_at = excluded.next_try_at
$$;
revoke all on function public.note_backup_email(uuid, text, text, boolean) from public, anon, authenticated;
grant execute on function public.note_backup_email(uuid, text, text, boolean) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 6. the chats there are already

do $$
declare
  c public.conversations;
begin
  for c in select * from public.conversations x where x.closed_at is null order by x.id for update loop
    perform private.start_chat_copies(c);
  end loop;
end
$$;

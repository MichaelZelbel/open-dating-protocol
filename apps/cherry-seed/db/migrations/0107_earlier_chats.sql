-- Earlier chats: read them here, and write on when the other person is here too (release 0.14.0,
-- Open Dating Protocol, chapter "Chats"). Builds on 0105_chat_copies.sql.
--
-- A member's browser reads the member's own chat Space and hands the records to bring_chats and
-- bring_chat_messages. What they say can only concern the caller's own account: a chat opens only
-- when BOTH accounts hold a half and each half commits to the other's secret and account.
--
--   private.chat_halves         now also holds halves that were brought in. New columns:
--       app         the app it began in; null for one that began here
--       ended, note what the record says; the note is the owner's alone. A chat that one of the two
--                   ended does not open by itself; it joins a chat the two begin here.
--       pair        the same on two halves that belong together
--       is_current  a side can have several halves in one conversation (they met in two apps): the
--                   current one is where later messages are written. The others stay readable.
--       own         the half's own commitment, chat_commitment(secret, own account): what the OTHER
--                   side's `peer` must be. Kept by a trigger, so a counterpart is found by an index.
--                   It outlives a block, although the secret does not; a blocked half that is brought
--                   in has it from the record, where nobody can check it. So it may keep two people
--                   apart (private.apart_due) and nothing else: what opens a chat, or puts two halves
--                   together, is computed from living secrets (private.half_commitment).
--       block_from  'here': blocked in this app. The chat is gone from the blocker's lists, as it
--                   always was, and no record that is brought in ever lifts it.
--                   'account': the owner's own record says blocked (they blocked in another app).
--                   'lifted': its owner unblocked the other side here. The chat that is open here
--                   gets new secrets then. Where that cannot be (the other side still blocks, or it is
--                   an older chat of theirs) the half stays blocked, but keeps nobody apart.
--       apart       the profiles this half was found to keep apart from its owner while it is blocked:
--                   the other side, and whoever hands in a copy of the other side's half. Once known
--                   they stay, whatever they hand in later, and count again with the next block.
--       known_to    the profiles that had the other half here already when this one was brought in
--       secret_at, changed   when the secret changed here; counts changes of the shown history
--   private.kept_messages       every line that was brought in, per household. They are never put
--                               into public.messages, so no mail, no AI check, no limit on likes, no
--                               statistics and no row policy ever meets them.
--   private.chat_joins          conversations that opened because two halves fit, and when
--   private.chat_readings       how far a member's own Space has been read
--
-- A block made in another app holds from the first moment. A profile whose owner connected an account of
-- their own is seen by nobody, sees no real profile and sends no like until every chat record of that
-- account has been handed in and matched once (private.chats_unread, section 5). An account the app made
-- is not hidden for that: only the two profiles that one unread record could still keep apart do not see
-- each other, until the server has read the account again (private.unsure).
--
-- Who sees a line that was brought in:
--   the owner of the account it came from: always;
--   the other side: only a line the owner's side wrote itself (mine), only while the chat is open,
--       and only once shared_at is set (private.share_lines). A line that stands only in the reader's
--       own copy as the other side's words is seen by that reader alone, until the other side's own
--       account brings it; then the author's version counts.
--
-- A chat that cannot be connected is only to be read (list_earlier_chats, read_earlier_chat,
-- note_earlier_chat). These answers are put together from named columns of the reader's OWN half and
-- their own copy. They say the same whether the other side never came, left, or blocked the reader:
-- nothing about why, and nothing of the other side. A block that was found by comparing chats
-- (blocks.via = 'account') is likewise never shown to its owner as a profile of this app (my_blocks,
-- unblock_household, the row policy): made in another app, or made here before the other side left
-- and came back. Either way the owner's list has no such entry, and one that appears would say that
-- this person is here, and who they are here.
--
-- For ticket #333: private.leave_chats_behind(hh) turns every chat of a household that is about to go
-- into the other side's read-only chat. Call it before anything of the household is deleted.
--
-- Locks: 0105's order (conversation, half, account, entry). private.settle_halves touches several
-- chats at once, so it runs one at a time (an advisory lock) and takes all conversations first.

-- ---------------------------------------------------------------------------------------------
-- 1. tables

alter table private.chat_halves
  add column app text check (char_length(app) between 1 and 60),
  add column ended boolean not null default false,
  add column note text check (char_length(note) between 1 and 1000),
  add column pair uuid,
  add column is_current boolean not null default true,
  add column own text,
  add column block_from text check (block_from in ('here', 'account', 'lifted')),
  add column apart text[] not null default '{}',
  add column known_to text[] not null default '{}',
  add column secret_at timestamptz not null default now(),
  -- came in when messages had been read already: its lines may lie below where that reading stopped
  add column late boolean not null default false,
  add column changed integer not null default 0;
alter table private.chat_halves drop constraint chat_halves_conversation_id_household_id_key;
create unique index chat_halves_current on private.chat_halves (conversation_id, household_id) where is_current;
create index chat_halves_conversation on private.chat_halves (conversation_id);
create index chat_halves_pair on private.chat_halves (pair);
create index chat_halves_peer on private.chat_halves (peer);
create index chat_halves_own on private.chat_halves (own);
-- brought in, and the other side is not known here: private.late_for looks at these, the newest first
create index chat_halves_waiting on private.chat_halves (household_id, created_at)
  where app is not null and pair is null and apart = '{}';
create index chat_halves_known on private.chat_halves (household_id)
  where app is not null and pair is null and apart = '{}' and known_to <> '{}';
-- where a line that was brought in stands among the messages written here (private.seq_at)
create index messages_times on public.messages (conversation_id, created_at desc, seq desc);

update private.chat_halves h set pair = p.pair
from (select x.conversation_id, gen_random_uuid() as pair
      from (select distinct y.conversation_id from private.chat_halves y where y.conversation_id is not null) x) p
where p.conversation_id = h.conversation_id;
update private.chat_halves set block_from = 'here' where blocked;
update private.chat_halves h set own = private.chat_commitment(h.secret, l.did)
from public.odp_profile_links l where l.household_id = h.household_id;
alter table private.chat_halves add constraint chat_halves_block_from check (blocked = (block_from is not null));

-- A key belongs to its chat: what someone brings in can never take a key another chat needs. The
-- speaker is the number the other side's person has in the reader's copy, as it was when it was
-- written, so a chat reads the same later, whatever became of the other side.
alter table private.message_keys add column conversation_id text, add column speaker smallint;
update private.message_keys k set conversation_id = m.conversation_id,
  speaker = (select array_position(h.speakers, m.person_id) from private.chat_halves h
             where h.conversation_id = m.conversation_id and h.household_id <> m.household_id
               and exists (select 1 from public.households x where x.id = m.household_id and x.kind <> 'single'))
from public.messages m where m.id = k.message_id;
alter table private.message_keys alter column conversation_id set not null;
alter table private.message_keys drop constraint message_keys_key_key;
alter table private.message_keys add unique (conversation_id, key);

create table private.kept_messages (
  household_id text not null,
  chat_key text not null,
  key text not null check (key ~ '^[2-7a-j][2-7a-z]{12}$'),
  mine boolean not null,
  -- only when mine: who of the household, as the record names them (member key) or as known here
  person_key text check (char_length(person_key) between 1 and 80),
  person_id text,
  speaker smallint check (speaker between 1 and 99),
  via text not null check (via in ('person', 'assistant')),
  body text not null check (char_length(body) between 1 and 2000),
  written_at timestamptz not null,
  -- only when mine: since when the other side sees it, and whether it was news to them
  shared_at timestamptz,
  fresh boolean not null default false,
  primary key (household_id, key),
  foreign key (household_id, chat_key) references private.chat_halves (household_id, chat_key) on delete cascade,
  check (mine or (shared_at is null and not fresh))
);
create index kept_messages_order on private.kept_messages (household_id, chat_key, written_at desc, key desc);
create index kept_messages_unshared on private.kept_messages (household_id, chat_key) where mine and shared_at is null;
create index kept_messages_fresh on private.kept_messages (household_id, shared_at) where fresh;

create table private.chat_joins (
  conversation_id text primary key references public.conversations (id) on delete cascade deferrable initially deferred,
  joined_at timestamptz not null default now()
);

create table private.chat_readings (
  household_id text primary key references public.households (id) on delete cascade,
  did text not null,
  -- the stretch of messages that was read without a gap: its newest key, and where the home goes on
  -- below it (null: it goes down to the oldest)
  newest text check (newest ~ '^[2-7a-j][2-7a-z]{12}$'),
  rest text check (char_length(rest) <= 2000),
  finished_at timestamptz,
  whole_at timestamptz,
  -- when all `chat` records of the account were last handed in (connect_my_chats, p_read)
  chats_at timestamptz,
  -- for the server, which reads the accounts the app made: when it may ask again, and how often it asked in vain
  ask_at timestamptz,
  asks integer not null default 0,
  messages integer not null default 0,
  characters bigint not null default 0,
  skipped bigint not null default 0
);

alter table private.kept_messages enable row level security;
alter table private.chat_joins enable row level security;
alter table private.chat_readings enable row level security;
revoke all on private.kept_messages, private.chat_joins, private.chat_readings
  from public, anon, authenticated, service_role;

-- An entry of the waiting list that carries a note the owner wrote here, and one that carries
-- nothing else (whole = false): then the writer changes the note in the record and leaves the rest.
alter table private.chat_copies add column noted boolean not null default false,
  add column whole boolean not null default true;

alter table public.blocks drop constraint blocks_via_check;
alter table public.blocks add constraint blocks_via_check
  check (via in ('person', 'assistant', 'telegram', 'account'));

-- ---------------------------------------------------------------------------------------------
-- 2. 0105's functions, now that a side can have several halves in one conversation

create function private.on_half_secret() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- a block takes the secret and leaves this: it is all that still says whose half it was
  if new.secret is not null or not new.blocked then
    new.own := (select private.chat_commitment(new.secret, l.did)
                from public.odp_profile_links l where l.household_id = new.household_id);
  end if;
  if tg_op = 'INSERT' or new.secret is distinct from old.secret then new.secret_at := now(); end if;
  return new;
end
$$;
revoke all on function private.on_half_secret() from public, anon, authenticated;
create trigger half_secret before insert or update of secret on private.chat_halves
  for each row execute function private.on_half_secret();

-- Kept with the half, because private.late_for is asked for every profile in Browse. (Fired after half_secret, by its name.)
create function private.on_half_known() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.known_to := case when new.app is null then '{}' else array(
    select o.household_id from private.chat_halves o where o.peer = new.own and o.household_id <> new.household_id
    union select o.household_id from private.chat_halves o where o.own = new.peer and o.household_id <> new.household_id) end;
  return new;
end
$$;
revoke all on function private.on_half_known() from public, anon, authenticated;
create trigger half_waits before insert or update of secret, own, peer, app on private.chat_halves
  for each row execute function private.on_half_known();

create or replace function private.queue_chat(hh text, p_chat_key text, p_urgent boolean default false,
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
        whole = true, attempts = 0, next_try_at = now();
end
$$;

-- The number a person of the other side has in this half: their place in the order they first wrote.
-- Null when one number is enough (a single person) or the protocol has no more numbers.
create function private.speaker_in(h private.chat_halves, p_author_household text, p_who text) returns smallint
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
begin
  if p_who is null then return null; end if;
  select array_position(x.speakers, p_who) into n from private.chat_halves x
  where x.household_id = h.household_id and x.chat_key = h.chat_key;
  if n is null then
    update private.chat_halves x set speakers = x.speakers || p_who
    where x.household_id = h.household_id and x.chat_key = h.chat_key
    returning cardinality(x.speakers) into n;
  end if;
  if n > 99 or not exists (select 1 from public.households x where x.id = p_author_household and x.kind <> 'single') then
    return null;
  end if;
  return n;
end
$$;
revoke all on function private.speaker_in(private.chat_halves, text, text) from public, anon, authenticated;

create or replace function private.queue_message(m public.messages) returns void
language plpgsql security definer set search_path = '' as $$
declare
  h private.chat_halves;
  k text;
  n smallint;
begin
  for h in select * from private.chat_halves x where x.conversation_id = m.conversation_id and x.is_current
           order by x.household_id for update loop
    if k is null then
      insert into private.message_keys (message_id, key, conversation_id)
      values (m.id, private.message_tid(m.created_at), m.conversation_id)
      on conflict (message_id) do nothing;
      select x.key into k from private.message_keys x where x.message_id = m.id;
    end if;
    n := null;
    if h.household_id <> m.household_id then
      n := private.speaker_in(h, m.household_id, m.person_id);
      update private.message_keys x set speaker = n where x.message_id = m.id;
    end if;
    insert into private.chat_copy_accounts (household_id) values (h.household_id) on conflict (household_id) do nothing;
    insert into private.chat_copies (household_id, chat_key, message_key, mine, person_id, speaker, via, body, written_at)
    values (h.household_id, h.chat_key, k, h.household_id = m.household_id,
            case when h.household_id = m.household_id then m.person_id end, n, m.via, m.body, m.created_at)
    on conflict (household_id, message_key) do nothing;
  end loop;
end
$$;

create or replace function private.commit_chat_halves(cid text) returns void
language sql security definer set search_path = '' as $$
  update private.chat_halves h set peer = private.chat_commitment(o.secret, l.did)
  from private.chat_halves o join public.odp_profile_links l on l.household_id = o.household_id
  where h.conversation_id = cid and o.conversation_id = cid and o.household_id <> h.household_id
    and o.pair = h.pair and o.secret is not null
$$;

create or replace function private.start_chat_copies(c public.conversations) returns void
language plpgsql security definer set search_path = '' as $$
declare
  h private.chat_halves;
  m public.messages;
  p uuid := gen_random_uuid();
begin
  if private.is_example(c.household_a) or private.is_example(c.household_b) then return; end if;
  -- a profile that gets its account at this very moment (on_account_copies) comes before or after
  perform pg_advisory_xact_lock(hashtext('chat-account:' || c.household_a));
  perform pg_advisory_xact_lock(hashtext('chat-account:' || c.household_b));
  insert into private.chat_halves (household_id, chat_key, conversation_id, kind, created_at, secret, pair)
  select hh, private.chat_tid(), c.id, c.kind, c.created_at, private.base64url(extensions.gen_random_bytes(32)), p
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

create or replace function private.on_conversation_copies() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  h private.chat_halves;
  reopened boolean;
  renew uuid[] := '{}';
begin
  if tg_op = 'INSERT' then
    -- a conversation that opens because two halves fit has its halves already
    if not exists (select 1 from private.chat_joins j where j.conversation_id = new.id) then
      perform private.start_chat_copies(new);
    end if;
    return null;
  end if;
  reopened := old.closed_at is not null and new.closed_at is null;
  if not exists (select 1 from private.chat_halves x where x.conversation_id = new.id) then
    if reopened then perform private.start_chat_copies(new); end if;
    return null;
  end if;
  if not reopened and old.kind = new.kind then return null; end if;
  perform 1 from private.chat_halves x where x.conversation_id = new.id
  order by x.household_id, x.chat_key for update;
  if old.kind <> new.kind then
    update private.chat_halves x set kind = new.kind where x.conversation_id = new.id and x.is_current;
  end if;
  if reopened then
    -- a new pair wherever a side has lost its secret, or got another one alone: neither the old secrets
    -- nor the commitments to them count any more. Two halves that fit already (unblocked in another
    -- app) stay as they are.
    renew := array(select distinct x.pair from private.chat_halves x
                   where x.conversation_id = new.id and x.pair is not null and (x.secret is null or exists (
                     select 1 from private.chat_halves o where o.conversation_id = new.id and o.pair = x.pair
                       and o.household_id <> x.household_id and o.own is not null and o.own is distinct from x.peer)));
    update private.chat_halves x set blocked = false, block_from = null, peer = null,
      secret = private.base64url(extensions.gen_random_bytes(32))
    where x.conversation_id = new.id and x.pair = any (renew);
    perform private.commit_chat_halves(new.id);
  end if;
  for h in select * from private.chat_halves x where x.conversation_id = new.id
             and (x.pair = any (renew) or (x.is_current and old.kind <> new.kind))
           order by x.household_id, x.chat_key loop
    perform private.queue_chat(h.household_id, h.chat_key, false, h.pair = any (renew));
  end loop;
  return null;
end
$$;

create or replace function private.on_block_copies() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  cid text;
  k text;
begin
  -- this one was read from the blocker's own account: nothing has to be written there
  if new.via = 'account' then return null; end if;
  select c.id into cid from public.conversations c
  where c.household_a = least(new.household_id, new.blocked_household_id)
    and c.household_b = greatest(new.household_id, new.blocked_household_id) for update;
  if cid is null then return null; end if;
  perform 1 from private.chat_halves x where x.conversation_id = cid and x.household_id = new.household_id
  order by x.chat_key for update;
  for k in update private.chat_halves x set blocked = true, block_from = 'here', secret = null,
             apart = x.apart || new.blocked_household_id
           where x.conversation_id = cid and x.household_id = new.household_id and not x.blocked
           returning x.chat_key loop
    perform private.queue_chat(new.household_id, k, true);
  end loop;
  return null;
end
$$;

-- Who blocks here a profile that a record of their account already kept apart changes that block.
create trigger block_changed_copies after update of via on public.blocks for each row
  when (old.via = 'account' and new.via <> 'account') execute function private.on_block_copies();

create or replace function private.on_account_copies() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  h private.chat_halves;
  changed private.chat_halves[] := '{}';
begin
  -- a chat that opens at this very moment is seen here, or sees this account
  perform pg_advisory_xact_lock(hashtext('chat-account:' || new.household_id));
  for h in select o.* from private.chat_halves mine join private.chat_halves o
             on o.conversation_id = mine.conversation_id and o.household_id <> mine.household_id and o.pair = mine.pair
           where mine.household_id = new.household_id and mine.secret is not null
           order by o.household_id, o.chat_key for update of o loop
    update private.chat_halves x set peer = private.chat_commitment(
      (select m.secret from private.chat_halves m
       where m.conversation_id = h.conversation_id and m.household_id = new.household_id and m.pair = h.pair), new.did)
    where x.household_id = h.household_id and x.chat_key = h.chat_key;
    changed := array_append(changed, h);
  end loop;
  update private.chat_halves x set own = private.chat_commitment(x.secret, new.did)
  where x.household_id = new.household_id and x.secret is not null;
  foreach h in array changed loop
    perform private.queue_chat(h.household_id, h.chat_key);
  end loop;
  return null;
end
$$;

-- Without an account a half fits nothing. (What a block left behind still keeps two people apart.)
create function private.on_account_gone() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update private.chat_halves x set own = null where x.household_id = old.household_id and not x.blocked;
  return null;
end
$$;
revoke all on function private.on_account_gone() from public, anon, authenticated;
create trigger account_gone_copies after delete on public.odp_profile_links
  for each row execute function private.on_account_gone();

create or replace function private.chat_copy_json(e private.chat_copies) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', e.id, 'rev', e.rev, 'urgent', e.urgent, 'renewed', e.renewed) ||
    case when e.message_key is null then
      (select jsonb_build_object('collection', 'com.opendatingprotocol.chat', 'key', h.chat_key,
         -- noted: the note in the record is the one to write (none: take it away); part: only the note
         'noted', e.noted, 'part', not e.whole,
         'record', jsonb_strip_nulls(jsonb_build_object('$type', 'com.opendatingprotocol.chat',
           'createdAt', private.iso(h.created_at), 'updatedAt', private.iso(clock_timestamp()),
           'app', coalesce(h.app, private.brand('Cherishly')), 'kind', h.kind,
           'ended', case when h.blocked or h.ended then true end, 'blocked', case when h.blocked then true end,
           'note', case when e.noted then h.note end,
           'mine', h.secret, 'peer', h.peer, 'own', case when h.blocked then h.own end)))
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

-- ---------------------------------------------------------------------------------------------
-- 3. bringing in

-- What a record says, or null when it is broken.
create function private.record_time(t text) returns timestamptz
language plpgsql stable set search_path = '' as $$
declare
  v timestamptz;
begin
  if t is null or t !~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,20})?(Z|[+-]\d\d:\d\d)$' then return null; end if;
  v := t::timestamptz;
  if v < '2000-01-01T00:00:00Z' then return null; end if;
  -- a clock that is ahead must not keep a line below everything written later
  return least(v, now());
exception when others then
  return null;
end
$$;
revoke all on function private.record_time(text) from public, anon, authenticated;

create function private.record_text(t text) returns text
language sql immutable set search_path = '' as $$
  select private.trim(regexp_replace(coalesce(t, ''), '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g'))
$$;
revoke all on function private.record_text(text) from public, anon, authenticated;

-- An app's name is somebody else's text: one short line, without marks that turn the writing around.
create function private.record_app(t text) returns text
language sql immutable set search_path = '' as $$
  select private.trim(left(private.trim(regexp_replace(regexp_replace(coalesce(t, ''),
    '[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]', '', 'g'), '[\s\x01-\x1F\x7F-\x9F]+', ' ', 'g')), 60))
$$;
revoke all on function private.record_app(text) from public, anon, authenticated;

-- The profile whose account this is, for the signed-in person who owns it. Nobody else brings in
-- anything for it, the partner of a couple included.
create function private.my_chat_account(p_did text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  hh text;
begin
  select l.household_id into hh from public.odp_profile_links l
  where l.author_user_id = auth.uid() and l.did = p_did and l.household_id = private.household_of(private.my_person());
  if hh is null then perform private.fail('not_yours', 'These chats are not from your own account.'); end if;
  return hh;
end
$$;
revoke all on function private.my_chat_account(text) from public, anon, authenticated;

-- How far this person's own Space was read: null when they own no account here. whole: read all of it
-- (the first time, and once a week, because another app can add a line late, below newer ones).
-- newest is where to stop; a chat that came in later moves it down to the day before that chat began.
create function public.my_chat_reading() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('did', l.did, 'newest', case when r.newest is not null then least(r.newest collate "C", (
      select private.tid((extract(epoch from min(h.created_at) - interval '1 day') * 1000000)::bigint << 10)
      from private.chat_halves h where h.household_id = l.household_id and h.late)) end, 'rest', r.rest,
    'whole', r.newest is null or (r.rest is null and coalesce(r.whole_at, '-infinity') < now() - interval '7 days'))
  from public.odp_profile_links l
  left join private.chat_readings r on r.household_id = l.household_id and r.did = l.did
  where l.author_user_id = auth.uid() and l.household_id = private.household_of(private.my_person())
$$;
revoke all on function public.my_chat_reading() from public, anon, authenticated;
grant execute on function public.my_chat_reading() to authenticated;

create function private.start_reading(hh text, p_did text) returns void
language sql security definer set search_path = '' as $$
  select pg_advisory_xact_lock(hashtext('bring-chats:' || hh));
  insert into private.chat_readings as r (household_id, did) values (hh, p_did)
  on conflict (household_id) do update set did = excluded.did, newest = null, rest = null, finished_at = null, whole_at = null,
    chats_at = null, ask_at = null, asks = 0
    where r.did <> excluded.did
$$;
revoke all on function private.start_reading(text, text) from public, anon, authenticated;

-- Does half y, which its owner blocked, have to keep the household of half z apart, and does not yet?
-- One of the two commitments is enough: then one intact record of the two sides finds the other.
create function private.apart_due(y private.chat_halves, z private.chat_halves) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(y.block_from in ('here', 'account') and (y.peer = z.own or z.peer = y.own), false)
    and (not z.household_id = any (y.apart) or not exists (
      select 1 from public.blocks b where b.household_id = y.household_id and b.blocked_household_id = z.household_id))
$$;
revoke all on function private.apart_due(private.chat_halves, private.chat_halves) from public, anon, authenticated;

-- Keeps the owner of a blocked half and another profile apart, as after a block here. But the owner
-- blocked a chat, not this profile, so neither side is told of a profile. A block that is on the
-- owner's list already stays as it is.
create function private.keep_apart(p_blocker text, p_chat_key text, p_blocked text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update private.chat_halves x set apart = x.apart || p_blocked
  where x.household_id = p_blocker and x.chat_key = p_chat_key and not p_blocked = any (x.apart);
  insert into public.blocks (household_id, blocked_household_id, via) values (p_blocker, p_blocked, 'account')
  on conflict (household_id, blocked_household_id) do nothing;
  update public.conversations set closed_at = now()
  where household_a = least(p_blocker, p_blocked) and household_b = greatest(p_blocker, p_blocked) and closed_at is null;
  update public.likes set status = 'withdrawn', script = null
  where status = 'waiting' and ((from_household_id = p_blocker and to_household_id = p_blocked)
                             or (from_household_id = p_blocked and to_household_id = p_blocker));
end
$$;
revoke all on function private.keep_apart(text, text, text) from public, anon, authenticated;

-- One `chat` record of the account of hh. False when it is broken or there are too many. The caller
-- has locked the conversations of the halves it can meet.
create function private.bring_chat(hh text, r jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  k text := r ->> 'key';
  v_app text := private.record_app(r ->> 'app');
  v_created timestamptz := private.record_time(r ->> 'createdAt');
  v_blocked boolean := coalesce(r -> 'blocked' = 'true', false);
  v_ended boolean := coalesce(r -> 'ended' = 'true', false);
  v_note text := nullif(private.record_text(r ->> 'note'), '');
  v_mine text := r ->> 'mine';
  v_peer text := r ->> 'peer';
  v_own text := r ->> 'own';
  h private.chat_halves;
  w private.chat_copies;
  other text;
begin
  if coalesce(k, '') !~ '^[2-7a-j][2-7a-z]{12}$' or v_app = '' or v_created is null then return false; end if;
  if char_length(v_note) > 1000 then v_note := left(v_note, 1000); end if;
  if v_blocked or v_mine !~ '^[A-Za-z0-9_-]{43}$' then v_mine := null; end if;
  if v_peer !~ '^[A-Za-z0-9_-]{43}$' then v_peer := null; end if;
  -- a blocked record alone says what its owner's commitment was; otherwise the secret does
  if not v_blocked or v_own !~ '^[A-Za-z0-9_-]{43}$' then v_own := null; end if;
  select * into h from private.chat_halves x where x.household_id = hh and x.chat_key = k for update;
  if not found then
    if (select count(*) from private.chat_halves x where x.household_id = hh) >= 2000 then return false; end if;
    insert into private.chat_halves (household_id, chat_key, kind, created_at, secret, peer, own, blocked, block_from, app, ended, note, late)
    values (hh, k, coalesce(nullif(left(private.record_app(r ->> 'kind'), 40), ''), 'date'), v_created, v_mine, v_peer, v_own,
            v_blocked, case when v_blocked then 'account' end, v_app, v_ended and not v_blocked, v_note,
            exists (select 1 from private.chat_readings s where s.household_id = hh and s.newest is not null));
    return true;
  end if;
  -- what still waits to be written from here is newer than the record
  select * into w from private.chat_copies e where e.household_id = hh and e.chat_key = k and e.message_key is null;
  if h.note is distinct from v_note and not coalesce(w.noted, false) then
    update private.chat_halves x set note = v_note where x.household_id = hh and x.chat_key = k;
  end if;
  -- every blocked record says ended too, so that one says nothing about the chat's end
  if h.ended is distinct from v_ended and not h.blocked and not v_blocked then
    update private.chat_halves x set ended = v_ended where x.household_id = hh and x.chat_key = k;
  end if;
  -- a block made here is lifted here only
  if h.block_from = 'here' then return true; end if;
  if v_blocked then
    if h.blocked then
      update private.chat_halves x set peer = coalesce(v_peer, x.peer), own = coalesce(v_own, x.own)
      where x.household_id = hh and x.chat_key = k and (x.peer, x.own) is distinct from (coalesce(v_peer, x.peer), coalesce(v_own, x.own));
      return true;
    end if;
    if w.whole and w.renewed then return true; end if;
    -- the block that was just lifted here, in a list read before that: it names the chat's old secret.
    -- (Records are read every time: a real block without a sign of its own counts ten minutes later.)
    if h.secret_at > now() - interval '10 minutes' and (v_peer is null or v_peer is distinct from h.peer) then return true; end if;
    update private.chat_halves x set blocked = true, block_from = 'account', secret = null,
      peer = coalesce(v_peer, x.peer), own = coalesce(v_own, x.own)
    where x.household_id = hh and x.chat_key = k;
    select private.other_side(c, hh) into other from public.conversations c where c.id = h.conversation_id;
    if other is not null then perform private.keep_apart(hh, k, other); end if;
    return true;
  end if;
  if v_mine is null or coalesce(w.whole, false) then return true; end if;
  -- taking a block back makes a new secret. The one that was removed is in a list, or in a copy of the
  -- account, from before the block
  if h.blocked and private.chat_commitment(v_mine, (select l.did from public.odp_profile_links l where l.household_id = hh)) = h.own then
    return true;
  end if;
  if not h.blocked and v_mine = h.secret and coalesce(v_peer, h.peer) is not distinct from h.peer then return true; end if;
  -- a list that was read just before the secret changed here is older than what is here
  if not h.blocked and h.secret_at > now() - interval '10 minutes' then return true; end if;
  update private.chat_halves x set blocked = false, block_from = null, secret = v_mine, peer = coalesce(v_peer, x.peer), ended = v_ended
  where x.household_id = hh and x.chat_key = k;
  return true;
end
$$;
revoke all on function private.bring_chat(text, jsonb) from public, anon, authenticated;

-- Up to 100 `chat` records of the account of hh: [{"key", "createdAt", "app", "kind", "ended", "blocked",
-- "note", "mine", "peer", "own"}]. They can change, so all of them are handed in every time.
create function private.bring_chats_of(hh text, p_did text, p_chats jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
  bad integer := 0;
begin
  if jsonb_typeof(p_chats) is distinct from 'array' or jsonb_array_length(p_chats) > 100 then
    perform private.fail('bad_input', 'Hand in at most 100 chats at once.');
  end if;
  perform private.start_reading(hh, p_did);
  perform 1 from public.conversations c
  where c.id in (select x.conversation_id from private.chat_halves x where x.household_id = hh
                   and x.chat_key in (select e ->> 'key' from jsonb_array_elements(p_chats) e))
  order by c.id for update;
  for r in select e from jsonb_array_elements(p_chats) e order by e ->> 'key' loop
    if not private.bring_chat(hh, r) then bad := bad + 1; end if;
  end loop;
  if bad > 0 then update private.chat_readings x set skipped = x.skipped + bad where x.household_id = hh; end if;
  return jsonb_build_object('skipped', bad);
end
$$;
revoke all on function private.bring_chats_of(text, text, jsonb) from public, anon, authenticated;

create function public.bring_chats(p_did text, p_chats jsonb) returns jsonb
language sql security definer set search_path = '' as $$
  select private.bring_chats_of(private.my_chat_account(p_did), p_did, p_chats)
$$;
revoke all on function public.bring_chats(text, jsonb) from public, anon, authenticated;
grant execute on function public.bring_chats(text, jsonb) to authenticated;

-- Up to 100 `chatMessage` records of the caller's own account: [{"key", "chat", "mine", "person",
-- "speaker", "text", "createdAt", "via"}]. p_mark, when given, says how far the Space was read with
-- this page: {"newest", "rest", "whole"} (see private.chat_readings). Answers how many were new and
-- whether there is room for more: at most 200,000 lines and 50 million characters an account.
create function public.bring_chat_messages(p_did text, p_messages jsonb, p_mark jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  hh text := private.my_chat_account(p_did);
  s private.chat_readings;
  h private.chat_halves;
  r jsonb;
  k text;
  t text;
  at timestamptz;
  is_mine boolean;
  new_ones integer := 0;
  bad integer := 0;
  touched text[] := '{}';
begin
  if jsonb_typeof(p_messages) is distinct from 'array' or jsonb_array_length(p_messages) > 100 then
    perform private.fail('bad_input', 'Hand in at most 100 messages at once.');
  end if;
  perform private.start_reading(hh, p_did);
  select * into s from private.chat_readings x where x.household_id = hh for update;
  for r in select e from jsonb_array_elements(p_messages) e loop
    exit when s.messages >= 200000 or s.characters >= 50000000;
    k := r ->> 'key';
    t := private.record_text(r ->> 'text');
    at := private.record_time(r ->> 'createdAt');
    is_mine := case r -> 'mine' when 'true'::jsonb then true when 'false'::jsonb then false end;
    if h.chat_key is distinct from r ->> 'chat' then
      select * into h from private.chat_halves x where x.household_id = hh and x.chat_key = r ->> 'chat';
    end if;
    if h.chat_key is null or coalesce(k, '') !~ '^[2-7a-j][2-7a-z]{12}$' or at is null or is_mine is null
       or char_length(t) not between 1 and 2000 then
      bad := bad + 1;
      continue;
    end if;
    -- written here, so it is here already
    continue when exists (select 1 from private.message_keys x where x.conversation_id = h.conversation_id and x.key = k);
    insert into private.kept_messages (household_id, chat_key, key, mine, person_key, speaker, via, body, written_at)
    values (hh, h.chat_key, k, is_mine,
            case when is_mine and char_length(r ->> 'person') between 1 and 80 then r ->> 'person' end,
            case when not is_mine and r ->> 'speaker' ~ '^[1-9]\d?$' then (r ->> 'speaker')::smallint end,
            case when r ->> 'via' = 'assistant' then 'assistant' else 'person' end, t, at)
    on conflict (household_id, key) do nothing;
    if found then
      new_ones := new_ones + 1;
      s.messages := s.messages + 1;
      s.characters := s.characters + char_length(t);
      if h.conversation_id is not null and not h.chat_key = any (touched) then touched := touched || h.chat_key; end if;
    end if;
  end loop;
  update private.chat_halves x set changed = x.changed + 1 where x.household_id = hh and x.chat_key = any (touched);
  update private.chat_readings x set messages = s.messages, characters = s.characters, skipped = x.skipped + bad
  where x.household_id = hh;
  if jsonb_typeof(p_mark) = 'object' then
    update private.chat_readings x set
      newest = coalesce(case when p_mark ->> 'newest' ~ '^[2-7a-j][2-7a-z]{12}$' then p_mark ->> 'newest' end, x.newest),
      rest = left(p_mark ->> 'rest', 2000),
      finished_at = case when p_mark ->> 'rest' is null then coalesce(x.finished_at, now()) else x.finished_at end,
      whole_at = case when p_mark ->> 'rest' is null and p_mark -> 'whole' = 'true' then now() else x.whole_at end
    where x.household_id = hh;
    -- read down to where my_chat_reading said, or to the end: chats that came in late have their lines
    if p_mark ->> 'rest' is null or p_mark -> 'whole' is distinct from 'true' then
      update private.chat_halves x set late = false where x.household_id = hh and x.late;
    end if;
  end if;
  return jsonb_build_object('new', new_ones, 'room', s.messages < 200000 and s.characters < 50000000);
end
$$;
revoke all on function public.bring_chat_messages(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.bring_chat_messages(text, jsonb, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. two halves that belong together

-- A half that was brought in counts once its owner's whole Space has been read, and its own lines too
-- when it came later, so that nothing the owner has already is taken for news. (A block does not wait.)
create function private.half_complete(h private.chat_halves) returns boolean
language sql stable security definer set search_path = '' as $$
  select h.app is null or (not h.late and exists (select 1 from private.chat_readings r
                                                  where r.household_id = h.household_id and r.finished_at is not null))
$$;
revoke all on function private.half_complete(private.chat_halves) from public, anon, authenticated;

-- A chat never brings a profile to anyone's eyes that this app does not show to others.
create function private.may_open_chat(hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.odp_profile_links l where l.household_id = hh and l.active)
     and private.odp_profile_active(hh) and not private.is_example(hh) and not private.profile_closed(hh)
     and not private.is_held(hh) and not private.ext_hidden_from_others(hh)
$$;
revoke all on function private.may_open_chat(text) from public, anon, authenticated;

-- A half and what it is, computed now from the secret and the account themselves.
create function private.half_commitment(h private.chat_halves) returns text
language sql stable security definer set search_path = '' as $$
  select private.chat_commitment(h.secret, l.did) from public.odp_profile_links l where l.household_id = h.household_id
$$;
revoke all on function private.half_commitment(private.chat_halves) from public, anon, authenticated;

-- What household hh sent today: messages written here, and lines from its account that were news to
-- the other side.
create function private.sent_today(hh text) returns integer
language sql stable security definer set search_path = '' as $$
  select ((select count(*) from public.messages x where x.household_id = hh and x.like_id is null
             and x.created_at > now() - interval '1 day')
        + (select count(*) from private.kept_messages k where k.household_id = hh and k.fresh
             and k.shared_at > now() - interval '1 day'))::integer
$$;
revoke all on function private.sent_today(text) from public, anon, authenticated;

-- In an open conversation: each side sees what the other side's own account says the other side
-- wrote. What the reader had in their own copy is no news. The rest is: it counts as unread, at most
-- as many a day as someone can send here (what is over waits for a later day), and it goes into the
-- reader's own copy, here and in their account. The other account has it already.
create function private.share_lines(cid text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  p record;
  k private.kept_messages;
  n integer;
  who text;
  num smallint;
begin
  if not exists (select 1 from public.conversations c where c.id = cid and c.closed_at is null
                 and not private.blocked_between(c.household_a, c.household_b)) then return; end if;
  for p in select s as s, r as r from private.chat_halves s join private.chat_halves r
             on r.pair = s.pair and r.household_id <> s.household_id and r.conversation_id = cid
           where s.conversation_id = cid
             and exists (select 1 from private.kept_messages x where x.household_id = s.household_id
                           and x.chat_key = s.chat_key and x.mine and x.shared_at is null)
           order by s.household_id, s.chat_key loop
    continue when not private.half_complete(p.r);
    update private.kept_messages x set shared_at = clock_timestamp()
    where x.household_id = (p.s).household_id and x.chat_key = (p.s).chat_key and x.mine and x.shared_at is null
      and exists (select 1 from private.kept_messages g where g.household_id = (p.r).household_id
                    and g.key = x.key and g.chat_key = (p.r).chat_key);
    get diagnostics n = row_count;
    for k in select * from private.kept_messages x
             where x.household_id = (p.s).household_id and x.chat_key = (p.s).chat_key and x.mine and x.shared_at is null
             order by x.written_at, x.key limit greatest(0, 500 - private.sent_today((p.s).household_id)) loop
      who := coalesce(k.person_id, (select l.person_id from public.odp_member_links l
                                    where l.household_id = k.household_id and l.member_key = k.person_key), k.person_key);
      num := private.speaker_in(p.r, k.household_id, who);
      insert into private.kept_messages (household_id, chat_key, key, mine, speaker, via, body, written_at)
      values ((p.r).household_id, (p.r).chat_key, k.key, false, num, k.via, k.body, k.written_at)
      on conflict (household_id, key) do nothing;
      insert into private.chat_copy_accounts (household_id) values ((p.r).household_id) on conflict (household_id) do nothing;
      insert into private.chat_copies (household_id, chat_key, message_key, mine, speaker, via, body, written_at)
      values ((p.r).household_id, (p.r).chat_key, k.key, false, num, k.via, k.body, k.written_at)
      on conflict (household_id, message_key) do nothing;
      update private.kept_messages x set shared_at = clock_timestamp(), fresh = true
      where x.household_id = k.household_id and x.key = k.key;
      n := n + 1;
    end loop;
    if n > 0 then
      update private.chat_halves x set changed = x.changed + 1
      where x.household_id = (p.r).household_id and x.chat_key = (p.r).chat_key;
    end if;
  end loop;
end
$$;
revoke all on function private.share_lines(text) from public, anon, authenticated;

-- In a copy that was brought in the people of a couple have the numbers another app gave them. Kept,
-- so that Person 1 stays Person 1 for what is written from now on.
create function private.adopt_speakers(r private.chat_halves, s private.chat_halves) returns void
language sql security definer set search_path = '' as $$
  with known as (
    select g.speaker as n, min(coalesce(k.person_id, l.person_id, k.person_key)) as who
    from private.kept_messages g
    join private.kept_messages k on k.household_id = s.household_id and k.chat_key = s.chat_key and k.key = g.key and k.mine
    left join public.odp_member_links l on l.household_id = k.household_id and l.member_key = k.person_key
    where g.household_id = r.household_id and g.chat_key = r.chat_key and not g.mine and g.speaker is not null
    group by g.speaker)
  update private.chat_halves x set speakers = array(
    select coalesce(known.who, '') from generate_series(1, (select max(n) from known)) i left join known on known.n = i order by i)
  where x.household_id = r.household_id and x.chat_key = r.chat_key and x.speakers = '{}' and exists (select 1 from known)
$$;
revoke all on function private.adopt_speakers(private.chat_halves, private.chat_halves) from public, anon, authenticated;

create type private.chat_match as (my_key text, other_household text, other_key text);

-- Halves of other households that fit a half of hh in at least one direction, found by index, and
-- where something is still to be done: someone to be kept apart, or a pair that fits in both
-- directions and is not one open chat yet. (A chat that was ended waits for one the two begin here.)
create function private.chat_matches(hh text) returns setof private.chat_match
language sql stable security definer set search_path = '' as $$
  with m as (
    select x as x, o as o from private.chat_halves x join private.chat_halves o
      on o.peer = x.own and o.household_id <> x.household_id where x.household_id = hh
    union
    select x as x, o as o from private.chat_halves x join private.chat_halves o
      on o.own = x.peer and o.household_id <> x.household_id where x.household_id = hh)
  select (m.x).chat_key, (m.o).household_id, (m.o).chat_key from m
  where case when (m.x).blocked or (m.o).blocked then
      private.apart_due(m.x, m.o) or private.apart_due(m.o, m.x)
    else (m.o).peer = (m.x).own and (m.o).own = (m.x).peer
      and not coalesce((m.x).pair = (m.o).pair and exists (
        select 1 from public.conversations c where c.id = (m.x).conversation_id and c.closed_at is null), false)
      and (not ((m.x).ended or (m.o).ended)
        or exists (select 1 from public.conversations c where c.closed_at is null
                   and c.household_a = least(hh, (m.o).household_id) and c.household_b = greatest(hh, (m.o).household_id)))
    end
  order by (m.x).created_at, 1, 2, 3
$$;
revoke all on function private.chat_matches(text) from public, anon, authenticated;

-- A block that was found by comparing chats is there as long as a half that hh blocks says so, and no
-- longer. This is where that is not so: someone such a half keeps apart, and there is no block (with
-- the key of the half); a block, and no such half any more (without).
create function private.apart_changes(hh text) returns table (other text, chat_key text)
language sql stable security definer set search_path = '' as $$
  select a, min(y.chat_key) from private.chat_halves y cross join unnest(y.apart) a
  where y.household_id = hh and y.block_from in ('here', 'account') and exists (select 1 from public.households h where h.id = a)
    and not exists (select 1 from public.blocks b where b.household_id = hh and b.blocked_household_id = a)
  group by a
  union all
  select b.blocked_household_id, null from public.blocks b
  where b.household_id = hh and b.via = 'account' and not exists (
    select 1 from private.chat_halves y where y.household_id = hh and y.block_from in ('here', 'account')
      and (b.blocked_household_id = any (y.apart) or exists (
        select 1 from private.chat_halves z where z.household_id = b.blocked_household_id and (z.own = y.peer or z.peer = y.own))))
$$;
revoke all on function private.apart_changes(text) from public, anon, authenticated;

-- True when this half already belongs to a half other than the given one that is still here.
create function private.half_taken(h private.chat_halves, p_other text, p_other_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.chat_halves y where y.pair = h.pair and y.household_id <> h.household_id
                   and (y.household_id, y.chat_key) <> (p_other, p_other_key))
$$;
revoke all on function private.half_taken(private.chat_halves, text, text) from public, anon, authenticated;

-- The conversations of hh in which one side brought in lines of its own that the other has not got yet.
create function private.unshared_chats(hh text) returns setof text
language sql stable security definer set search_path = '' as $$
  select distinct a.conversation_id from private.chat_halves a
  join private.chat_halves b on b.pair = a.pair and b.household_id <> a.household_id and b.conversation_id = a.conversation_id
  where a.household_id = hh and exists (
    select 1 from private.kept_messages k where k.mine and k.shared_at is null
      and ((k.household_id = a.household_id and k.chat_key = a.chat_key) or (k.household_id = b.household_id and k.chat_key = b.chat_key)))
$$;
revoke all on function private.unshared_chats(text) from public, anon, authenticated;

-- The profile's account is one the app made, and its owner has not connected it as their own.
create function private.app_account(hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.odp_profile_links l join public.odp_managed_accounts m on m.did = l.did
                 where l.household_id = hh and l.source_home is null
                   and not exists (select 1 from public.odp_connected_accounts c where c.did = l.did))
$$;
revoke all on function private.app_account(text) from public, anon, authenticated;

-- Could profile y still be the other side of a chat that z brought in, because y's account was last read
-- before it would have shown? Known other sides do not count (pair, apart). Both sides have a record of a
-- chat since it began, so an account that was read a day later, or after the record came here, and
-- brought nothing that fits, is not the other side. When it has the other half already, that half can have
-- been blocked since: then only a reading after z's record came counts.
-- For an account the app made: every such chat. It was empty when it was made, and since then the
-- server can read it (0105's job), so this passes in a minute or two.
-- For an account of someone's own: only a chat that z blocked. Only its owner's browser can read it.
create function private.late_for(y text, z text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  ours boolean;
  at timestamptz;
begin
  -- most people brought nothing in, and this is asked for every profile in Browse
  if not exists (select 1 from private.chat_halves h
                 where h.household_id = z and h.app is not null and h.pair is null and h.apart = '{}') then return false; end if;
  select c.did is null, coalesce(r.chats_at, m.created_at, '-infinity') into ours, at
  from public.odp_profile_links l
  left join public.odp_managed_accounts m on m.did = l.did
  left join public.odp_connected_accounts c on c.did = l.did
  left join private.chat_readings r on r.household_id = l.household_id and r.did = l.did
  where l.household_id = y and l.source_home is null and (m.did is not null or c.did is not null);
  if not found then return false; end if;
  return exists (select 1 from private.chat_halves h
                 where h.household_id = z and h.app is not null and h.pair is null and h.apart = '{}'
                   and h.created_at > at - interval '1 day' and h.secret_at > at and (ours or h.blocked))
    or exists (select 1 from private.chat_halves h
               where h.household_id = z and h.app is not null and h.pair is null and h.apart = '{}' and h.known_to <> '{}'
                 and y = any (h.known_to) and h.secret_at > at and (ours or h.blocked));
end
$$;
revoke all on function private.late_for(text, text) from public, anon, authenticated;

-- Not known yet whether one of the two blocked the other in another app: then `viewer` does not see `other`
-- and cannot like them.
create function private.unsure(viewer text, other text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  return private.late_for(viewer, other) or (private.app_account(other) and private.late_for(other, viewer));
end
$$;
revoke all on function private.unsure(text, text) from public, anon, authenticated;

-- Everything that follows from what hh brought in: who is kept apart, which chats open, and which
-- lines the two sides of an open chat share. Everything is checked again with both halves locked.
create function private.settle_halves(hh text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  matches private.chat_match[];
  f private.chat_match;
  x private.chat_halves;
  o private.chat_halves;
  c public.conversations;
  p uuid;
  now_current boolean;
  opened text[];
  loose text[];
  freed text[] := '{}';
  a record;
  cid text;
begin
  -- nearly always there is nothing to do, and then nobody waits for anybody
  if not exists (select 1 from private.chat_matches(hh)) and not exists (select 1 from private.unshared_chats(hh))
     and not exists (select 1 from private.apart_changes(hh)) then return; end if;
  perform pg_advisory_xact_lock(hashtext('chat-halves'));
  matches := array(select (m.my_key, m.other_household, m.other_key)::private.chat_match from private.chat_matches(hh) m);
  opened := array(select private.unshared_chats(hh));
  loose := array(select ch.other from private.apart_changes(hh) ch);
  if cardinality(matches) = 0 and cardinality(opened) = 0 and cardinality(loose) = 0 then return; end if;
  perform 1 from public.conversations y
  where y.id = any (opened)
     or (y.household_a, y.household_b) in (select least(hh, m.other_household), greatest(hh, m.other_household) from unnest(matches) m
                                         union all select least(hh, l), greatest(hh, l) from unnest(loose) l)
  order by y.id for update;
  perform 1 from private.chat_halves y
  where (y.household_id, y.chat_key) in (select hh, m.my_key from unnest(matches) m
                                         union all select m.other_household, m.other_key from unnest(matches) m)
  order by y.household_id, y.chat_key for update;

  -- blocks first: a pair that is kept apart never opens, whichever half came first
  foreach f in array matches loop
    select * into x from private.chat_halves y where y.household_id = hh and y.chat_key = f.my_key;
    select * into o from private.chat_halves y where y.household_id = f.other_household and y.chat_key = f.other_key;
    continue when x.household_id is null or o.household_id is null;
    -- each for themself: when both blocked, one of them taking it back changes nothing
    if private.apart_due(x, o) then perform private.keep_apart(hh, x.chat_key, o.household_id); end if;
    if private.apart_due(o, x) then perform private.keep_apart(o.household_id, o.chat_key, hh); end if;
  end loop;
  for a in select * from private.apart_changes(hh) ch where ch.other = any (loose) loop
    if a.chat_key is not null then perform private.keep_apart(hh, a.chat_key, a.other);
    else
      delete from public.blocks b where b.household_id = hh and b.blocked_household_id = a.other and b.via = 'account';
      freed := freed || a.other;
    end if;
  end loop;

  foreach f in array matches loop
    select * into x from private.chat_halves y where y.household_id = hh and y.chat_key = f.my_key;
    select * into o from private.chat_halves y where y.household_id = f.other_household and y.chat_key = f.other_key;
    continue when x.household_id is null or o.household_id is null or x.household_id = o.household_id;
    -- both halves with their secret, and each commits to the other's secret and account
    continue when x.blocked or o.blocked or x.secret is null or o.secret is null
      or (x.peer = private.half_commitment(o)) is not true or (o.peer = private.half_commitment(x)) is not true;
    continue when private.half_taken(x, o.household_id, o.chat_key) or private.half_taken(o, x.household_id, x.chat_key);
    continue when not private.half_complete(x) or not private.half_complete(o);
    -- one of them may have blocked this chat since the server last read their account: it reads that first
    continue when (private.app_account(hh) and private.late_for(hh, o.household_id))
      or (private.app_account(o.household_id) and private.late_for(o.household_id, hh));
    -- the other side has taken its block back, and was interrupted before this
    delete from public.blocks b where b.household_id = o.household_id and b.blocked_household_id = hh and b.via = 'account'
      and exists (select 1 from private.apart_changes(o.household_id) ch where ch.other = hh and ch.chat_key is null);
    continue when private.blocked_between(hh, o.household_id);
    select * into c from public.conversations y
    where y.household_a = least(hh, o.household_id) and y.household_b = greatest(hh, o.household_id);
    -- whoever ended it does not expect it to be open here; it is the history of a chat they begin here
    continue when (x.ended or o.ended) and (c.id is null or c.closed_at is not null);
    if c.id is null then
      -- a half that is part of someone else's conversation stays there
      continue when x.conversation_id is not null or o.conversation_id is not null;
      continue when not private.may_open_chat(hh) or not private.may_open_chat(o.household_id);
      c.id := private.uid('cv');
      insert into private.chat_joins (conversation_id) values (c.id);
      insert into public.conversations (id, household_a, household_b, kind, created_at)
      values (c.id, least(hh, o.household_id), greatest(hh, o.household_id),
              case when 'friends' in (x.kind, o.kind) then 'friends' else 'date' end, least(x.created_at, o.created_at))
      returning * into c;
    else
      continue when coalesce(x.conversation_id, c.id) <> c.id or coalesce(o.conversation_id, c.id) <> c.id;
      if c.closed_at is not null then
        insert into private.chat_joins (conversation_id) values (c.id)
        on conflict (conversation_id) do update set joined_at = now();
      end if;
    end if;
    p := coalesce(x.pair, o.pair, gen_random_uuid());
    now_current := not exists (select 1 from private.chat_halves y where y.conversation_id = c.id and y.is_current
                                 and (y.household_id, y.chat_key) not in ((x.household_id, x.chat_key), (o.household_id, o.chat_key)));
    update private.chat_halves y set pair = p, conversation_id = c.id, is_current = now_current, changed = y.changed + 1
    where (y.household_id, y.chat_key) in ((x.household_id, x.chat_key), (o.household_id, o.chat_key));
    perform private.adopt_speakers(x, o);
    perform private.adopt_speakers(o, x);
    -- halves first: the trigger gives a new pair only to a side that has none
    if c.closed_at is not null then update public.conversations set closed_at = null where id = c.id; end if;
    if not c.id = any (opened) then opened := opened || c.id; end if;
  end loop;

  -- a chat that was open here goes on when nobody blocks any more, as after an unblocking here (where a
  -- secret is gone or stands alone it gets a new pair), unless one of the two ended it
  update public.conversations y set closed_at = null
  where y.closed_at is not null and not private.blocked_between(y.household_a, y.household_b)
    and (y.household_a, y.household_b) in (select least(hh, l), greatest(hh, l) from unnest(freed) l)
    and not exists (select 1 from private.chat_halves h where h.conversation_id = y.id and h.is_current and h.ended);

  foreach cid in array opened loop
    perform private.share_lines(cid);
  end loop;
end
$$;
revoke all on function private.settle_halves(text) from public, anon, authenticated;

-- All `chat` records of the account have been handed in, or it has none: what follows from them is done in
-- the same transaction, so a block stands at the moment the profile shows.
create function private.chats_were_read(hh text, p_did text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.start_reading(hh, p_did);
  update private.chat_readings r set chats_at = now(), asks = 0, ask_at = now() + interval '2 minutes' where r.household_id = hh;
  perform private.settle_halves(hh);
end
$$;
revoke all on function private.chats_were_read(text, text) from public, anon, authenticated;

-- The app calls this after the chats (p_read: these were all of them), and again after the messages. It
-- answers nothing: whether anything came of it shows only in the lists of chats.
create function public.connect_my_chats(p_did text, p_read boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare
  hh text := private.my_chat_account(p_did);
begin
  if p_read then perform private.chats_were_read(hh, p_did);
  else perform private.settle_halves(hh);
  end if;
end
$$;
revoke all on function public.connect_my_chats(text, boolean) from public, anon, authenticated;
grant execute on function public.connect_my_chats(text, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. nobody is shown before their account was read

-- The profile has an account its owner connected, and nobody has said since then that all chats of it were
-- handed in. Before the profile is linked to its account that is the account of the first person here:
-- nobody else can link it (ownsProfileLink in odp-bind). The own account of somebody else in the profile, the
-- partner in a couple, does not count: the profile is not in it and never will be while the first person is
-- here, so its chats could not be read here and waiting for them would hide the couple for good.
create function private.chats_unread(hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.odp_connected_accounts c
    where case when exists (select 1 from public.odp_profile_links l where l.household_id = hh)
        then c.did = (select l.did from public.odp_profile_links l where l.household_id = hh)
        else c.user_id = (select a.user_id from public.people p join public.accounts a on a.person_id = p.id
                          where p.household_id = hh and p.joined order by p.position, p.id limit 1) end
      and not exists (select 1 from private.chat_readings r
                      where r.household_id = hh and r.did = c.did and r.chats_at >= c.connected_at))
$$;
revoke all on function private.chats_unread(text) from public, anon, authenticated;

-- Who is shown to others (0036): everything that shows a profile asks this.
create or replace function private.odp_profile_active(hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select (not exists (select 1 from public.odp_profile_links l where l.household_id = hh)
     or exists (select 1 from public.odp_profile_links l where l.household_id = hh and l.active
       and (l.source_home is null or l.last_seen_at > now() - interval '30 minutes')))
    and not private.chats_unread(hh)
$$;

-- Who is shown to this viewer (0056), with the last condition added. A sample is nobody, so it still shows.
create or replace function private.listing_visible(viewer text, l public.listings) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  vh text := private.household_of(viewer);
begin
  if not private.is_live(l) then return false; end if;
  if vh is not null and vh = l.household_id then return true; end if;
  if vh is not null and private.blocked_between(vh, l.household_id) then return false; end if;
  if private.odp_sample_live(l.household_id) then return true; end if;
  if vh is null then return false; end if;
  return (private.fits_viewer(l, vh)).fits
    and not private.chats_unread(vh) and not private.unsure(vh, l.household_id);
end
$$;

-- 0056's, and nobody sends a like before their own account was read. (Taking one back asks for the same
-- permission, and is always possible.)
create or replace function private.require_may(a private.actor, what text, label text) returns void
language plpgsql stable security definer set search_path = '' as $$
declare
  allowed boolean;
begin
  if a.door = 'assistant' then
    select case what
             when 'browse' then m.browse when 'post_listings' then m.post_listings
             when 'send_likes' then m.send_likes when 'answer_likes' then m.answer_likes
             when 'chat' then m.chat when 'say_yes' then m.say_yes
           end
      into allowed
    from public.mandates m where m.person_id = a.person_id;
    if not coalesce(allowed, false) then
      perform private.fail('not_permitted', 'Your person has not allowed the assistant to ' || label
        || '. Only they can change that, on Your account in the app.');
    end if;
  end if;
  if what = 'send_likes' and label = 'send likes' and private.chats_unread(private.household_of(a.person_id)) then
    perform private.fail('reading_chats', 'We first look at who you blocked in other dating apps. Try your like again when that is done.');
  end if;
end
$$;

-- The same for the like itself, whoever sends it and with whichever listing in hand; and once more for a
-- block, which may have been read since send_like looked. (Fired after the refusals of 0056, by its name.)
create function private.unread_like() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_example(new.to_household_id) or private.is_example(new.from_household_id) then return new; end if;
  if private.chats_unread(new.from_household_id) or private.chats_unread(new.to_household_id)
     or private.unsure(new.from_household_id, new.to_household_id)
     or private.blocked_between(new.from_household_id, new.to_household_id) then
    perform private.fail('listing_not_live', 'That listing is not on the browse.');
  end if;
  return new;
end
$$;
revoke all on function private.unread_like() from public, anon, authenticated;
create trigger unread_like before insert on public.likes for each row execute function private.unread_like();

-- 0056's, and the member is told while their own profile waits for this (me.reading).
create or replace function public.browse_view() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare viewer text;
begin
  perform private.settle();
  viewer := private.my_person();
  return jsonb_build_object(
    'state', private.view_for(viewer),
    'me', public.my_account() || case when private.chats_unread(private.household_of(viewer))
                                   then jsonb_build_object('reading', true) else '{}' end,
    'odp_links', private.odp_links_for_viewer(viewer),
    'odp_member_keys', private.odp_member_keys_for_viewer(viewer),
    'odp_sample_ids', private.odp_sample_ids()
  );
end
$$;

-- The accounts the app made that a chat somebody brought in waits for (private.late_for, for all of them at
-- once), and that the server may read now.
create function private.chat_readings_due() returns table (household_id text, user_id uuid, did text)
language sql stable security definer set search_path = '' as $$
  with accounts as (
    select l.household_id, m.user_id, m.did, coalesce(r.chats_at, m.created_at) as at, r.ask_at
    from public.odp_managed_accounts m
    join public.odp_profile_links l on l.did = m.did and l.author_user_id = m.user_id
    left join private.chat_readings r on r.household_id = l.household_id and r.did = l.did
    where m.own_password_at is null and not exists (select 1 from public.odp_connected_accounts c where c.did = m.did)
      and coalesce(r.ask_at, '-infinity') <= now())
  select a.household_id, a.user_id, a.did from accounts a
  where a.at < (select max(least(w.secret_at, w.created_at + interval '1 day')) from private.chat_halves w
                where w.app is not null and w.pair is null and w.apart = '{}')
     or exists (select 1 from private.chat_halves w
                where w.app is not null and w.pair is null and w.apart = '{}' and w.known_to <> '{}'
                  and a.household_id = any (w.known_to) and a.at < w.secret_at)
  order by a.ask_at nulls first, a.household_id
$$;
revoke all on function private.chat_readings_due() from public, anon, authenticated;

-- One of them for one reader, or null. Nobody else gets it for the next three minutes.
create function public.claim_chat_reading() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d record;
begin
  for d in select * from private.chat_readings_due() limit 20 loop
    perform private.start_reading(d.household_id, d.did);
    update private.chat_readings r set ask_at = now() + interval '3 minutes', asks = r.asks + 1
    where r.household_id = d.household_id and coalesce(r.ask_at, '-infinity') <= now();
    if found then return jsonb_build_object('user_id', d.user_id, 'did', d.did); end if;
  end loop;
  return null;
end
$$;
revoke all on function public.claim_chat_reading() from public, anon, authenticated;
grant execute on function public.claim_chat_reading() to service_role;

-- The profile of an account the app made, for the server that read it.
create function private.app_chat_account(p_user_id uuid, p_did text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  hh text := (select l.household_id from public.odp_profile_links l
              where l.did = p_did and l.author_user_id = p_user_id and private.app_account(l.household_id));
begin
  if hh is null then perform private.fail('not_yours', 'These chats are not from an account of this app.'); end if;
  return hh;
end
$$;
revoke all on function private.app_chat_account(uuid, text) from public, anon, authenticated;

create function public.bring_account_chats(p_user_id uuid, p_did text, p_chats jsonb) returns jsonb
language sql security definer set search_path = '' as $$
  select private.bring_chats_of(private.app_chat_account(p_user_id, p_did), p_did, p_chats)
$$;
revoke all on function public.bring_account_chats(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.bring_account_chats(uuid, text, jsonb) to service_role;

-- p_read: all chats of the account were handed in, or it has none. Otherwise the server asks again after
-- 1, 2, 4 and then every 5 minutes.
create function public.finish_chat_reading(p_user_id uuid, p_did text, p_read boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  hh text := private.app_chat_account(p_user_id, p_did);
begin
  if p_read then perform private.chats_were_read(hh, p_did);
  else
    update private.chat_readings r set ask_at = now() + private.chat_copy_pause(greatest(r.asks, 1), true)
    where r.household_id = hh and r.did = p_did;
  end if;
end
$$;
revoke all on function public.finish_chat_reading(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.finish_chat_reading(uuid, text, boolean) to service_role;

-- 0105's job, which now also comes for these.
create or replace function private.run_chat_copies() returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  k text;
  u text;
begin
  if not exists (select 1 from private.chat_copy_accounts a
                 where a.household_id in (select e.household_id from private.chat_copies e)
                   and private.chat_copies_due_here(a))
     and not exists (select 1 from private.chat_readings_due()) then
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

-- ---------------------------------------------------------------------------------------------
-- 6. chats that are only to be read

-- True when the two write to each other here (what list_conversations lists).
create function private.half_open(h private.chat_halves) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.conversations c where c.id = h.conversation_id and private.in_conversation(h.household_id, c))
$$;
revoke all on function private.half_open(private.chat_halves) from public, anon, authenticated;

-- Which person of household hh wrote a line: as known here, by the key of their profile, or the only
-- person there is. Null when it is not known.
create function private.line_person(hh text, p_person_id text, p_person_key text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select p.id from public.people p where p.id = p_person_id and p.household_id = hh),
    (select l.person_id from public.odp_member_links l join public.people p on p.id = l.person_id and p.household_id = hh
     where l.household_id = hh and l.member_key = p_person_key),
    (select min(p.id) from public.people p where p.household_id = hh having count(*) = 1))
$$;
revoke all on function private.line_person(text, text, text) from public, anon, authenticated;

-- The newest lines of the owner's own copy of one chat (before a line, to page back): what was
-- brought in, and what was written here. A person is named only on the owner's own side.
create function private.earlier_lines(h private.chat_halves, p_limit integer, p_before_at timestamptz default null,
  p_before_key text default null)
returns table (key text, at timestamptz, mine boolean, person_id text, speaker smallint, via text, body text)
language sql stable security definer set search_path = '' as $$
  select u.* from (
    (select k.key, k.written_at, k.mine,
       case when k.mine then private.line_person(h.household_id, k.person_id, k.person_key) end,
       k.speaker, k.via, k.body
     from private.kept_messages k where k.household_id = h.household_id and k.chat_key = h.chat_key
       and (p_before_at is null or (k.written_at, k.key) < (p_before_at, p_before_key))
     order by k.written_at desc, k.key desc limit p_limit)
    union all
    (select mk.key, m.created_at, m.household_id = h.household_id,
       case when m.household_id = h.household_id then private.line_person(h.household_id, m.person_id, null) end,
       case when m.household_id <> h.household_id then mk.speaker end,
       case when m.via = 'assistant' then 'assistant' else 'person' end, m.body
     from public.messages m join private.message_keys mk on mk.message_id = m.id
     where h.is_current and m.conversation_id = h.conversation_id
       and (p_before_at is null or (m.created_at, mk.key) < (p_before_at, p_before_key))
       and not exists (select 1 from private.kept_messages k where k.household_id = h.household_id and k.key = mk.key)
     order by m.created_at desc, mk.key desc limit p_limit)
  ) u (key, at, mine, person_id, speaker, via, body)
  order by u.at desc, u.key desc limit p_limit
$$;
revoke all on function private.earlier_lines(private.chat_halves, integer, timestamptz, text) from public, anon, authenticated;

create function private.earlier_line_json(p_key text, p_at timestamptz, p_mine boolean, p_person text, p_speaker smallint,
  p_via text, p_body text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object('id', 'old_' || p_key, 'mine', p_mine, 'person_id', p_person,
    'person', (select p.name from public.people p where p.id = p_person), 'speaker', p_speaker, 'via', p_via, 'text', p_body, 'at', private.iso(p_at)))
$$;
revoke all on function private.earlier_line_json(text, timestamptz, boolean, text, smallint, text, text) from public, anon, authenticated;

-- A chat of household hh that is only to be read, by its id here ("old_" and the key of the owner's
-- own record), or null. A chat its owner blocked here is gone for them, as it always was.
create function private.my_earlier_chat(hh text, p_id text) returns private.chat_halves
language sql stable security definer set search_path = '' as $$
  select h from private.chat_halves h
  where h.household_id = hh and p_id ~ '^old_' and h.chat_key = substr(p_id, 5) and h.block_from is distinct from 'here'
$$;
revoke all on function private.my_earlier_chat(text, text) from public, anon, authenticated;

-- [{"id", "read_only", "app", "created_at", "note", "last_message"}], the latest first; of the last
-- message only its first 300 characters. Nothing here says why a chat is only to be read.
create function public.list_earlier_chats(p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
begin
  a := private.actor(p_key);
  perform private.require_may(a, 'chat', 'read and write messages');
  me := private.mine(a.person_id);
  return coalesce((
    select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', 'old_' || h.chat_key, 'read_only', true, 'app', coalesce(h.app, private.brand('Cherishly')),
        'created_at', private.iso(h.created_at), 'note', h.note,
        'last_message', private.earlier_line_json(l.key, l.at, l.mine, l.person_id, l.speaker, l.via, left(l.body, 300))))
      order by l.at desc, h.chat_key)
    from private.chat_halves h cross join lateral private.earlier_lines(h, 1) l
    where h.household_id = me.household_id and h.block_from is distinct from 'here' and not private.half_open(h)), '[]');
end
$$;
revoke all on function public.list_earlier_chats(text) from public;
grant execute on function public.list_earlier_chats(text) to anon, authenticated;

-- One of them with its newest lines, or those before a line, oldest first. When the chat has opened
-- (again): {"opened_as": the conversation}.
create function public.read_earlier_chat(p_chat_id text, p_before text default null, p_limit integer default 50,
  p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
  h private.chat_halves;
  lim integer := greatest(1, least(coalesce(p_limit, 50), 200));
  b_at timestamptz;
  b_key text := substr(p_before, 5);
begin
  a := private.actor(p_key);
  perform private.require_may(a, 'chat', 'read and write messages');
  me := private.mine(a.person_id);
  h := private.my_earlier_chat(me.household_id, p_chat_id);
  if h.chat_key is null then
    perform private.fail('not_found', 'There is no conversation ' || coalesce(left(p_chat_id, 40), '') || '.');
  end if;
  if private.half_open(h) then return jsonb_build_object('opened_as', h.conversation_id); end if;
  if p_before is not null then
    select k.written_at into b_at from private.kept_messages k
    where k.household_id = h.household_id and k.chat_key = h.chat_key and k.key = b_key;
    if b_at is null and h.is_current then
      select m.created_at into b_at from private.message_keys mk join public.messages m on m.id = mk.message_id
      where mk.conversation_id = h.conversation_id and mk.key = b_key;
    end if;
  end if;
  return jsonb_build_object(
    'conversation', jsonb_strip_nulls(jsonb_build_object(
      'id', 'old_' || h.chat_key, 'read_only', true, 'app', coalesce(h.app, private.brand('Cherishly')),
      'created_at', private.iso(h.created_at), 'note', h.note)),
    'messages', coalesce((
      select jsonb_agg(private.earlier_line_json(l.key, l.at, l.mine, l.person_id, l.speaker, l.via, l.body) order by l.at, l.key)
      from private.earlier_lines(h, lim, b_at, b_key) l), '[]'));
end
$$;
revoke all on function public.read_earlier_chat(text, text, integer, text) from public;
grant execute on function public.read_earlier_chat(text, text, integer, text) to anon, authenticated;

-- The owner's private note about such a chat; empty takes it away. It is also written into the
-- `chat` record in their account.
create function public.note_earlier_chat(p_chat_id text, p_note text, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  h private.chat_halves;
  v text := nullif(private.record_text(p_note), '');
begin
  perform private.require_may(a, 'chat', 'read and write messages');
  me := private.mine(a.person_id);
  h := private.my_earlier_chat(me.household_id, p_chat_id);
  if h.chat_key is null or private.half_open(h) then
    perform private.fail('not_found', 'There is no conversation ' || coalesce(left(p_chat_id, 40), '') || '.');
  end if;
  if char_length(v) > 1000 then perform private.fail('too_long', 'Keep the note under 1000 characters.'); end if;
  update private.chat_halves x set note = v where x.household_id = h.household_id and x.chat_key = h.chat_key;
  insert into private.chat_copy_accounts (household_id) values (h.household_id) on conflict (household_id) do nothing;
  insert into private.chat_copies as e (household_id, chat_key, noted, whole) values (h.household_id, h.chat_key, true, false)
  on conflict (household_id, chat_key) where message_key is null do update
    set rev = e.rev + 1, noted = true, attempts = 0, next_try_at = now();
  return jsonb_strip_nulls(jsonb_build_object('ok', true, 'note', v));
end
$$;
revoke all on function public.note_earlier_chat(text, text, text) from public;
grant execute on function public.note_earlier_chat(text, text, text) to anon, authenticated;

-- Every chat of a household that is about to go (or to leave) becomes the other side's chat to read:
-- the text stays with them, in their own copy, without the one who goes. Call it before a person, a
-- message or the household is deleted; calling it twice changes nothing. The other side's half keeps
-- its secret, so the chat opens again if the same account comes back. A half that its owner blocked
-- keeps its commitments, so the same account is kept apart again.
create function private.leave_chats_behind(hh text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  c public.conversations;
begin
  for c in select * from public.conversations x where hh in (x.household_a, x.household_b) order by x.id for update loop
    insert into private.kept_messages (household_id, chat_key, key, mine, person_id, speaker, via, body, written_at)
    select h.household_id, h.chat_key, mk.key, m.household_id = h.household_id,
      case when m.household_id = h.household_id then m.person_id end,
      case when m.household_id <> h.household_id then mk.speaker end,
      case when m.via = 'assistant' then 'assistant' else 'person' end, m.body, m.created_at
    from private.chat_halves h
    join public.messages m on m.conversation_id = h.conversation_id
    join private.message_keys mk on mk.message_id = m.id
    where h.conversation_id = c.id and h.household_id <> hh and h.is_current
    on conflict (household_id, key) do nothing;
    update private.chat_halves h set conversation_id = null, pair = null, is_current = true
    where h.conversation_id = c.id and h.household_id <> hh;
  end loop;
  update private.chat_halves h set apart = array_remove(h.apart, hh) where hh = any (h.apart);
end
$$;
revoke all on function private.leave_chats_behind(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. an open chat with lines that were brought in

-- Where a line stands in an open conversation. A line that was brought in stands behind the last message
-- written here before it (seq), then by time and key; `who` because both can have written under one key.
create type private.line_mark as (seq bigint, old boolean, at timestamptz, key text, who text);

-- (Two messages sent at the same moment can have their times and numbers in different orders, so the
-- highest number of the last few counts: a later time never gets a lower place.)
create function private.seq_at(cid text, p_at timestamptz) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(max(x.seq), 0) from (
    select m.seq from public.messages m where m.conversation_id = cid and m.created_at <= p_at
    order by m.created_at desc, m.seq desc limit 20) x
$$;
revoke all on function private.seq_at(text, timestamptz) from public, anon, authenticated;

-- The place of the line with this id ("old_", its key, and "_me" or "_you"; or a message's id), or null.
-- For a message `at` is the time from which on brought lines stand behind it.
-- (plpgsql on purpose: as one SQL query with a union, returning the row crashed Postgres 17.11.)
create function private.line_mark(cid text, hh text, p_id text) returns private.line_mark
language plpgsql stable security definer set search_path = '' as $$
declare
  r private.line_mark;
begin
  if p_id ~ '^old_' then
    r.key := substr(p_id, 5, 13);
    r.who := substr(p_id, 18);
    r.old := true;
    -- the author's own account first, then the reader's copy
    select k.written_at into r.at
    from private.chat_halves h join private.kept_messages k on k.household_id = h.household_id and k.chat_key = h.chat_key
    where h.conversation_id = cid and k.key = r.key
      and case when h.household_id = hh then k.mine = (r.who = '_me') else k.mine and k.shared_at is not null and r.who = '_you' end
    order by h.household_id = hh limit 1;
    if not found then return null; end if;
    r.seq := private.seq_at(cid, r.at);
  else
    select m.seq into r.seq from public.messages m where m.id = p_id and m.conversation_id = cid;
    if not found then return null; end if;
    r.old := false;
    r.key := '';
    r.who := '';
    select min(x.created_at) into r.at from (select m.created_at from public.messages m
      where m.conversation_id = cid and m.seq >= r.seq order by m.seq limit 20) x;
  end if;
  return r;
end
$$;
revoke all on function private.line_mark(text, text, text) from public, anon, authenticated;

-- Does hh see this line of half h? Their own words, the other side's words as the other side's account
-- has them, and what stands only in their own copy.
create function private.line_shown(h private.chat_halves, k private.kept_messages, hh text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when h.household_id <> hh then k.mine and k.shared_at is not null
    else k.mine or not exists (
      select 1 from private.chat_halves oh join private.kept_messages o on o.household_id = oh.household_id and o.chat_key = oh.chat_key
      where oh.pair = h.pair and oh.household_id <> h.household_id and o.key = k.key and o.mine and o.shared_at is not null) end
$$;
revoke all on function private.line_shown(private.chat_halves, private.kept_messages, text) from public, anon, authenticated;

-- The lines brought in that hh sees in this conversation (see the head of this file): the newest, or
-- the newest before a mark, or the oldest after one. At most p_limit of each half, so a long history
-- costs no more than a short one.
create function private.old_lines(c public.conversations, hh text, p_limit integer, b private.line_mark, f private.line_mark)
returns table (seq bigint, at timestamptz, key text, who text, line jsonb)
language sql stable security definer set search_path = '' as $$
  select x.seq, x.at, x.key, x.who, jsonb_strip_nulls(jsonb_build_object(
      'id', 'old_' || x.key || x.who, 'seq', x.seq, 'conversation_id', c.id, 'household_id', x.author, 'mine', x.author = hh,
      'author', coalesce(p.name, (select y.display_name from public.households y where y.id = x.author)),
      'person_id', p.id, 'via', x.via, 'text', x.body, 'at', private.iso(x.at), 'from', coalesce(x.app, private.brand('Cherishly'))))
  from (
    select private.seq_at(c.id, k.written_at) as seq, k.written_at as at, k.key, case when k.mine = (h.household_id = hh) then '_me' else '_you' end as who,
      case when k.mine then h.household_id else private.other_side(c, hh) end as author, k.mine, k.person_id, k.person_key, k.via, k.body, h.app
    from private.chat_halves h cross join lateral (
      (select l.* from private.kept_messages l
       where f.at is null and l.household_id = h.household_id and l.chat_key = h.chat_key and private.line_shown(h, l, hh)
         and (b.at is null or (l.written_at <= b.at
              and (l.written_at, l.key, case when l.mine = (h.household_id = hh) then '_me' else '_you' end) < (b.at, b.key, b.who)))
       order by l.written_at desc, l.key desc limit p_limit)
      union all
      (select l.* from private.kept_messages l
       where f.at is not null and l.household_id = h.household_id and l.chat_key = h.chat_key and private.line_shown(h, l, hh)
         and l.written_at >= f.at and (l.written_at, l.key, case when l.mine = (h.household_id = hh) then '_me' else '_you' end) > (f.at, f.key, f.who)
         and (b.at is null or (l.written_at, l.key, case when l.mine = (h.household_id = hh) then '_me' else '_you' end) < (b.at, b.key, b.who))
       order by l.written_at, l.key limit p_limit)) k
    where h.conversation_id = c.id) x
  left join public.people p on x.mine and p.id = private.line_person(x.author, x.person_id, x.person_key)
$$;
revoke all on function private.old_lines(public.conversations, text, integer, private.line_mark, private.line_mark) from public, anon, authenticated;

create function private.has_old_lines(c public.conversations) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.chat_halves h join private.kept_messages k
                   on k.household_id = h.household_id and k.chat_key = h.chat_key
                 where h.conversation_id = c.id)
$$;
revoke all on function private.has_old_lines(public.conversations) from public, anon, authenticated;

-- What hh reads in such a conversation, messages and brought lines in their common order: the newest,
-- the newest before a mark, or the oldest after one.
create function private.joined_lines(c public.conversations, hh text, p_limit integer, b private.line_mark default null,
  f private.line_mark default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(z.line order by z.n), '[]')
  from (
    select y.n, coalesce(y.line, (select private.message_json(m, hh) from public.messages m where m.id = y.mid)) as line
    from (
      select x.*, row_number() over (order by x.seq, x.old, x.at, x.key, x.who) as n
      from (
        (select m.seq, false as old, null::timestamptz as at, null::text as key, null::text as who, m.id as mid, null::jsonb as line
         from public.messages m where m.conversation_id = c.id
           and (b.at is null or m.seq < b.seq or (b.old and m.seq = b.seq)) and (f.at is null or m.seq > f.seq)
         order by case when f.at is not null then m.seq end asc, m.seq desc limit p_limit)
        union all
        select l.seq, true, l.at, l.key, l.who, null, l.line from private.old_lines(c, hh, p_limit, b, f) l) x) y
    order by case when f.at is not null then y.n else -y.n end limit p_limit) z
$$;
revoke all on function private.joined_lines(public.conversations, text, integer, private.line_mark, private.line_mark) from public, anon, authenticated;

create or replace function private.unread_in(c public.conversations, hh text) returns integer
language sql stable security definer set search_path = '' as $$
  with r as (select coalesce((select cm.last_read_at from public.conversation_members cm
                              where cm.conversation_id = c.id and cm.household_id = hh), '-infinity'::timestamptz) as at)
  select ((select count(*) from public.messages m, r
           where m.conversation_id = c.id and m.household_id <> hh and m.like_id is null and m.created_at > r.at)
        -- lines from the other side's account that were news here
        + (select count(*) from private.chat_halves h join private.kept_messages k
             on k.household_id = h.household_id and k.chat_key = h.chat_key, r
           where h.conversation_id = c.id and h.household_id <> hh and k.fresh and k.shared_at > r.at))::integer
$$;

-- When the chat last had something new to read, for the order of the list.
create function private.last_line_at(c public.conversations, hh text) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select coalesce(greatest((select max(m.created_at) from public.messages m where m.conversation_id = c.id),
                           (select max(l.at) from private.old_lines(c, hh, 1, null, null) l)), c.created_at)
$$;
revoke all on function private.last_line_at(public.conversations, text) from public, anon, authenticated;

create or replace function private.conversation_json(c public.conversations, hh text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', c.id, 'like_id', c.like_id, 'created_at', private.iso(c.created_at),
    'closed', c.closed_at is not null, 'kind', c.kind,
    'other', (select jsonb_strip_nulls(jsonb_build_object(
                'id', h.id, 'display_name', h.display_name, 'kind', h.kind, 'picture', h.picture,
                'picture_kind', h.picture_kind, 'example', case when h.example then true end))
              from public.households h where h.id = private.other_side(c, hh)),
    'last_message', case when private.has_old_lines(c) then
        private.joined_lines(c, hh, 1) -> 0
      else (select private.message_json(m, hh) from public.messages m
            where m.conversation_id = c.id order by m.seq desc limit 1) end,
    'unread', private.unread_in(c, hh),
    -- since when a chat from another app is open here
    'joined_at', (select private.iso(j.joined_at) from private.chat_joins j where j.conversation_id = c.id),
    -- grows when older lines came in: what a page has shown so far is then read again
    'history', (select nullif(sum(h.changed), 0) from private.chat_halves h where h.conversation_id = c.id and h.household_id = hh)))
$$;

create or replace function public.list_conversations(p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
begin
  perform private.settle();
  a := private.actor(p_key);
  perform private.require_may(a, 'chat', 'read and write messages');
  me := private.mine(a.person_id);
  return coalesce((
    select jsonb_agg(private.conversation_json(c, me.household_id) order by private.last_line_at(c, me.household_id) desc, c.id)
    from public.conversations c
    where private.in_conversation(me.household_id, c)), '[]');
end
$$;

-- As in 0011; a conversation with lines that were brought in is read in their common order.
create or replace function public.read_messages(p_conversation_id text, p_before text default null, p_after text default null,
  p_limit integer default 50, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
  c public.conversations;
  lim integer := greatest(1, least(coalesce(p_limit, 50), 200));
  before_seq bigint;
  after_seq bigint;
begin
  a := private.actor(p_key);
  perform private.require_may(a, 'chat', 'read and write messages');
  me := private.mine(a.person_id);
  c := private.my_conversation(me.household_id, p_conversation_id);
  if private.has_old_lines(c) then
    return jsonb_build_object(
      'conversation', private.conversation_json(c, me.household_id),
      'messages', private.joined_lines(c, me.household_id, lim,
        private.line_mark(c.id, me.household_id, p_before), private.line_mark(c.id, me.household_id, p_after)));
  end if;
  if p_before is not null then
    select m.seq into before_seq from public.messages m where m.id = p_before and m.conversation_id = c.id;
  end if;
  if p_after is not null then
    select m.seq into after_seq from public.messages m where m.id = p_after and m.conversation_id = c.id;
  end if;
  return jsonb_build_object(
    'conversation', private.conversation_json(c, me.household_id),
    'messages', coalesce((
      select jsonb_agg(private.message_json(x, me.household_id) order by x.seq)
      from (select * from public.messages m
            where m.conversation_id = c.id
              and (before_seq is null or m.seq < before_seq)
              and (after_seq is null or m.seq > after_seq)
            -- after a cursor (polling): the oldest ones after it, so nothing is skipped when
            -- many arrive at once; otherwise the newest ones (or the newest before a cursor)
            order by case when after_seq is not null then m.seq end asc,
                     m.seq desc
            limit lim) x), '[]'));
end
$$;

-- As in 0079, with two changes marked "0107".
create or replace function public.send_message(p_conversation_id text, p_text text, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor;
  me public.people;
  c public.conversations;
  body text;
  m public.messages;
begin
  a := private.actor(p_key);
  perform private.require_may(a, 'chat', 'read and write messages');
  me := private.mine(a.person_id);
  -- 0079: a closed profile writes no messages (it still reads its chats)
  if private.profile_closed(me.household_id) then
    perform private.fail('profile_closed', 'Your profile is closed. It can no longer send or answer likes or write messages.');
  end if;
  -- 0107: said of the id alone, so it says the same whatever became of the chat
  if p_conversation_id ~ '^old_' then
    perform private.fail('read_only', 'You can only read this chat. If this person comes here too, you can write to each other again.');
  end if;
  c := private.my_conversation(me.household_id, p_conversation_id);
  -- the conversation row stays locked until this message is in, so a block (which closes the
  -- conversation in the same row) waits for it, or this waits for the block and sees it
  perform 1 from public.conversations x where x.id = c.id for update;
  c := private.my_conversation(me.household_id, p_conversation_id);
  if c.closed_at is not null then
    perform private.fail('closed', 'This conversation is closed.');
  end if;
  -- 0079: nobody writes to a closed profile (the chat still reads)
  if private.profile_closed(case when c.household_a = me.household_id then c.household_b else c.household_a end) then
    perform private.fail('profile_closed', 'This profile is closed. It no longer receives likes or messages.');
  end if;
  -- nobody is behind a made-up profile, so a message to one is refused (an old chat still reads)
  if exists (select 1 from public.households h
             where h.id = case when c.household_a = me.household_id then c.household_b else c.household_a end
               and h.example) then
    perform private.fail('sample_profile', 'This is a fictional sample profile. No person receives likes or messages here.');
  end if;
  -- text only: control characters other than line breaks and tabs are dropped
  body := private.trim(regexp_replace(coalesce(p_text, ''), '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g'));
  if body = '' then perform private.fail('empty', 'Write something first.'); end if;
  if char_length(body) > 2000 then
    perform private.fail('too_long', 'Keep a message under 2000 characters (it has ' || char_length(body) || ').');
  end if;
  perform pg_advisory_xact_lock(hashtext('cherishly:message:' || me.household_id));
  if (select count(*) from public.messages x where x.household_id = me.household_id
      and x.like_id is null and x.created_at > now() - interval '1 minute') >= 20 then
    perform private.fail('slow_down', 'That is a lot of messages in a minute. Wait a moment, then send again.');
  end if;
  -- 0107: with what the account brought that was news to someone
  if private.sent_today(me.household_id) >= 500 then
    perform private.fail('daily_limit', 'Your account has sent 500 messages today, the most for one day. Try again tomorrow.');
  end if;
  insert into public.messages (id, conversation_id, household_id, person_id, via, body)
  values (private.uid('msg'), c.id, me.household_id, me.id, a.door, body)
  returning * into m;
  -- writing in the app means the person has the chat open: read up to here (an assistant's
  -- message does not, the person may not have seen the chat yet)
  if a.door = 'person' then
    insert into public.conversation_members (conversation_id, household_id, last_read_at)
    values (c.id, me.household_id, now())
    on conflict (conversation_id, household_id) do update set last_read_at = now();
  end if;
  update public.households set last_active = now() where id = me.household_id;
  return private.message_json(m, me.household_id);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 8. a block that came from an account is nobody's list entry
--
-- Its owner blocked a chat, not a profile of this app. Naming the profile would tell them that this
-- person is here and who they are.

drop policy blocks_read on public.blocks;
create policy blocks_read on public.blocks for select to authenticated
  using (household_id = (select private.my_household()) and via <> 'account');

create or replace function public.my_blocks(p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  hh text := private.household_of(a.person_id);
begin
  perform private.require_may(a, 'browse', 'see who you blocked');
  return coalesce((
    select jsonb_agg(jsonb_build_object('household_id', b.blocked_household_id,
                                        'display_name', h.display_name, 'via', b.via,
                                        'at', private.iso(b.created_at))
                     order by b.created_at desc)
    from public.blocks b join public.households h on h.id = b.blocked_household_id
    where b.household_id = hh and b.via <> 'account'), '[]');
end
$$;

create or replace function public.unblock_household(p_household_id text, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  name text := (select h.display_name from public.households h where h.id = p_household_id);
  cid text;
begin
  perform private.require_may(a, 'browse', 'unblock profiles');
  me := private.mine(a.person_id);
  delete from public.blocks where household_id = me.household_id and blocked_household_id = p_household_id and via <> 'account';
  if not found then perform private.fail('not_found', 'You have not blocked that profile.'); end if;
  select c.id into cid from public.conversations c
  where c.household_a = least(me.household_id, p_household_id) and c.household_b = greatest(me.household_id, p_household_id) for update;
  -- this side's block does not come back, whichever of its chats with that profile said blocked
  update private.chat_halves h set block_from = 'lifted'
  where h.household_id = me.household_id and h.blocked and (h.conversation_id = cid or p_household_id = any (h.apart));
  -- unless the other side still blocks: then nothing opens
  if not private.blocked_between(me.household_id, p_household_id) then
    update public.conversations set closed_at = null where id = cid;
  end if;
  perform private.log(me.household_id, me.id, a.door, me.name || ' unblocked ' || coalesce(name, 'a profile') || '.');
  return jsonb_build_object('ok', true);
end
$$;

create or replace function private.knows_household(hh text, other text) returns boolean
language sql stable security definer set search_path = '' as $$
  select other <> hh and (
    exists (select 1 from public.conversations c
            where (c.household_a = hh and c.household_b = other)
               or (c.household_b = hh and c.household_a = other))
    or exists (select 1 from public.likes k
               where (k.from_household_id = hh and k.to_household_id = other)
                  or (k.to_household_id = hh and k.from_household_id = other))
    or exists (select 1 from public.blocks b where b.household_id = hh and b.blocked_household_id = other and b.via <> 'account')
    or exists (select 1 from public.listings l, public.people p
               where l.household_id = other and p.household_id = hh
                 and private.listing_visible(p.id, l)))
$$;

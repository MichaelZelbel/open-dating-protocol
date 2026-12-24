-- Review fixes, part two (2026-12-09): the open half. The closed half (the waitlist's mail, a closed
-- profile and Telegram, what a deleted account or a closed profile leaves in Cherishly's own
-- records) is 0083_closed_review_fixes.sql.
--
-- 1. A limit per key on the assistant door. Every keyed call goes through private.actor, and a call
--    such as assistant_view writes (private.settle, private.refresh_examples), so one key could keep
--    the database busy. private.actor now counts the calls of every assistant address it accepts:
--    at most 60 in a minute and 5,000 in 24 hours. Past either it refuses with code
--    'too_many_calls' and a sentence that says when the address works again.
--    - The count is a log of calls (private.key_calls: the key's hash and the time), counted through
--      an index. Parallel calls of one address do not wait for each other (they may pass the limit
--      by the few that run at the same moment). Each call deletes its address's rows older than a
--      day and a few of anyone's; a new or deleted address (rotation, account deletion, a closed
--      profile) takes its rows with it.
--    - One call counts once however many keyed functions it runs (a transaction-local marker,
--      'cherishly.key_call'). A refused call is not counted, and neither is a call that fails later:
--      its transaction is undone, its row in the log with it.
--    - A call in a read-only transaction cannot write its row, so an assistant address is refused
--      there ('read_only_call'). PostgREST runs a GET, and a STABLE function, read-only, so the five
--      keyed functions that were STABLE are now VOLATILE (a POST then runs them read-write).
--    - A linked app's key is not counted: the app is our own (the Telegram bot), takes one update
--      at a time, and asks for each person's likes and chats every minute. The person's own calls
--      (a session, no key) are never counted.
--    - assistant_view now checks the key, and its limit, before it writes anything, so a wrong or
--      used-up key no longer runs settle and refresh_examples.
-- 2. A closed profile cannot get a new assistant address: closing deleted its addresses (0079), and a
--    login that signs in again could make a new one. rotate_assistant_key refuses ('profile_closed').
-- 3. Deleting an account (private.remove_person) takes the names out of the activity lines of other
--    profiles that met theirs (a like either way, a chat, a block or a report either way), the way
--    the listings they wrote become "Written by someone who left". Activity lines carry no reference
--    to the other profile, so only the place where a line names another profile is changed: "Anna
--    and Ben liked.", "Carl liked on Anna and Ben's listing.", "Carl said yes (, as friends,) to ...",
--    "Carl said not this time to ...", "Carl blocked ..." and "Carl reported ...". There a name of
--    the list becomes "someone who left" ("Someone who left liked." when the whole list goes).
--    - The names are the person's own (profile and account), and every person's of the profile when
--      no other joined person stays and the whole profile goes.
--    - A name is changed in a profile's lines only when it has two letters or more, is not a word of
--      these lines ("liked", "Your" ...), and is unambiguous there: none of that profile's own people
--      and nobody in another profile it met goes by it.
--    - A line about an unblock has no record left to find the profile by and keeps the name. A name
--      the person had before a rename is not known and stays in the lines written before.
--    - A name with ", " or " and " in it stays: in a line it cannot be told from a list of names.
-- 4. A mail can carry an idempotency key (private.send_email with five arguments): Resend sends a
--    mail with the same key only once in 24 hours, so a mail sent again because its answer was lost
--    cannot arrive twice. The waitlist's mails use it (the closed half); the four-argument form is
--    the same mail without a key.
--
-- Every replaced function is its latest body (named above it) with the lines marked "0083" added
-- or changed, and keeps its signature and its grants (restated below each).

-- ---------------------------------------------------------------------------------------------
-- 1. a limit per key

create table private.key_calls (
  key_hash text not null,
  at timestamptz not null default now()
);
create index key_calls_key_at on private.key_calls (key_hash, at);
create index key_calls_at on private.key_calls (at);
alter table private.key_calls enable row level security;
revoke all on private.key_calls from public, anon, authenticated;

create function private.limit_key_calls(p_key text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  h text := private.key_hash(p_key);
begin
  -- one call counts once, however many keyed functions it runs
  if current_setting('cherishly.key_call', true) is not distinct from h then return; end if;
  -- a read-only call could not write its row, so it would never be counted
  if current_setting('transaction_read_only') = 'on' then
    perform private.fail('read_only_call',
      'Calls with an assistant address are counted, so they must be able to write: send them as POST.');
  end if;
  if (select count(*) from private.key_calls k where k.key_hash = h and k.at > now() - interval '1 minute') >= 60 then
    perform private.fail('too_many_calls',
      'This assistant address has made 60 calls in the last minute, the most one address may make. Wait a minute, then try again.');
  end if;
  if (select count(*) from private.key_calls k where k.key_hash = h and k.at > now() - interval '24 hours') >= 5000 then
    perform private.fail('too_many_calls',
      'This assistant address has made 5,000 calls in the last 24 hours, the most one address may make. Wait a few hours, then try again.');
  end if;
  insert into private.key_calls (key_hash) values (h);
  -- the log keeps one day: this address's older rows, and a few of anyone's (rows another call is
  -- deleting at this moment are skipped, never waited for)
  delete from private.key_calls k where k.ctid = any (array(
    select x.ctid from private.key_calls x
    where x.key_hash = h and x.at <= now() - interval '24 hours' for update skip locked));
  delete from private.key_calls k where k.ctid = any (array(
    select x.ctid from private.key_calls x
    where x.at <= now() - interval '24 hours' limit 50 for update skip locked));
  perform set_config('cherishly.key_call', h, true);
end
$$;
revoke all on function private.limit_key_calls(text) from public, anon, authenticated;

-- An address that is replaced or deleted (a new one, the account deleted, the profile closed) takes
-- its counted calls with it.
create function private.key_calls_forget() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.key_calls k where k.key_hash = old.key_hash;
  return null;
end
$$;
revoke all on function private.key_calls_forget() from public, anon, authenticated;

create trigger assistant_key_replaced_calls after update of key_hash on public.assistant_keys
  for each row when (new.key_hash is distinct from old.key_hash)
  execute function private.key_calls_forget();
create trigger assistant_key_deleted_calls after delete on public.assistant_keys
  for each row execute function private.key_calls_forget();

-- private.actor (0075_linked_app_door.sql): no longer STABLE, because a key's call is counted
create or replace function private.actor(p_key text)
 RETURNS private.actor
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor;
begin
  if p_key is not null and p_key <> '' then
    if char_length(p_key) > 200 then
      perform private.fail('bad_key', 'This assistant address does not work (any more). Make a new one on Your account in the app.');
    end if;
    select ac.person_id, 'assistant', ac.user_id into a
    from public.assistant_keys k join public.accounts ac on ac.user_id = k.user_id
    where k.key_hash = private.key_hash(p_key) and ac.finished_at is not null;
    if a.person_id is null then
      a := private.ext_key_actor(p_key); -- linked app
    else
      perform private.limit_key_calls(p_key); -- 0083: an assistant address, not a linked app
    end if;
    if a.person_id is null then
      perform private.fail('bad_key', 'This assistant address does not work (any more). Make a new one on Your account in the app.');
    end if;
    return a;
  end if;
  select ac.person_id, 'person', ac.user_id into a
  from public.accounts ac where ac.user_id = auth.uid();
  if a.person_id is null then
    perform private.fail('not_signed_in', 'Sign in first. Your session may have ended.');
  end if;
  if not exists (select 1 from public.accounts ac where ac.user_id = a.user_id and ac.finished_at is not null) then
    perform private.fail('unfinished', 'Finish signing up first.');
  end if;
  return a;
end
$function$
;
revoke all on function private.actor(text) from public, anon, authenticated;

-- The keyed functions that were STABLE: PostgREST runs a STABLE function in a read-only
-- transaction, where an assistant address is now refused, so they run read-write like the rest.
alter function public.my_settings(text) volatile;
alter function public.my_blocks(text) volatile;
alter function public.my_intimate_tags(text) volatile;
alter function public.intimate_space_assistant_user(text, boolean) volatile;
alter function public.prepare_assistant_tag_write(text, text, jsonb) volatile;

-- public.assistant_view (0075_linked_app_door.sql)
create or replace function public.assistant_view(p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor;
  permission public.mandates;
  hh text;
  linked boolean;
  v jsonb;
begin
  if p_key is null or p_key = '' then perform private.fail('bad_key', 'No assistant key.'); end if;
  a := private.actor(p_key); -- 0083: the key and its limit before anything is written
  perform private.refresh_examples();
  perform private.settle();
  hh := private.household_of(a.person_id);
  linked := a.door not in ('person', 'assistant'); -- linked app
  select * into permission from public.mandates m where m.person_id = a.person_id;
  v := private.tag_aware_view(a.person_id,
      (linked or coalesce(permission.browse, false)) and not private.is_held(hh),
      linked or coalesce(permission.post_listings, false));
  -- linked app: the person's own rights, so every switch reads as on
  if linked and jsonb_array_length(coalesce(v -> 'mandates', '[]')) > 0 then
    v := jsonb_set(v, '{mandates,0,may}', jsonb_build_object(
      'browse', true, 'post_listings', true, 'send_likes', true,
      'answer_likes', true, 'chat', true, 'say_yes', true));
  end if;
  return jsonb_build_object('person_id', a.person_id, 'state', v);
end
$function$
;
revoke all on function public.assistant_view(text) from public, anon, authenticated;
grant execute on function public.assistant_view(text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. a closed profile gets no new assistant address

-- public.rotate_assistant_key (0003_actions.sql)
create or replace function public.rotate_assistant_key() returns text
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  k text := 'plk_' || replace(translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/', '-_'), '=', '');
begin
  -- 0083: closing deleted the profile's addresses; signing in again does not bring one back
  if private.profile_closed(private.household_of(a.person_id)) then
    perform private.fail('profile_closed', 'Your profile is closed, so it cannot get a new assistant address.');
  end if;
  insert into public.assistant_keys (user_id, key_hash) values (a.user_id, private.key_hash(k))
  on conflict (user_id) do update set key_hash = excluded.key_hash, created_at = now();
  return k;
end
$$;
revoke all on function public.rotate_assistant_key() from public, anon, authenticated;
grant execute on function public.rotate_assistant_key() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. a deleted member's name leaves other profiles' activity lines

-- p_text with every whole-word use of each of p_names (two characters or more) replaced by p_with
-- (a hyphen joins words, so "Anna" is not found in "Anna-Lena"; it is found in "Anna's").
-- A text that starts with p_keep_start (the name of the member who wrote the line) keeps that start.
-- A text that now starts with p_with starts with a capital. For free text, such as the reasons of
-- the automatic check (the closed half); activity lines use private.line_without_names.
create function private.forget_names(p_text text, p_names text[], p_with text, p_keep_start text default null)
returns text
language plpgsql immutable set search_path = '' as $$
declare
  head text := '';
  body text := p_text;
  n text;
begin
  if p_text is null or p_names is null or p_with is null then return p_text; end if;
  if p_keep_start is not null and p_keep_start <> '' and left(p_text, char_length(p_keep_start)) = p_keep_start then
    head := p_keep_start;
    body := substr(p_text, char_length(p_keep_start) + 1);
  end if;
  foreach n in array p_names loop
    if n is not null and char_length(n) >= 2 then
      body := regexp_replace(body,
        '(^|[^[:alnum:]_-])' || regexp_replace(n, '([\\^$.|?*+()\[\]{}])', '\\\1', 'g') || '(?=$|[^[:alnum:]_-])',
        '\1' || replace(p_with, '\', '\\'), 'g');
    end if;
  end loop;
  if head = '' and body is distinct from p_text and left(body, char_length(p_with)) = p_with then
    body := upper(left(body, 1)) || substr(body, 2);
  end if;
  return head || body;
end
$$;
revoke all on function private.forget_names(text, text[], text, text) from public, anon, authenticated;

-- A name that may be taken out of activity lines: two letters or more, none of the words the
-- lines are made of, so a member called "liked" or "Your" cannot rewrite them, and no ", " or
-- " and ", the joins of a profile's list of names, so a member called "Anna and Ben" cannot
-- rewrite the lines about another profile whose people are Anna and Ben.
create function private.forgettable_name(p_name text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(char_length(btrim(p_name)) >= 2, false)
     and lower(btrim(p_name)) <> all (array['liked', 'knocked', 'on', 'listing', 'light', 'said', 'yes',
       'as', 'friends', 'to', 'your', 'chat', 'is', 'open', 'not', 'this', 'time', 'blocked',
       'unblocked', 'reported', 'and', 'someone', 'who', 'left', 's'])
     and strpos(p_name, ', ') = 0 and strpos(p_name, ' and ') = 0
$$;
revoke all on function private.forgettable_name(text) from public, anon, authenticated;

-- An activity line with p_names taken out where the line names another profile, and nowhere else.
-- p_by_member: the line has a writer (a member of the profile whose line it is), and p_writer is
-- that member's name; a line without a writer is "<profile> liked." (or the older "knocked.").
-- The profile's name in a line is the list of its people ("Anna", "Anna and Ben", "Anna, Ben and
-- Cleo"): only whole names of that list are replaced.
create function private.line_without_names(p_text text, p_writer text, p_by_member boolean, p_names text[])
returns text
language plpgsql immutable set search_path = '' as $$
declare
  m text[];
  head text;
  d text;
  tail text;
  nd text;
  n text;
begin
  if p_text is null or coalesce(cardinality(p_names), 0) = 0 then return p_text; end if;
  if not coalesce(p_by_member, false) then
    m := regexp_match(p_text, '^(.+)( (?:liked|knocked)\.)$');
    if m is null then return p_text; end if;
    head := '';
    d := m[1];
    tail := m[2];
  else
    if p_writer is null or p_writer = '' or left(p_text, char_length(p_writer) + 1) <> p_writer || ' ' then
      return p_text;
    end if;
    tail := substr(p_text, char_length(p_writer) + 2);
    m := coalesce(
      regexp_match(tail, '^((?:liked|knocked) on )(.+)(''s (?:listing|light)\.)$'),
      regexp_match(tail, '^(said yes(?:, as friends,)? to )(.+)(\. Your chat is open\.)$'),
      regexp_match(tail, '^(said not this time to |blocked |reported )(.+)(\.)$'));
    if m is null then return p_text; end if;
    head := p_writer || ' ' || m[1];
    d := m[2];
    tail := m[3];
  end if;
  nd := d;
  foreach n in array p_names loop
    if n is not null and n <> '' then
      nd := regexp_replace(nd,
        '(^|, | and )' || regexp_replace(n, '([\\^$.|?*+()\[\]{}])', '\\\1', 'g') || '(?=$|, | and )',
        '\1someone who left', 'g');
    end if;
  end loop;
  if nd = d then return p_text; end if;
  if nd ~ '^someone who left((, | and )someone who left)*$' then nd := 'someone who left'; end if;
  if head = '' then nd := upper(left(nd, 1)) || substr(nd, 2); end if;
  return head || nd || tail;
end
$$;
revoke all on function private.line_without_names(text, text, boolean, text[]) from public, anon, authenticated;

-- The other profiles that met this one: a like either way, a chat, a block or a report either way.
create function private.households_met(hh text) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct x), '{}') from (
    select l.from_household_id as x from public.likes l where l.to_household_id = hh
    union all select l.to_household_id from public.likes l where l.from_household_id = hh
    union all select case when c.household_a = hh then c.household_b else c.household_a end
      from public.conversations c where c.household_a = hh or c.household_b = hh
    union all select b.household_id from public.blocks b where b.blocked_household_id = hh
    union all select b.blocked_household_id from public.blocks b where b.household_id = hh
    union all select r.household_id from public.reports r where r.reported_household_id = hh
    union all select r.reported_household_id from public.reports r where r.household_id = hh
  ) s where x is not null and x <> hh
$$;
revoke all on function private.households_met(text) from public, anon, authenticated;

-- Takes p_names (of the profile p_gone, which is leaving or losing a person) out of the activity
-- lines of the profiles in p_met. Only lines that contain one of the names are read, and in each
-- profile only the names nobody else it knows goes by.
create function private.forget_in_activity(p_gone text, p_met text[], p_names text[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(cardinality(p_names), 0) = 0 or coalesce(cardinality(p_met), 0) = 0 then return; end if;
  with candidates as (
    -- the profiles with a line that contains one of the names, and the profiles each of them met
    select h as hid, private.households_met(h) as met
    from unnest(p_met) h
    where exists (select 1 from public.activity l
                  where l.household_id = h and exists (select 1 from unnest(p_names) n where strpos(l.text, n) > 0))
  ), m as (
    select c.hid,
           array(select n from unnest(p_names) n
                 where not exists (select 1 from public.people p where p.household_id = c.hid and p.name = n)
                   and not exists (select 1 from public.people p
                                   where p.household_id = any (c.met) and p.household_id <> p_gone
                                     and p.name = n)) as names
    from candidates c
  )
  update public.activity a set text = x.text
  from (
    select l.id, private.line_without_names(l.text, (select p.name from public.people p where p.id = l.person_id),
                                            l.person_id is not null, m.names) as text
    from m join public.activity l on l.household_id = m.hid
    where cardinality(m.names) > 0
      and exists (select 1 from unnest(m.names) n where strpos(l.text, n) > 0)
  ) x
  where a.id = x.id and a.text is distinct from x.text;
end
$$;
revoke all on function private.forget_in_activity(text, text[], text[]) from public, anon, authenticated;

-- private.remove_person (0056_one_vocabulary.sql)
create or replace function private.remove_person(person text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  hh text := private.household_of(person);
  left_people integer;
  v_names text[]; -- 0083
  v_met text[]; -- 0083
  v_whole boolean; -- 0083
begin
  if hh is null then return; end if;
  -- 0083: before anything goes, the names to take out of other profiles' lines and the profiles
  -- that met this one. The person's own names, unless someone who stays goes by one of them; when
  -- no other joined person stays, the whole profile goes, and every person's name with it.
  v_whole := not exists (select 1 from public.people o where o.household_id = hh and o.joined and o.id <> person);
  v_names := array(select distinct n from (
      select p.name as n from public.people p
      where p.id = person or (v_whole and p.household_id = hh)
      union all select ac.name from public.accounts ac where ac.person_id = person) s
    where private.forgettable_name(n)
      and (v_whole or not exists (select 1 from public.people o
                                  where o.household_id = hh and o.id <> person and o.name = s.n)));
  v_met := private.households_met(hh);
  delete from public.people where id = person;
  update public.listings l set
    headline = 'Written by someone who left', note = '', boundaries = '{}', written_by = null
  where l.household_id = hh and l.written_by = person;
  update public.likes k set reason = 'Written by someone who has left Cherishly.'
  where k.sent_by = person;
  delete from public.messages where person_id = person;
  delete from public.activity where person_id = person;
  perform private.forget_in_activity(hh, v_met, v_names); -- 0083
  select count(*) into left_people from public.people p where p.household_id = hh and p.joined;
  if left_people = 0 then
    delete from public.households where id = hh;
    return;
  end if;
  update public.listings set status = 'off' where household_id = hh;
  update public.households h set
    kind = case (select count(*) from public.people p where p.household_id = hh)
             when 1 then 'single' when 2 then 'couple' else 'group' end
  where h.id = hh;
  perform private.refresh_household(hh);
  perform private.log(hh, null, 'person', 'Someone left the account. Your listings are off.');
end
$function$
;
revoke all on function private.remove_person(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. an idempotency key for a mail

-- private.send_email (0075_linked_app_door.sql), with a fifth argument: the Idempotency-Key Resend
-- keeps for 24 hours (at most 256 characters). No key, or an empty one, sends as before.
create function private.send_email(p_to text, p_subject text, p_html text, p_text text, p_idempotency_key text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  k text;
begin
  if private.ext_no_mail(p_to) then return null; end if; -- linked app
  select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'resend_send_key';
  if k is null or p_to is null or p_to = '' then return null; end if;
  return net.http_post(
    url := 'https://api.resend.com/emails',
    body := jsonb_build_object(
      'from', coalesce(private.app_setting_text('email_from'), 'Cherishly <no-reply@cherishly.love>'),
      'to', jsonb_build_array(private.brand(p_to)),
      'subject', private.brand(p_subject),
      'html', private.brand(p_html, true), 'text', private.brand(p_text)),
    headers := jsonb_build_object('Authorization', 'Bearer ' || k,
                                  'Content-Type', 'application/json')
               || case when coalesce(p_idempotency_key, '') = '' then '{}'::jsonb -- 0083
                       else jsonb_build_object('Idempotency-Key', left(p_idempotency_key, 256)) end,
    timeout_milliseconds := 10000);
end
$function$
;
revoke all on function private.send_email(text, text, text, text, text) from public, anon, authenticated;

-- private.send_email (0075_linked_app_door.sql): the same mail without a key, so the mail is built
-- in one place
create or replace function private.send_email(p_to text, p_subject text, p_html text, p_text text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  return private.send_email(p_to, p_subject, p_html, p_text, null::text); -- 0083
end
$function$
;

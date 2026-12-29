-- Release 0.15.2, the open half (review of 2026-12-28). The closed half is 0116_closed_review_fixes.sql.
--
--   1. An assistant never sends its household's own partner invite to somebody else. Another member's
--      message can ask an assistant for it, and whoever opens that link joins the profile and reads its
--      chats. The assistant's instructions say so too, but only the database can promise it.
--   2. Row level security on the five private tables that did not have it.
--   3. The browser's roles read named columns, not whole tables, where other members' rows are in them.
--   4. No browser role may call a function in schema private, except those the row policies need.
--   5. A partner who accepts the invite at the very moment somebody takes them out of the profile stays.
--   6. A password from a sign-up nobody confirmed does not survive a code the owner of the address asks for.

-- ---------------------------------------------------------------------------------------------
-- 1. the household's own invite link stays with the household

-- Is one of this household's open invites in the text? The token is compared, not the link, by its
-- letters and digits alone, so spaces, line breaks or capitals between them do not hide it. (An invite's
-- row is deleted when it is used, so every row is an open one.)
create function private.has_own_invite(hh text, body text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.invites i
    where i.household_id = hh
      and position(nullif(lower(regexp_replace(i.token, '[^A-Za-z0-9]', '', 'g')), '')
                   in lower(regexp_replace(coalesce(body, ''), '[^A-Za-z0-9]', '', 'g'))) > 0)
$$;
revoke all on function private.has_own_invite(text, text) from public, anon, authenticated;

-- A trigger, so it holds for whatever writes a like or a message, now and later.
create function private.keep_invite_home() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  found_one boolean;
begin
  if tg_table_name = 'likes' then found_one := private.has_own_invite(new.from_household_id, new.reason);
  else found_one := private.has_own_invite(new.household_id, new.body);
  end if;
  if found_one then
    perform private.fail('own_invite', 'This text has the invite link for your person''s partner in it. Whoever opens that link joins the profile and can read its chats, so an assistant cannot send it. Give the link to your person instead: they decide who gets it.');
  end if;
  return new;
end
$$;
revoke all on function private.keep_invite_home() from public, anon, authenticated;

-- Only what an assistant writes. A person may send their own link. The message that a match opens with is
-- the like's own text (like_id), which was looked at when the like was sent.
create trigger likes_keep_invite_home before insert on public.likes
  for each row when (new.sent_via = 'assistant') execute function private.keep_invite_home();
create trigger messages_keep_invite_home before insert on public.messages
  for each row when (new.via = 'assistant' and new.like_id is null) execute function private.keep_invite_home();

-- ---------------------------------------------------------------------------------------------
-- 2. row level security on every table

-- Nobody but the owner was ever granted these, so nothing was open; but the rule of this database is that
-- a grant made by mistake later still shows nothing. The functions that use them run as the owner, whom
-- the rows are never closed to.
alter table private.odp_departed_members enable row level security;
alter table private.odp_sync_state enable row level security;
alter table private.odp_home_sync enable row level security;
alter table private.odp_home_profiles enable row level security;
alter table private.assistant_home_audit enable row level security;

-- ---------------------------------------------------------------------------------------------
-- 3. named columns instead of whole tables

-- The whole table was granted (0001, 0009), so every column a later migration added was open with it:
-- whoever may see a profile could also read that it had been held back and released again (hold_released_at),
-- and the profile's own people which rule had held it. The columns below are the ones the app's own answers
-- show (household_json, listing_json, like_json, conversation_json, message_json, person_json, and what joins
-- them). Closed with this: households.example_reply, created_at, closed_at, held_* and hold_released_at;
-- likes.script (how a made-up profile will answer); listings.retired_at and conversations.closed_at (the
-- answers say that, never since when). The app itself reads through functions, and so does an assistant.
revoke select on public.households, public.people, public.listings, public.likes,
  public.conversations, public.messages from anon, authenticated;
grant select (id, kind, display_name, home_base, about, picture, picture_kind, verified, last_active, example)
  on public.households to anon, authenticated;
grant select (id, household_id, position, name, age, pronouns, orientation, boundaries, interests, joined,
  verified, genders, tags) on public.people to anon, authenticated;
grant select (id, household_id, meet, couple_mix, open_to, places, city, radius_km, other_vr, game, headline,
  note, boundaries, timing, status, written_by, posted_via, created_at, last_confirmed_at)
  on public.listings to anon, authenticated;
grant select (id, listing_id, from_household_id, to_household_id, reason, sent_via, sent_by, created_at,
  status, answered_by, answered_via, answered_at, kind, answered_as) on public.likes to anon, authenticated;
grant select (id, household_a, household_b, like_id, created_at, kind) on public.conversations to authenticated;
grant select (id, seq, conversation_id, household_id, person_id, via, body, created_at, like_id)
  on public.messages to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. private functions are private

-- PostgreSQL lets everybody call a new function until somebody revokes it, and 22 functions in schema
-- private were left like that. Three of them write to any profile they are told to, with their owner's
-- rights and without asking who is calling: set_household_words, update_household (0026) and
-- setup_household_assistant (0075). The API does not offer schema private, so nobody could reach them from
-- outside; that must not be the only thing in the way. This closes every one but those a row policy needs,
-- which runs with the reader's own rights (and household_of, which only answers). What the server's role could call it still can: its writes run
-- triggers and checks that use some of them. db/tests/74_access_rules.sql holds the list for later ones.
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as signature, has_function_privilege('service_role', p.oid, 'execute') as server
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private'
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))
      and p.proname not in ('my_person', 'my_household', 'sees_household', 'sees_listing', 'blocked_between',
                            'household_of')
  loop
    if f.server then execute format('grant execute on routine %s to service_role', f.signature); end if;
    execute format('revoke all on routine %s from public, anon, authenticated', f.signature);
  end loop;
end
$$;
-- a visitor's policies use none of these
revoke all on function private.my_household(), private.blocked_between(text, text), private.household_of(text)
  from anon;

-- ---------------------------------------------------------------------------------------------
-- 5. a partner who has just joined is not deleted

-- update_household read who had joined without holding the rows. A partner who accepted the invite between
-- that and the delete was deleted with their profile place, and their login pointed at nobody. The function
-- is the one of 0026, with the two lines that hold the rows. Afterwards the change is refused (has_login) when
-- the partner was first, and the invite is a used one when the change was. "create or replace" keeps the
-- rights as part 4 left them.
create or replace function private.update_household(a private.actor, input jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.people;
  hh text;
  v_kind text := input ->> 'kind';
  partners jsonb := coalesce(input -> 'partners', '[]');
  n integer;
  pr jsonb;
  pid text;
  p public.people;
  keep text[] := '{}';
  pos integer;
  pname text;
begin
  perform private.require_person(a, 'change who is in a profile');
  me := private.mine(a.person_id);
  hh := me.household_id;
  perform pg_advisory_xact_lock(hashtext('cherishly:profile:' || hh));
  -- 0116: accept_invite waits for these rows, and this waits for an invite being accepted: what is read below
  -- is then what holds until the end. The invites first and the people after them, as accept_invite does.
  perform 1 from public.invites i where i.household_id = hh order by i.person_id for update;
  perform 1 from public.people x where x.household_id = hh order by x.id for update;
  if v_kind is null or not (v_kind = any (array['single', 'couple', 'group'])) then
    perform private.fail('bad_input', 'Choose who is coming.');
  end if;
  if jsonb_typeof(partners) <> 'array' then perform private.fail('bad_input', 'Choose who is coming.'); end if;
  n := jsonb_array_length(partners);
  if v_kind = 'single' and n <> 0 then perform private.fail('bad_input', 'Just you: no partners.'); end if;
  if v_kind = 'couple' and n <> 1 then perform private.fail('bad_input', 'A couple is you and one partner.'); end if;
  if v_kind = 'group' and (n < 2 or n > 5) then
    perform private.fail('bad_input', 'A group is you and two to five more people.');
  end if;
  if input ? 'me' then
    update public.people set genders = private.genders_from(input -> 'me') where id = me.id;
  end if;
  select coalesce(max(x.position), 0) + 1 into pos from public.people x where x.household_id = hh;
  for pr in select e from jsonb_array_elements(partners) e loop
    if jsonb_typeof(pr) <> 'object' then perform private.fail('bad_input', 'Choose who is coming.'); end if;
    pid := nullif(pr ->> 'id', '');
    if pid is not null then
      select * into p from public.people x where x.id = pid and x.household_id = hh;
      if not found or p.id = me.id or pid = any (keep) then
        perform private.fail('not_found', 'There is no such person in your profile.');
      end if;
      keep := keep || pid;
      continue when p.joined;
      pname := left(private.trim(pr ->> 'name'), 40);
      if pname = '' then perform private.fail('bad_input', 'Every partner needs a name.'); end if;
      update public.people set name = pname, genders = private.genders_from(pr),
        age = private.partner_age(pr -> 'age')
      where id = p.id;
    else
      pname := left(private.trim(pr ->> 'name'), 40);
      if pname = '' then perform private.fail('bad_input', 'Every partner needs a name.'); end if;
      pid := private.uid('p');
      insert into public.people (id, household_id, position, name, age, genders, joined)
      values (pid, hh, pos, pname, private.partner_age(pr -> 'age'), private.genders_from(pr), false);
      keep := keep || pid;
      pos := pos + 1;
    end if;
  end loop;
  for p in select * from public.people x
           where x.household_id = hh and x.id <> me.id and not (x.id = any (keep)) loop
    if p.joined then
      perform private.fail('has_login', p.name || ' has a login of their own, so only they can leave the profile, by deleting their account.');
    end if;
    -- their invite link goes with them
    delete from public.people where id = p.id;
  end loop;
  update public.households set kind = v_kind where id = hh;
  perform private.set_household_words(hh, input);
  perform private.refresh_household(hh);
  perform private.log(hh, me.id, a.door, me.name || ' changed who is in the profile.');
end
$$;

-- ---------------------------------------------------------------------------------------------
-- a password nobody proved

-- Anyone can sign up with somebody else's address and a password of their own; the account waits,
-- unconfirmed. When the owner of the address later asks for a sign-in code, the sign-in server (tried
-- with GoTrue 2.189.0) uses that same account, confirms it and keeps the password, so the stranger could
-- sign in from then on. So: when an address is confirmed by a mail that was asked for AFTER the sign-up,
-- nobody knows that the two are the same person, and the password becomes one nobody has. The owner
-- signs in with a code, or makes a password with "Forgot it?". Somebody who confirms with the mail of
-- their own sign-up keeps their password. The sign-in server sends a second mail 60 seconds after the
-- first at the earliest, so 30 seconds tell them apart, also when a mail server is slow.
create function private.drop_unproven_password() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.email_confirmed_at is null and new.email_confirmed_at is not null
     and coalesce(old.encrypted_password, '') <> ''
     and new.encrypted_password is not distinct from old.encrypted_password
     and old.confirmation_sent_at > old.created_at + interval '30 seconds' then
    new.encrypted_password :=
      extensions.crypt(encode(extensions.gen_random_bytes(32), 'hex'), extensions.gen_salt('bf', 10));
  end if;
  return new;
end
$$;
revoke all on function private.drop_unproven_password() from public, anon, authenticated;

create trigger on_auth_user_unproven_password before update of email_confirmed_at on auth.users
  for each row execute function private.drop_unproven_password();

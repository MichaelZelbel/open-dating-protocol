-- Leave Cherishly, or delete everything (release 0.14.0, issue #333).
--
-- Two ways to end a login. "Leave": the login and everything kept here go, the profile and the chats
-- stay in the member's own account at its home. "Delete everything": what is in that account goes too.
-- The work at the home is done by odp-managed and the member's browser; this file is the part here.
--
-- 1. private.remove_person is 0083's body with what is marked 0108. Before a profile goes, its chats
--    become the other side's chats to read (private.leave_chats_behind, 0107): the text without a name.
--    When others stay in the profile, its chats stay whole: what the one who leaves wrote stays there,
--    and says no longer who wrote it, here and in the account's own copy.
--    A trigger leaves the chats behind for a profile that is deleted in any other way.
-- 2. The account of a profile whose others stay. One that Cherishly keeps goes on with the first of them
--    who has none (private.account_heir), so its chats are still written and nobody who left can open it
--    (odp-managed gives it the heir's email address first). An account that is the leaver's own leaves
--    with them: the profile here has none then, and gets a new one with the next change. All its chats
--    are put on the waiting list again, for that new account.
-- 3. public.leaving_of_member says what stands in the way of leaving; public.leave_cherishly is the last step of
--    it and checks that again with the chats locked, so no message that is not in the account yet is lost.
-- 4. public.hold_chat_copies keeps the writers of copies away for ten minutes while everything is
--    deleted, so that none of them makes the chat Space again behind it.

-- ---------------------------------------------------------------------------------------------
-- 1. whose line it was, when somebody has left

-- Profiles that somebody left whose others stayed. A line of theirs without a person is not taken for
-- the words of the one person who is left.
create table private.departures (
  household_id text primary key references public.households (id) on delete cascade,
  left_at timestamptz not null default now()
);
alter table private.departures enable row level security;
revoke all on private.departures from public, anon, authenticated, service_role;

-- 0107's body with one condition added (marked 0108).
create or replace function private.line_person(hh text, p_person_id text, p_person_key text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select p.id from public.people p where p.id = p_person_id and p.household_id = hh),
    (select l.person_id from public.odp_member_links l join public.people p on p.id = l.person_id and p.household_id = hh
     where l.household_id = hh and l.member_key = p_person_key),
    (select min(p.id) from public.people p where p.household_id = hh
       and not exists (select 1 from private.departures d where d.household_id = hh) -- 0108
     having count(*) = 1))
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. the account when others stay

-- Who goes on with the account Cherishly keeps for this profile when `person` leaves: the first of the
-- others who has a login with an address anyone reads, and no dating account of their own yet.
create function private.account_heir(hh text, person text) returns uuid
language sql stable security definer set search_path = '' as $$
  select a.user_id from public.people p join public.accounts a on a.person_id = p.id
  where p.household_id = hh and p.joined and p.id <> person and public.backup_email(a.user_id) is not null
    and not exists (select 1 from public.odp_managed_accounts m where m.user_id = a.user_id)
    and not exists (select 1 from public.odp_connected_accounts c where c.user_id = a.user_id)
  order by p.position, p.id limit 1
$$;
revoke all on function private.account_heir(text, text) from public, anon, authenticated;

-- For odp-managed, before the login of p_user is deleted: the account Cherishly keeps that a profile
-- with others in it is linked to, and the address of the one who goes on with it (null: nobody can, and
-- then the account is emptied). Null for everybody else.
create function public.shared_account(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('did', l.did, 'email', public.backup_email(private.account_heir(l.household_id, a.person_id)))
  from public.accounts a
  join public.odp_profile_links l on l.household_id = private.household_of(a.person_id) and l.author_user_id = a.user_id
  join public.odp_managed_accounts m on m.user_id = a.user_id and m.did = l.did and m.own_password_at is null
  where a.user_id = p_user and exists (select 1 from public.people o
    where o.household_id = l.household_id and o.joined and o.id <> a.person_id)
$$;
revoke all on function public.shared_account(uuid) from public, anon, authenticated;
grant execute on function public.shared_account(uuid) to service_role;

-- Every chat of this profile with every line goes on its waiting list again, for a new account.
create function private.copy_all_again(hh text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  k text;
begin
  for k in select h.chat_key from private.chat_halves h where h.household_id = hh order by h.chat_key for update loop
    perform private.queue_chat(hh, k);
  end loop;
  insert into private.chat_copies (household_id, chat_key, message_key, mine, person_id, speaker, via, body, written_at)
  select hh, u.* from (
    select h.chat_key, k.key, m.household_id = hh, case when m.household_id = hh then m.person_id end,
      case when m.household_id <> hh then k.speaker end, m.via, m.body, m.created_at
    from private.chat_halves h
    join public.messages m on m.conversation_id = h.conversation_id
    join private.message_keys k on k.message_id = m.id
    where h.household_id = hh and h.is_current
    union all
    select k.chat_key, k.key, k.mine, case when k.mine then private.line_person(hh, k.person_id, k.person_key) end,
      k.speaker, k.via, k.body, k.written_at
    from private.kept_messages k where k.household_id = hh) u (chat_key, key, mine, person_id, speaker, via, body, at)
  order by u.at
  on conflict (household_id, message_key) do nothing;
  update private.chat_copy_accounts set space = null, server_from = null, attempts = 0, next_try_at = now()
  where household_id = hh;
end
$$;
revoke all on function private.copy_all_again(text) from public, anon, authenticated;

-- One of several people leaves a profile. Its chats stay; what this person wrote stays in them without
-- saying who it was. Called before the person is deleted.
create function private.leave_shared_profile(hh text, person text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := (select a.user_id from public.accounts a where a.person_id = person);
  member text := (select k.member_key from public.odp_member_links k where k.person_id = person and k.household_id = hh);
  heir uuid;
  l public.odp_profile_links;
begin
  perform 1 from public.conversations c where hh in (c.household_a, c.household_b) order by c.id for update;
  insert into private.departures (household_id) values (hh) on conflict do nothing;
  -- a number stays a number: only the name behind it goes
  update private.chat_halves h set speakers = array_replace(array_replace(h.speakers, person, ''), member, '')
  where h.speakers && array[person, coalesce(member, person)];

  select * into l from public.odp_profile_links x where x.household_id = hh for update;
  with written as (
    update public.messages m set person_id = null where m.person_id = person returning m.*
  ), brought as (
    update private.kept_messages k set person_id = null, person_key = null
    where k.household_id = hh and k.mine and (k.person_id = person or k.person_key = member) returning k.*
  )
  -- the copy in the account says it no longer either
  insert into private.chat_copies as e (household_id, chat_key, message_key, mine, via, body, written_at)
  select distinct on (u.key) hh, u.* from (
    select h.chat_key, k.key, true, m.via, m.body, m.created_at
    from written m join private.message_keys k on k.message_id = m.id
    join private.chat_halves h on h.household_id = hh and h.conversation_id = m.conversation_id and h.is_current
    where m.household_id = hh
    union all
    select b.chat_key, b.key, true, b.via, b.body, b.written_at from brought b) u (chat_key, key, mine, via, body, at)
  order by u.key
  on conflict (household_id, message_key) do update
    set person_id = null, rev = e.rev + 1, attempts = 0, next_try_at = now();
  insert into private.chat_copy_accounts (household_id)
  select hh where exists (select 1 from private.chat_copies e where e.household_id = hh)
  on conflict (household_id) do nothing;

  if l.household_id is null or l.author_user_id is distinct from owner_id then return; end if;
  if exists (select 1 from public.odp_managed_accounts m where m.user_id = owner_id and m.did = l.did and m.own_password_at is null) then
    heir := private.account_heir(hh, person);
  end if;
  if heir is not null then
    update public.odp_managed_accounts set user_id = heir where user_id = owner_id;
    update public.odp_profile_links set author_user_id = heir where household_id = hh;
  elsif exists (select 1 from public.odp_managed_accounts m where m.user_id = owner_id and m.did = l.did)
     or exists (select 1 from public.odp_connected_accounts c where c.user_id = owner_id and c.did = l.did) then
    delete from public.odp_profile_links where household_id = hh;
    perform private.copy_all_again(hh);
  end if;
  -- an older link that nobody ever connected as their own stays, for the one who is first now (0082)
end
$$;
revoke all on function private.leave_shared_profile(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. private.remove_person (0083_review_fixes.sql), and whatever else deletes a profile

-- The whole profile goes: its chats become the other side's to read, and nothing of the people in it
-- stays in those. Before anything of it is deleted; twice changes nothing.
create function private.leave_all_chats(hh text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- who was Person 1 is told again by the account itself, if it ever comes back
  update private.chat_halves h set speakers = '{}'
  where h.household_id <> hh and (h.speakers && array(select p.id from public.people p where p.household_id = hh)
    or h.conversation_id in (select c.id from public.conversations c where hh in (c.household_a, c.household_b)));
  perform private.leave_chats_behind(hh);
end
$$;
revoke all on function private.leave_all_chats(text) from public, anon, authenticated;

-- remove_person has done it already; this is for a profile that is deleted in any other way.
create function private.on_household_gone() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.leave_all_chats(old.id);
  return old;
end
$$;
revoke all on function private.on_household_gone() from public, anon, authenticated;
create trigger household_gone before delete on public.households
  for each row execute function private.on_household_gone();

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
  perform 1 from public.households h where h.id = hh for update; -- 0108: no new chat from here on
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
  -- 0108: the chats, before anything of them is deleted
  if v_whole then
    perform private.leave_all_chats(hh);
  else
    perform private.leave_shared_profile(hh, person);
  end if;
  delete from public.people where id = person;
  update public.listings l set
    headline = 'Written by someone who left', note = '', boundaries = '{}', written_by = null
  where l.household_id = hh and l.written_by = person;
  update public.likes k set reason = 'Written by someone who has left Cherishly.'
  where k.sent_by = person;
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
-- 4. leaving

-- {"alone": nobody else with a login is in the profile; "account": whose the account of the profile is,
-- 'managed', 'own' or 'own_password' as in my_odp_account, 'someone_else' (made by somebody who left),
-- or null (there is none); "waiting": how many copies of chats are not in it yet}.
create function private.leaving_of(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'alone', not exists (select 1 from public.people o where o.household_id = p.household_id and o.joined and o.id <> p.id),
    'account', case
      when l.household_id is null then null
      when l.author_user_id is distinct from p_user then 'someone_else'
      when m.user_id is null or exists (select 1 from public.odp_connected_accounts c where c.user_id = p_user) then 'own'
      when m.own_password_at is null then 'managed'
      else 'own_password' end,
    'waiting', (select count(*) from private.chat_copies e where e.household_id = p.household_id))
  from public.accounts a
  left join public.people p on p.id = a.person_id
  left join public.odp_profile_links l on l.household_id = p.household_id
  left join public.odp_managed_accounts m on m.user_id = p_user and m.did = l.did
  where a.user_id = p_user
$$;
revoke all on function private.leaving_of(uuid) from public, anon, authenticated;

-- For odp-managed, which has checked who asks and knows what the home says.
create function public.leaving_of_member(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$ select private.leaving_of(p_user) $$;
revoke all on function public.leaving_of_member(uuid) from public, anon, authenticated;
grant execute on function public.leaving_of_member(uuid) to service_role;

-- For odp-managed, before the last step of leaving: nobody sees the profile here any more. Nothing of it is
-- emptied (inactivate_odp_profile does that), because a member whom the last step refuses may stay, and
-- saves their profile from what is here.
create function public.hide_odp_profile(p_household_id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.odp_profile_links set active = false, last_seen_at = now() where household_id = p_household_id;
  update public.listings set status = 'off' where household_id = p_household_id;
end
$$;
revoke all on function public.hide_odp_profile(text) from public, anon, authenticated;
grant execute on function public.hide_odp_profile(text) to service_role;

-- The last step of leaving: the login and everything kept here go. Refused while a copy waits that only
-- this app can write, or before the profile was taken off this app (hide_odp_profile).
create function public.leave_cherishly() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  hh text := private.household_of(a.person_id);
  s jsonb;
begin
  -- nobody writes in these chats from here on
  perform 1 from public.conversations c where hh in (c.household_a, c.household_b) order by c.id for update;
  s := private.leaving_of(a.user_id);
  if s -> 'alone' <> 'true' or coalesce(s ->> 'account', 'someone_else') = 'someone_else' then
    perform private.fail('no_own_account', 'There is no account of your own that keeps your profile and chats.');
  end if;
  if (s ->> 'waiting')::integer > 0 then
    perform private.fail('copies_waiting', 'Some of your messages are not in your own account yet.');
  end if;
  if exists (select 1 from public.odp_profile_links l where l.household_id = hh and l.active) then
    perform private.fail('still_shown', 'Your profile is still shown here.');
  end if;
  return public.delete_my_account();
end
$$;
revoke all on function public.leave_cherishly() from public, anon;
grant execute on function public.leave_cherishly() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. nobody writes copies while everything is deleted

-- False while a writer is at work: again in a moment. Asking again keeps the hold. It ends by itself.
create function private.hold_copies(hh text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if hh is null then return true; end if;
  insert into private.chat_copy_accounts (household_id) values (hh) on conflict (household_id) do nothing;
  -- a lease without an id is a hold: no writer can take it or end it
  update private.chat_copy_accounts x set lease_id = null, lease_until = now() + interval '10 minutes'
  where x.household_id = hh and (x.lease_until is null or x.lease_until < now() or x.lease_id is null);
  return found;
end
$$;
revoke all on function private.hold_copies(text) from public, anon, authenticated;

create function public.hold_chat_copies(p_user uuid) returns boolean
language sql security definer set search_path = '' as $$
  select private.hold_copies((select l.household_id from public.accounts a
    join public.odp_profile_links l on l.household_id = private.household_of(a.person_id) and l.author_user_id = a.user_id
    where a.user_id = p_user))
$$;
revoke all on function public.hold_chat_copies(uuid) from public, anon, authenticated;
grant execute on function public.hold_chat_copies(uuid) to service_role;

create function public.hold_my_chat_copies() returns boolean
language sql security definer set search_path = '' as $$ select public.hold_chat_copies(auth.uid()) $$;
revoke all on function public.hold_my_chat_copies() from public, anon;
grant execute on function public.hold_my_chat_copies() to authenticated;

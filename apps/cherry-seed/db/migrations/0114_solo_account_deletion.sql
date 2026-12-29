-- A confirmed solo deletion crosses several services. Keep the profile closed to new members
-- until it is removed, including between attempts when part of an external cleanup may have run.
create table private.solo_account_deletions (
  household_id text primary key references public.households (id) on delete cascade,
  user_id uuid not null,
  person_id text not null,
  started_at timestamptz not null default now()
);
alter table private.solo_account_deletions enable row level security;
revoke all on private.solo_account_deletions from public, anon, authenticated;

create function private.reserve_solo_account_deletion(p_household_id text, p_hold_copies boolean)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
  hh text := private.household_of(a.person_id);
  started private.solo_account_deletions;
  changed constant text := 'Your profile changed. Open your account and try again.';
begin
  if hh is null or hh is distinct from p_household_id then
    perform private.fail('profile_changed', changed);
  end if;

  -- The member-entry trigger takes this same lock. Read the people in a separate statement so
  -- the result includes anything a join committed while this request was waiting for the lock.
  perform 1 from public.households h where h.id = hh for update;
  if not found or not exists (
    select 1 from public.accounts ac join public.people p on p.id = ac.person_id
    where ac.user_id = a.user_id and p.id = a.person_id and p.household_id = hh and p.joined
  ) or exists (
    select 1 from public.people p where p.household_id = hh and p.joined and p.id <> a.person_id
  ) then
    perform private.fail('profile_changed', changed);
  end if;

  select * into started from private.solo_account_deletions d where d.household_id = hh;
  if found and (started.user_id, started.person_id) is distinct from (a.user_id, a.person_id) then
    perform private.fail('profile_changed', changed);
  end if;
  if p_hold_copies and not public.hold_chat_copies(a.user_id) then
    return false;
  end if;
  insert into private.solo_account_deletions (household_id, user_id, person_id)
    values (hh, a.user_id, a.person_id) on conflict (household_id) do nothing;
  return true;
end
$$;
revoke all on function private.reserve_solo_account_deletion(text, boolean) from public, anon, authenticated;

-- The retirement endpoint calls this as the verified member, before changing anything in a home.
create function public.begin_solo_account_deletion(p_household_id text) returns boolean
language sql security definer set search_path = '' as $$
  select private.reserve_solo_account_deletion(p_household_id, false)
$$;
revoke all on function public.begin_solo_account_deletion(text) from public, anon, authenticated;
grant execute on function public.begin_solo_account_deletion(text) to authenticated;

-- The browser deleting a member-owned home holds chat-copy writers before its first remote write.
-- Reserve membership here too, including for a tab that still has the previous app loaded.
create or replace function public.hold_my_chat_copies() returns boolean
language sql security definer set search_path = '' as $$
  select private.reserve_solo_account_deletion((
    select private.household_of(a.person_id) from public.accounts a where a.user_id = auth.uid()
  ), true)
$$;

create function public.hold_my_chat_copies(p_household_id text) returns boolean
language sql security definer set search_path = '' as $$
  select private.reserve_solo_account_deletion(p_household_id, true)
$$;
revoke all on function public.hold_my_chat_copies(text) from public, anon, authenticated;
grant execute on function public.hold_my_chat_copies(text) to authenticated;

-- The invite function already locks the invitation and person before it updates membership.
-- Taking the household lock here keeps that order and covers every way a joined member enters.
create function private.before_household_member_enters() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.joined and (tg_op = 'INSERT' or not old.joined or old.household_id is distinct from new.household_id) then
    -- If deletion is already reserved, avoid waiting on a final delete that can be cascading to
    -- the invite or person this transaction has locked. Check again after taking the shared lock.
    if exists (select 1 from private.solo_account_deletions d where d.household_id = new.household_id) then
      perform private.dead_invite();
    end if;
    perform 1 from public.households h where h.id = new.household_id for update;
    if not found or exists (
      select 1 from private.solo_account_deletions d where d.household_id = new.household_id
    ) then
      perform private.dead_invite();
    end if;
  end if;
  return new;
end
$$;
revoke all on function private.before_household_member_enters() from public, anon, authenticated;
create trigger before_household_member_enters
  before insert or update of joined, household_id on public.people
  for each row execute function private.before_household_member_enters();

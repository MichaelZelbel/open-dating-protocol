-- Invite-only (release 0.3.0, ticket 01): a member's first profile goes through one question,
-- private.ext_may_list(user, household). It is neutral here (always yes), so an open build stays
-- open, and a _closed_ migration (0060) fills it. The question is asked where a member's listing is
-- inserted, private.create_listing_for, which both doors reach: create_listing, finish_wizard and
-- the assistant's first profile. Listings written by the service role (the fictional examples, the
-- protocol's samples, profiles read from another Open Dating home) never come through it.
--
-- private.create_listing_for is exactly as in 0056_one_vocabulary.sql apart from the check.

create function private.ext_may_list(p_user uuid, p_household text) returns boolean
language sql stable security definer set search_path = '' as $$
  select true
$$;
revoke all on function private.ext_may_list(uuid, text) from public;

create or replace function private.create_listing_for(a private.actor, p_listing jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me public.people;
  hh public.households;
  l public.listings;
begin
  me := private.mine(a.person_id);
  select * into hh from public.households where id = me.household_id;
  -- two calls at once from one account wait for each other, so the check below sees the first
  perform pg_advisory_xact_lock(hashtext('cherishly:profile:' || hh.id));
  if exists (select 1 from public.listings x where x.household_id = hh.id and x.retired_at is null) then
    perform private.fail('has_profile', 'Your account already has a profile, and an account has one. Change that one instead of creating another.');
  end if;
  if not private.ext_may_list(a.user_id, hh.id) then
    perform private.fail('invite_only', 'Cherishly is invite-only for now. Join the waitlist and we''ll email you an invite.');
  end if;
  l := private.validate_listing(p_listing, hh);
  l.id := private.uid('li');
  l.household_id := hh.id;
  l.status := 'on';
  l.written_by := me.id;
  l.posted_via := a.door;
  l.created_at := now();
  l.last_confirmed_at := now();
  insert into public.listings values (l.*);
  perform private.log(hh.id, me.id, a.door, 'Turned on a listing: ' || l.headline || '.');
  return private.listing_json(l);
end
$function$
;
revoke all on function private.create_listing_for(a private.actor, p_listing jsonb) from public, anon, authenticated, service_role;

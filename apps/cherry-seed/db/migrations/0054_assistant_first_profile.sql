-- Allow a confirmed member's assistant key to make the first profile before a mandate exists.
-- Keep the usual permission check for accounts that already have a household and for edits.

create or replace function private.setup_household_assistant(a private.actor, input jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  acc public.accounts;
  kind text := input ->> 'kind';
  partners jsonb := coalesce(input -> 'partners', '[]');
  n integer;
  gs text[];
  hh text := private.uid('hh');
  pr jsonb;
  pos integer := 1;
  pname text;
  pgs text[];
  page integer;
begin
  if a.door <> 'assistant' then perform private.fail('bad_key', 'An assistant key is required.'); end if;
  if private.household_of(a.person_id) is not null then
    perform private.fail('has_household', 'You already have a profile account.');
  end if;
  if kind is null or not (kind = any (array['single', 'couple', 'group'])) then
    perform private.fail('bad_input', 'Choose whether this profile is for one person, a couple or a group.');
  end if;
  if jsonb_typeof(partners) <> 'array' then perform private.fail('bad_input', 'Choose who is in the profile.'); end if;
  n := jsonb_array_length(partners);
  if kind = 'single' and n <> 0 then perform private.fail('bad_input', 'A single profile has no partners.'); end if;
  if kind = 'couple' and n <> 1 then perform private.fail('bad_input', 'A couple is you and one partner.'); end if;
  if kind = 'group' and (n < 2 or n > 5) then
    perform private.fail('bad_input', 'A group is you and two to five more people.');
  end if;
  gs := private.genders_from(input -> 'me');
  select * into acc from public.accounts where user_id = a.user_id and person_id = a.person_id;
  if acc.user_id is null or acc.age < 18 or acc.adult_confirmed_at is null or acc.consent_at is null
     or not exists (select 1 from auth.users u where u.id = acc.user_id and u.email is not null
                    and u.email_confirmed_at is not null) then
    perform private.fail('not_permitted', 'A confirmed adult Cherishly account is required.');
  end if;
  insert into public.households (id, kind, display_name) values (hh, kind, acc.name);
  insert into public.people (id, household_id, position, name, age, genders, joined)
  values (a.person_id, hh, 0, acc.name, acc.age, gs, true);
  for pr in select e from jsonb_array_elements(partners) e loop
    pname := left(private.trim(pr ->> 'name'), 40);
    if pname = '' then perform private.fail('bad_input', 'Every partner needs a name.'); end if;
    pgs := private.genders_from(pr);
    page := private.partner_age(pr -> 'age');
    insert into public.people (id, household_id, position, name, age, genders, joined)
    values (private.uid('p'), hh, pos, pname, page, pgs, false);
    pos := pos + 1;
  end loop;
  perform private.refresh_household(hh);
  perform private.ensure_invites(hh, a.person_id);
  perform private.log(hh, a.person_id, a.door, 'Set up the profile.');
  return hh;
end
$$;

create function private.turn_on_light_for(a private.actor, p_light jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me public.people;
  hh public.households;
  l public.lights;
begin
  me := private.mine(a.person_id);
  select * into hh from public.households where id = me.household_id;
  -- two calls at once from one account wait for each other, so the check below sees the first
  perform pg_advisory_xact_lock(hashtext('cherishly:profile:' || hh.id));
  if exists (select 1 from public.lights x where x.household_id = hh.id and x.retired_at is null) then
    perform private.fail('has_profile', 'Your account already has a profile, and an account has one. Change that one instead of creating another.');
  end if;
  l := private.validate_light(p_light, hh);
  l.id := private.uid('li');
  l.household_id := hh.id;
  l.status := 'on';
  l.written_by := me.id;
  l.posted_via := a.door;
  l.created_at := now();
  l.last_confirmed_at := now();
  insert into public.lights values (l.*);
  perform private.log(hh.id, me.id, a.door, 'Turned on a light: ' || l.headline || '.');
  return private.light_json(l);
end
$$;

revoke all on function private.turn_on_light_for(private.actor, jsonb) from public;

create or replace function public.turn_on_light(p_light jsonb, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
begin
  perform private.require_may(a, 'post_lights', 'turn on lights');
  return private.turn_on_light_for(a, p_light);
end
$$;

create or replace function public.finish_wizard(
  p_household jsonb, p_light jsonb, p_edit_light_id text, p_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  hh text;
begin
  perform private.settle();
  -- Serialize first-profile attempts for the same account before deciding whether it exists.
  perform pg_advisory_xact_lock(hashtext('cherishly:first-profile:' || a.person_id));
  hh := private.household_of(a.person_id);
  if hh is not null or p_edit_light_id is not null then
    perform private.require_may(a, 'post_lights', 'create profiles');
  end if;
  if hh is null then
    if p_household is null or jsonb_typeof(p_household) <> 'object' then
      perform private.fail('no_household', 'Give account details for the first profile.');
    end if;
    hh := case when a.door = 'assistant'
      then private.setup_household_assistant(a, p_household)
      else private.setup_household(a, p_household) end;
    perform private.set_household_words(hh, p_household);
    if p_edit_light_id is null then
      return private.turn_on_light_for(a, p_light);
    end if;
  elsif p_edit_light_id is not null and jsonb_typeof(p_household) = 'object' then
    perform private.update_household(a, p_household);
  end if;
  if p_edit_light_id is not null then
    return public.edit_light(p_edit_light_id, p_light, p_key);
  end if;
  return public.turn_on_light(p_light, p_key);
end
$$;

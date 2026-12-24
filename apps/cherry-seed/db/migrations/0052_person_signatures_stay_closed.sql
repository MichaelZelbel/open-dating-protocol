-- The person's own signatures stay closed to visitors (2026-11-25, #122).
--
-- 0046 gave block_household and finish_wizard a key argument with a default, granted to anon, so a
-- visitor's call without a key reached the function and was refused inside it ("not_signed_in").
-- The database tests hold that a visitor's block or profile write is refused by the grants
-- themselves ("permission denied"), before any of the function runs. So each now has two
-- signatures: the person's own (no key, signed-in people only, as before 0046) and the key's (the
-- key is required, no default, so a call without one never reaches it). The bodies are 0046's.

drop function public.block_household(text, text);
create function public.block_household(p_household_id text, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  me public.people;
  name text := (select h.display_name from public.households h where h.id = p_household_id);
begin
  perform private.require_may(a, 'browse', 'block profiles');
  me := private.mine(a.person_id);
  if name is null or not private.knows_household(me.household_id, p_household_id) then
    perform private.fail('not_found', 'There is no such profile.');
  end if;
  insert into public.blocks (household_id, blocked_household_id, blocked_by, via)
  values (me.household_id, p_household_id, me.id, a.door)
  on conflict (household_id, blocked_household_id) do update
    set blocked_by = excluded.blocked_by, via = excluded.via, created_at = now();
  update public.conversations set closed_at = now()
  where household_a = least(me.household_id, p_household_id)
    and household_b = greatest(me.household_id, p_household_id) and closed_at is null;
  update public.knocks set status = 'withdrawn', script = null
  where status = 'waiting'
    and ((from_household_id = me.household_id and to_household_id = p_household_id)
      or (to_household_id = me.household_id and from_household_id = p_household_id));
  perform private.log(me.household_id, me.id, a.door, me.name || ' blocked ' || name || '.');
  return jsonb_build_object('ok', true);
end
$$;

create function public.block_household(p_household_id text) returns jsonb
language sql security invoker set search_path = '' as $$
  select public.block_household(p_household_id, null::text)
$$;

drop function public.finish_wizard(jsonb, jsonb, text, text);
create function public.finish_wizard(
  p_household jsonb, p_light jsonb, p_edit_light_id text, p_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  hh text;
begin
  perform private.settle();
  if a.door = 'assistant' then perform private.require_may(a, 'post_lights', 'create profiles'); end if;
  hh := private.household_of(a.person_id);
  if hh is null then
    if p_household is null or jsonb_typeof(p_household) <> 'object' then
      perform private.fail('no_household', 'Give account details for the first profile.');
    end if;
    hh := case when a.door = 'assistant'
      then private.setup_household_assistant(a, p_household)
      else private.setup_household(a, p_household) end;
    perform private.set_household_words(hh, p_household);
  elsif p_edit_light_id is not null and jsonb_typeof(p_household) = 'object' then
    perform private.update_household(a, p_household);
  end if;
  if p_edit_light_id is not null then
    return public.edit_light(p_edit_light_id, p_light, p_key);
  end if;
  return public.turn_on_light(p_light, p_key);
end
$$;

create function public.finish_wizard(
  p_household jsonb default null, p_light jsonb default null, p_edit_light_id text default null
) returns jsonb
language sql security invoker set search_path = '' as $$
  select public.finish_wizard(p_household, p_light, p_edit_light_id, null::text)
$$;

revoke all on function public.block_household(text), public.finish_wizard(jsonb, jsonb, text)
  from public, anon;
grant execute on function public.block_household(text), public.finish_wizard(jsonb, jsonb, text)
  to authenticated;
revoke all on function public.block_household(text, text), public.finish_wizard(jsonb, jsonb, text, text)
  from public;
grant execute on function public.block_household(text, text), public.finish_wizard(jsonb, jsonb, text, text)
  to anon, authenticated;

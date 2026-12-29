-- A chat scan is incomplete when a skipped record could carry either side of a block.
-- Other malformed records are still counted and skipped without hiding the profile.
create or replace function private.bring_chats_of(hh text, p_did text, p_chats jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
  bad integer := 0;
  safety_pending boolean := false;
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
    if private.bring_chat(hh, r) then continue; end if;
    bad := bad + 1;
    if r -> 'blocked' = 'true'::jsonb or r ->> 'mine' ~ '^[A-Za-z0-9_-]{43}$'
      or r ->> 'peer' ~ '^[A-Za-z0-9_-]{43}$' then
      safety_pending := true;
    end if;
  end loop;
  if bad > 0 then
    update private.chat_readings x set skipped = x.skipped + bad,
      chats_at = case when safety_pending then null else x.chats_at end
    where x.household_id = hh;
  end if;
  return jsonb_build_object('skipped', bad)
    || case when safety_pending then '{"safetyPending": true}'::jsonb else '{}'::jsonb end;
end
$$;

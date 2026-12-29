-- Signing out everywhere ends the member's current assistant address without creating a new one.
select t.ok(not has_function_privilege('anon', 'public.revoke_my_assistant_key()', 'execute'),
  'an anonymous caller cannot revoke an assistant address');

do $$
declare
  owner_id constant uuid := '00000000-0000-4000-8000-0000000069a1';
  other_id constant uuid := '00000000-0000-4000-8000-0000000069b1';
  owner_key text;
  other_key text;
begin
  perform t.user(owner_id, 'owner69@test.invalid', 'Pat', 33);
  perform t.user(other_id, 'other69@test.invalid', 'Drew', 33);

  perform t.as_user(owner_id);
  set local role authenticated;
  owner_key := public.rotate_assistant_key();
  reset role;

  perform t.as_user(other_id);
  set local role authenticated;
  other_key := public.rotate_assistant_key();
  reset role;

  perform t.ok(public.assistant_key_ok(owner_key), 'the owner starts with a working key');
  perform t.as_user(owner_id);
  set local role authenticated;
  perform public.revoke_my_assistant_key();
  perform public.revoke_my_assistant_key();
  reset role;

  perform t.ok(not public.assistant_key_ok(owner_key), 'the existing key stops working after revocation');
  perform t.ok(not exists(select 1 from public.assistant_keys where user_id = owner_id),
    'revocation creates no replacement, including on retry');
  perform t.ok(public.assistant_key_ok(other_key), 'the other account keeps its key');
end
$$;

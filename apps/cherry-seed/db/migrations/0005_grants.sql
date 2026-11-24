-- Who may call what. Nothing by default; then exactly the doors the app and the MCP server use.
-- Signed-out visitors (anon) may read the street (the example households only, by the rules in
-- 0002), read an invite link, and use the assistant door with a key. Everything else needs a
-- signed-in person (authenticated).

revoke all on all functions in schema public from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;

-- the row policies call these as the reader
grant execute on function
  private.my_person(), private.my_household(), private.household_of(text),
  private.sees_household(text, text), private.sees_light(text, text),
  private.sees_contact(text, text)
  to anon, authenticated;

-- open to everyone: reading the street, an invite link, and the assistant door (the key decides)
grant execute on function
  public.street_view(), public.invite_info(text),
  public.assistant_view(text), public.assistant_key_ok(text),
  public.turn_on_light(jsonb, text), public.turn_off_light(text, text),
  public.confirm_light(text, text), public.send_knock(text, text, text),
  public.answer_knock(text, text, text, text)
  to anon, authenticated;

-- a signed-in person only
grant execute on function
  public.my_account(), public.my_invites(), public.accept_invite(text),
  public.finish_wizard(jsonb, jsonb, text), public.edit_light(text, jsonb, text),
  public.answer_light(text, text), public.turn_back_on(text, text),
  public.withdraw_knock(text, text), public.set_mandate(jsonb, numeric),
  public.verify_person(), public.add_standing_permission(text, jsonb, text),
  public.remove_standing_permission(text), public.update_profile(text, text, text),
  public.rotate_assistant_key(), public.delete_my_account()
  to authenticated;

-- functions made later in public are not callable until granted here
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges in schema private revoke execute on functions from public, anon, authenticated;

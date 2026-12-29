-- Sign out everywhere revokes the existing assistant address without creating a replacement.
create function public.revoke_my_assistant_key() returns void
language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
begin
  if owner_id is null then
    perform private.fail('not_signed_in', 'Sign in first. Your session may have ended.');
  end if;
  delete from public.assistant_keys where user_id = owner_id;
end
$$;

revoke all on function public.revoke_my_assistant_key() from public, anon, authenticated;
grant execute on function public.revoke_my_assistant_key() to authenticated;

-- The same refusal for an absent chat and a chat the reader cannot open.
create or replace function private.my_conversation(hh text, cid text) returns public.conversations
language plpgsql stable security definer set search_path = '' as $$
declare
  c public.conversations;
begin
  select * into c from public.conversations where id = cid;
  if not found or not private.in_conversation(hh, c) then
    perform private.fail('not_found', 'This chat is no longer available.');
  end if;
  return c;
end
$$;

-- The owner of a profile that others cannot see yet is told why (0.3.0, "unchecked profiles wait").
-- `public.my_account` gets one more key, `checking`, true only for the owner and only while the
-- profile is hidden from others by the extension hook `ext_hidden_from_others` and is not held (a
-- held profile has its own notice). The open hook is neutral (always false), so an open build never
-- sets it; the closed build's version is 0066. The body is 0051's with the one added key.

create or replace function public.my_account() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'person_id', a.person_id, 'name', coalesce(a.name, ''), 'email', u.email, 'age', coalesce(a.age, 0),
    'finished', a.finished_at is not null,
    'household_id', private.household_of(a.person_id),
    'has_assistant_key', exists (select 1 from public.assistant_keys k where k.user_id = a.user_id),
    'email_notifications', a.email_notifications,
    'unread', coalesce((select sum(private.unread_in(c, private.household_of(a.person_id)))::integer
                        from public.conversations c
                        where private.in_conversation(private.household_of(a.person_id), c)), 0))
    -- held: only the owner of a held profile gets this key
    || jsonb_strip_nulls(jsonb_build_object('held', (
         select case when h.held_at is not null then
                  jsonb_build_object('at', private.iso(h.held_at), 'reason', h.held_reason,
                                     'closed', h.closed_at is not null) end
         from public.households h where h.id = private.household_of(a.person_id))))
    -- checking: only the owner, only while their profile waits for its check
    || jsonb_strip_nulls(jsonb_build_object('checking', (
         select case when h.held_at is null and private.ext_hidden_from_others(h.id) then true end
         from public.households h where h.id = private.household_of(a.person_id))))
  from public.accounts a join auth.users u on u.id = a.user_id
  where a.user_id = auth.uid()
$$;

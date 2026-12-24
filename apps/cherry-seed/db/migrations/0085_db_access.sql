-- Release 0085, the open half (review of v0.5.0, 2026-12-09). The closed half (the old picture
-- route, the closed profile's own links) is 0085_closed_db_access.sql.
--
-- A key with every switch off could read the partner invites. A token makes a stranger a joined
-- member who can read the household's chats. Through a key my_invites now needs "post listings"
-- ("manage my profile"), as the tool does in the assistant door. Signed in, nothing changes.

-- exactly as in 0046, plus: through a key, "post listings"
create or replace function public.my_invites(p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(p_key);
  hh text := private.household_of(a.person_id);
begin
  perform private.require_may(a, 'post_listings', 'see the partner invites');
  if hh is null then return '[]'; end if;
  perform private.ensure_invites(hh, a.person_id);
  return coalesce((
    select jsonb_agg(jsonb_build_object('person_id', p.id, 'name', p.name, 'token', i.token)
                     order by p.position, p.id)
    from public.people p join public.invites i on i.person_id = p.id
    where p.household_id = hh and not p.joined), '[]');
end
$$;

-- Hidden profiles stay hidden (0.3.0). `private.sees_listing` is the one rule behind the Browse
-- read (`browse_view`), the assistant's read (`assistant_view`) and the table policy on listings.
-- Its last line handed a member every listing they had once liked, whether or not Browse would
-- still show it: a profile whose owner switched it off, let it expire, or changed whom it welcomes
-- reached that member's browser and could be opened by its link, while Browse itself left it out
-- (found list 148). A listing now reaches another household only when Browse would show it. A like
-- still names its household (`sees_household` is unchanged, so likes and chats keep their people);
-- only the other household's listing is no longer sent after it stops fitting. Two kept cases: the
-- viewer's own listing (a put-away profile still reads where a like points at it), and a listing
-- that was put away (`retired_at`, replaced by a newer profile) for those whose like points at it:
-- it can no longer change, so it is exactly what they saw when they liked it (the one-profile rule).
--
-- The body is 0056's with its last clause narrowed to retired listings.

create or replace function private.sees_listing(viewer text, listing_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare l public.listings; vh text := private.household_of(viewer);
begin
  select * into l from public.listings where id = listing_id;
  if not found then return false; end if;
  if vh is distinct from l.household_id and not private.odp_profile_active(l.household_id) then return false; end if;
  if vh is distinct from l.household_id and private.is_held(l.household_id) then return false; end if; -- held
  if vh is distinct from l.household_id and private.ext_hidden_from_others(l.household_id) then return false; end if;
  if vh is not null and l.household_id = vh then
    return l.retired_at is null or exists (select 1 from public.likes k where k.listing_id = l.id);
  end if;
  if vh is not null and private.blocked_between(vh, l.household_id) then return false; end if;
  if private.listing_visible(viewer, l) then return true; end if;
  if vh is null or l.retired_at is null then return false; end if;
  return exists (select 1 from public.likes k where k.listing_id = l.id and k.from_household_id = vh);
end
$function$
;

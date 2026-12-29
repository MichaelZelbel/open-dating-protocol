-- A hidden profile keeps its picture and gallery for its own people, and for nobody else (0119).

create function t.link_of(viewer uuid, hh text) returns jsonb language sql stable as $$
  select l from jsonb_array_elements(private.odp_links_for_viewer(t.person(viewer))) l where l ->> 'household_id' = hh
$$;
create function t.media_for(viewer uuid, hh text) returns jsonb language plpgsql as $$
declare answer jsonb;
begin
  perform t.as_user(viewer);
  set local role authenticated;
  answer := public.my_visible_odp_owner_media(hh);
  reset role;
  return answer;
end $$;
grant execute on all functions in schema t to anon, authenticated, service_role;

select t.user('00000000-0000-4000-8000-000000007801', 'hanna78@test.invalid', 'Hanna');
select t.user('00000000-0000-4000-8000-000000007802', 'viktor78@test.invalid', 'Viktor');
select t.as_user('00000000-0000-4000-8000-000000007801');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Hanna in VR'));
reset role;
select t.as_user('00000000-0000-4000-8000-000000007802');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Woman'], array['dating'], array['vrchat'], 'Viktor in VR'));
reset role;
delete from private.profile_checks;
select set_config('t.hanna', private.household_of(t.person('00000000-0000-4000-8000-000000007801')), true);
insert into public.odp_managed_accounts (user_id, did, handle, encrypted_secret)
values ('00000000-0000-4000-8000-000000007801', 'did:plc:hannaaaaaaaaaaaaaaaaaaaa', 'hanna78.test.invalid', 'sealed');
insert into public.odp_profile_links (household_id, did, space_uri, profile_uri, listing_uri, author_user_id, active,
  cover_revision, cover_kind)
select current_setting('t.hanna'), d, s, s || '/' || d || '/com.opendatingprotocol.profile/self',
  s || '/' || d || '/com.opendatingprotocol.listing/2222222222222', '00000000-0000-4000-8000-000000007801', true,
  repeat('a', 64), 'avatar'
from (select d, 'at:space/' || d || '/com.opendatingprotocol.datingSpace/profile' as s
      from (values ('did:plc:hannaaaaaaaaaaaaaaaaaaaa')) v (d)) x;
delete from private.publish_guards;

select t.ok(t.link_of('00000000-0000-4000-8000-000000007802', current_setting('t.hanna')) is not null
  and t.media_for('00000000-0000-4000-8000-000000007802', current_setting('t.hanna')) ->> 'is_owner' = 'false',
  'while the profile is visible, another member gets its picture and gallery');

-- a like keeps the two known to each other (sees_household) whatever happens to the profile
insert into public.likes (id, from_household_id, to_household_id, listing_id, reason, sent_via)
select 'lk_78', private.household_of(t.person('00000000-0000-4000-8000-000000007802')), current_setting('t.hanna'),
  l.id, 'Shall we meet in VRChat this week?', 'person' from public.listings l where l.household_id = current_setting('t.hanna');
select public.hide_odp_profile(current_setting('t.hanna'));
select t.ok(t.link_of('00000000-0000-4000-8000-000000007801', current_setting('t.hanna')) ->> 'cover_kind' = 'avatar',
  'hidden, its owner still gets the link with the main picture and its kind');
select t.ok(t.media_for('00000000-0000-4000-8000-000000007801', current_setting('t.hanna')) ->> 'is_owner' = 'true',
  'and the gallery');
select t.ok(t.link_of('00000000-0000-4000-8000-000000007802', current_setting('t.hanna')) is null
  and t.media_for('00000000-0000-4000-8000-000000007802', current_setting('t.hanna')) is null,
  'hidden, another member gets neither, also not one who liked it before');

-- a hidden profile that is still in the shared Space is not handed out: the app reads those another way
update public.odp_profile_links set space_uri = null where household_id = current_setting('t.hanna');
select t.ok(t.link_of('00000000-0000-4000-8000-000000007801', current_setting('t.hanna')) is null,
  'a hidden profile without a Space of its own has no link here');

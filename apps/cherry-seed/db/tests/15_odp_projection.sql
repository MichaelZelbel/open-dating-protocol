-- Removing an owner-held source purges its copied matching fields and hides it in every server view.
select t.user('00000000-0000-4000-8000-0000000000e1', 'source@test.invalid', 'Source', 29);
select t.user('00000000-0000-4000-8000-0000000000e2', 'viewer@test.invalid', 'Viewer', 31);

select t.as_user('00000000-0000-4000-8000-0000000000e1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Source in VR'));
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000e2');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['Woman'], array['dating'], array['vrchat'], 'Viewer in VR'));
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction

insert into public.odp_profile_links(household_id,did,profile_uri,listing_uri,author_user_id)
select p.household_id, 'did:plc:sourcefixture',
  'at:space/did:plc:authorityfixture/com.opendatingprotocol.datingSpace/main/did:plc:sourcefixture/com.opendatingprotocol.profile/self',
  'at:space/did:plc:authorityfixture/com.opendatingprotocol.datingSpace/main/did:plc:sourcefixture/com.opendatingprotocol.listing/2222222222222',
  '00000000-0000-4000-8000-0000000000e1'::uuid
from public.accounts a join public.people p on p.id = a.person_id
where a.user_id = '00000000-0000-4000-8000-0000000000e1';
delete from private.publish_guards; -- a profile with a gallery waits for its pictures: the 30-second guard cannot pass inside one transaction

select t.ok(private.is_live(l), 'the source profile is available before deletion')
from public.listings l join public.odp_profile_links x on x.household_id = l.household_id
where x.did = 'did:plc:sourcefixture';

select public.inactivate_odp_profile(household_id) from public.odp_profile_links where did = 'did:plc:sourcefixture';

select t.ok(not private.is_live(l) and l.status = 'off' and l.headline = 'Removed profile'
  and l.note = '' and cardinality(l.open_to) = 0,
  'source deletion turns off and clears the copied listing')
from public.listings l join public.odp_profile_links x on x.household_id = l.household_id
where x.did = 'did:plc:sourcefixture';

select t.ok(h.display_name = 'Removed profile' and h.about = '' and h.picture = '',
  'source deletion clears the copied household view')
from public.households h join public.odp_profile_links x on x.household_id = h.id
where x.did = 'did:plc:sourcefixture';

select t.ok(p.name = 'Member' and p.age = 0 and p.genders = array['Another word'],
  'source deletion clears copied person fields while keeping the stable id')
from public.people p join public.odp_profile_links x on x.household_id = p.household_id
where x.did = 'did:plc:sourcefixture';

select t.ok(not private.sees_household(v.person_id, s.household_id)
  and not private.sees_listing(v.person_id, l.id)
  and not exists (select 1 from jsonb_array_elements(private.view_for(v.person_id)->'households') h
    where h->>'id' = s.household_id),
  'another member cannot retrieve an inactive source through server views')
from public.accounts v, public.odp_profile_links s, public.listings l
where v.user_id = '00000000-0000-4000-8000-0000000000e2'
  and s.did = 'did:plc:sourcefixture' and l.household_id = s.household_id;

-- A later valid source read can repopulate the same IDs and show the listing again.
update public.households set display_name = 'Source back in VR', about = 'Restored from Space'
  where id = (select household_id from public.odp_profile_links where did = 'did:plc:sourcefixture');
update public.listings set headline = 'Source back in VR', meet = '{Woman}', open_to = '{dating}',
  places = '{vrchat}', status = 'on'
  where household_id = (select household_id from public.odp_profile_links where did = 'did:plc:sourcefixture');
update public.odp_profile_links set active = true where did = 'did:plc:sourcefixture';
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction
select t.ok(private.is_live(l) and l.headline = 'Source back in VR',
  'the same listing can reactivate from a fresh Space source')
from public.listings l join public.odp_profile_links x on x.household_id = l.household_id
where x.did = 'did:plc:sourcefixture';


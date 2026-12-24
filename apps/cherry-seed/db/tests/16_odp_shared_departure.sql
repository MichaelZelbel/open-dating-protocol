-- Closing one Cherishly login preserves the shared AT link and pauses its listing until
-- the owner-held Space profile removes the departed member.
select t.user('00000000-0000-4000-8000-0000000000f1', 'first@test.invalid', 'First', 35);
select t.user('00000000-0000-4000-8000-0000000000f2', 'second@test.invalid', 'Second', 33);

select t.as_user('00000000-0000-4000-8000-0000000000f1');
set local role authenticated;
select public.finish_wizard(
  '{"kind":"couple","me":{"genders":["Man"]},"partners":[{"name":"Second","genders":["Woman"]}]}',
  t.listing(array['Woman'], array['social'], array['vrchat'], 'Shared profile'));
select set_config('t.shared_hh', public.my_account() ->> 'household_id', false);
select set_config('t.first_person', public.my_account() ->> 'person_id', false);
select set_config('t.shared_token', public.my_invites() -> 0 ->> 'token', false);
reset role;

select t.as_user('00000000-0000-4000-8000-0000000000f2');
set local role authenticated;
select public.accept_invite(current_setting('t.shared_token'));
select set_config('t.second_person', public.my_account() ->> 'person_id', false);
reset role;

insert into public.odp_profile_links(household_id,did,profile_uri,listing_uri,author_user_id)
values (current_setting('t.shared_hh'), 'did:plc:sharedfixture',
  'at:space/did:plc:authorityfixture/com.opendatingprotocol.datingSpace/main/did:plc:sharedfixture/com.opendatingprotocol.profile/self',
  'at:space/did:plc:authorityfixture/com.opendatingprotocol.datingSpace/main/did:plc:sharedfixture/com.opendatingprotocol.listing/2222222222222',
  '00000000-0000-4000-8000-0000000000f1');
insert into public.odp_member_links(person_id,household_id,member_key)
values (current_setting('t.first_person'), current_setting('t.shared_hh'), 'first-key'),
       (current_setting('t.second_person'), current_setting('t.shared_hh'), 'second-key');

select t.as_user('00000000-0000-4000-8000-0000000000f1');
set local role authenticated;
select public.delete_my_account();
reset role;

select t.ok(exists (select 1 from public.odp_profile_links
  where household_id = current_setting('t.shared_hh') and did = 'did:plc:sharedfixture'
    and author_user_id is null and active),
  'the shared AT link survives its original Cherishly author leaving');
select t.ok(exists (select 1 from private.odp_departed_members
  where household_id = current_setting('t.shared_hh') and member_key = 'first-key'),
  'the source member key of the departed owner is remembered');
select t.ok(not exists (select 1 from public.listings
  where household_id = current_setting('t.shared_hh') and status = 'on'),
  'the shared Cherishly listing pauses when its owner leaves');

select t.as_user('00000000-0000-4000-8000-0000000000f2');
set local role authenticated;
select t.ok(public.my_odp_link() ->> 'did' = 'did:plc:sharedfixture',
  'the remaining partner can still find the linked AT account');
reset role;


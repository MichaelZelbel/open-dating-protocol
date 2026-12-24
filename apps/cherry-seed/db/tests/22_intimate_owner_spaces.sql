-- Owner records are only indexed by their native Space address and verified CID. The
-- current authorization and read targets both use the individual match and selected apps.
create function t.intimate_fixture(u uuid, email text, name text, gender text, meet text) returns text
language plpgsql as $$
declare
  hh text;
  did text := 'did:plc:' || lower(name) || 'testprivate';
begin
  perform t.user(u, email, name);
  perform t.as_user(u);
  perform public.finish_wizard(jsonb_build_object('kind', 'single', 'partners', '[]'::jsonb,
    'me', jsonb_build_object('genders', array[gender])),
    t.listing(array[meet], array['dating'], array['vrchat'], name || ' in VR'));
  hh := public.my_account() ->> 'household_id';
  delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction
  insert into public.odp_profile_links(household_id, did, profile_uri, listing_uri, author_user_id)
  values (hh, did, 'at:space/did:plc:authorityfixture/com.opendatingprotocol.datingSpace/main/' ||
    did || '/com.opendatingprotocol.profile/self',
    'at:space/did:plc:authorityfixture/com.opendatingprotocol.datingSpace/main/' ||
    did || '/com.opendatingprotocol.listing/2222222222222', u);
  delete from private.publish_guards; -- a profile with a gallery waits for its pictures: the 30-second guard cannot pass inside one transaction
  insert into public.odp_member_links(person_id,household_id,member_key)
  values (t.person(u),hh,name || '-member');
  insert into public.odp_managed_accounts(user_id,did,handle,encrypted_secret,sharing_mode,sharing_app_ids)
  values (u, did, lower(name) || '.test.invalid', 'only-test', 'selected', array['cherishly','peer']);
  return hh;
end
$$;

create function t.native_space(did text, marker text) returns text
language sql immutable as $$
  select 'at:space/' || did || '/com.opendatingprotocol.intimateSpace/intimate-' || repeat(marker,32)
$$;

create function t.commit_intimate(u uuid, did text, marker text, payload jsonb) returns void
language plpgsql as $$
declare
  c uuid := public.suspend_intimate_space_settings(u);
  ur text := t.native_space(did,marker);
begin
  perform public.stage_intimate_space_write(u,c,did,ur,null);
  perform public.finish_intimate_space_settings(u,c,did,ur,'b' || repeat('a',58),payload);
end
$$;

select set_config('t.ownuid', '00000000-0000-4000-8000-000000000801', true);
select set_config('t.rdruid', '00000000-0000-4000-8000-000000000802', true);
select set_config('t.otheruid', '00000000-0000-4000-8000-000000000803', true);
select set_config('t.minimumuid', '00000000-0000-4000-8000-000000000804', true);
select set_config('t.owner', 'did:plc:annatestprivate', true);
select set_config('t.reader', 'did:plc:dantestprivate', true);
select set_config('t.other', 'did:plc:chrisindependent', true);
select set_config('t.owner_space', t.native_space(current_setting('t.owner'),'a'), true);
select set_config('t.canonical', 'b' || repeat('a',58), true);
select set_config('t.settings', '{"tags":["dominant"],"show":true,"visibility":"matches","appIds":["cherishly","peer"]}', true);
select set_config('t.rsettings', '{"tags":["submissive"],"show":true,"visibility":"matches","appIds":["cherishly","peer"]}', true);
select set_config('t.ownhh', t.intimate_fixture(current_setting('t.ownuid')::uuid,
  'anna@intimate.test.invalid', 'Anna', 'Woman', 'Man'), true);
select set_config('t.rdrhh', t.intimate_fixture(current_setting('t.rdruid')::uuid,
  'dan@intimate.test.invalid', 'Dan', 'Man', 'Woman'), true);
select set_config('t.owner_pid', t.person(current_setting('t.ownuid')::uuid), true);
select set_config('t.reader_pid', t.person(current_setting('t.rdruid')::uuid), true);
select set_config('t.listing', (select id from public.listings where household_id = current_setting('t.ownhh')), true);

-- The legacy row survives until the owner has a read-back native record. It is never indexed or
-- discoverable by another member. No new private SQL choice can be written through the old RPC.
insert into private.person_intimate_tags(user_id,tags,show,visibility)
values (current_setting('t.ownuid')::uuid,array['dominant'],true,'reciprocal');
select t.ok(public.prepare_intimate_space_settings(current_setting('t.ownuid')::uuid) -> 'legacy' =
  '{"tags":["dominant"],"show":true,"visibility":"reciprocal","appIds":["cherishly"]}',
  'legacy settings are visible only to the owner migration service with Cherishly-only apps');
select t.ok(public.prepare_intimate_space_settings(current_setting('t.ownuid')::uuid,
    current_setting('t.settings')::jsonb) -> 'tag_labels' = '[{"id":"dominant","label":"Dominant"}]',
  'labels come from the trusted catalogue');
select t.refused($$ select public.prepare_intimate_space_settings(current_setting('t.ownuid')::uuid,
  '{"tags":["chess"],"show":true,"visibility":"matches","appIds":["cherishly"]}') $$,
  'bad_tags', 'ordinary interests cannot be written to the private record');
select t.refused($$ select public.prepare_intimate_space_settings(current_setting('t.ownuid')::uuid,
  '{"tags":["dominant"],"show":true,"visibility":"reciprocal","appIds":["cherishly","peer"]}') $$,
  'bad_tags', 'sharing before a match cannot be chosen for a peer app');
select t.refused($$ select public.prepare_intimate_space_settings(current_setting('t.ownuid')::uuid,
  '{"tags":["dominant"],"show":true,"visibility":"matches","appIds":["unselected"]}') $$,
  'bad_tags', 'intimate app selections are a subset of approved profile apps');

select t.as_user(current_setting('t.ownuid')::uuid);
set local role authenticated;
select t.ok(not (public.browse_view()::text like '%intimate_tags%'), 'ordinary state carries no private tag fields');
select t.refused('select * from private.intimate_space_settings', 'permission denied', 'the anchor table is not a client API');
select t.refused($$ select public.prepare_intimate_space_settings(current_setting('t.ownuid')::uuid) $$,
  'permission denied', 'no client can ask for the raw legacy choices by account ID');
select t.refused($$ select public.save_intimate_tags('{"tags":[],"show":false,"visibility":"nobody"}') $$,
  'permission denied', 'the previous private SQL write path is disabled');
select set_config('t.akey', public.rotate_assistant_key(), true);
reset role;
select t.refused($$ select public.intimate_space_assistant_user(current_setting('t.akey')) $$,
  'not_permitted', 'an assistant key without the profile permission cannot access owner settings');
select public.set_mandate('{"browse":false,"post_listings":true}');
select t.refused($$ select public.intimate_space_assistant_user(current_setting('t.akey'),true) $$,
  'not_permitted', 'own private settings permission does not grant access to other people');
select public.set_mandate('{"browse":true,"post_listings":true}');
select t.ok(public.intimate_space_assistant_user(current_setting('t.akey'),true) = current_setting('t.ownuid')::uuid,
  'a permitted assistant key resolves only its adult account');
select t.user(current_setting('t.minimumuid')::uuid,'unconfirmed@intimate.test.invalid','Unconfirmed');
update auth.users set email_confirmed_at = null where id = current_setting('t.minimumuid')::uuid;
select t.refused($$ select public.prepare_intimate_space_settings(current_setting('t.minimumuid')::uuid) $$,
  'not_permitted', 'an unconfirmed account cannot prepare native private settings');

select t.commit_intimate(current_setting('t.ownuid')::uuid,current_setting('t.owner'),'a',current_setting('t.settings')::jsonb);
select t.commit_intimate(current_setting('t.rdruid')::uuid,current_setting('t.reader'),'b',current_setting('t.rsettings')::jsonb);
select t.ok(not exists(select 1 from private.person_intimate_tags where user_id = current_setting('t.ownuid')::uuid),
  'a read-back native commit discards the raw legacy choices');
select t.ok(not public.authorize_intimate_space_read(current_setting('t.owner'),current_setting('t.reader'),
  'cherishly',current_setting('t.owner_space'),null), 'matching profile preferences are not an accepted match');
update private.intimate_space_settings set visibility = 'reciprocal';
select t.ok(public.authorize_intimate_space_read(current_setting('t.owner'),current_setting('t.reader'),
  'cherishly',current_setting('t.owner_space'),null), 'two explicit reciprocal choices remain available on Cherishly');
select t.ok(not public.authorize_intimate_space_read(current_setting('t.owner'),current_setting('t.reader'),
  'peer',current_setting('t.owner_space'),null), 'reciprocal alone is never honored in an external app');
update private.intimate_space_settings set visibility = 'matches';

select t.as_user(current_setting('t.rdruid')::uuid);
set local role authenticated;
select set_config('t.like', public.send_like(current_setting('t.listing'),
   'Our chess evenings sound compatible. Would you like a game sometime?') ->> 'id', true);
reset role;
select t.ok(not public.authorize_intimate_space_read(current_setting('t.owner'),current_setting('t.reader'),
  'cherishly',current_setting('t.owner_space'),null), 'an unanswered introduction grants no visibility');
select t.as_user(current_setting('t.ownuid')::uuid);
select public.answer_like(current_setting('t.like'), 'yes');
select t.ok(public.authorize_intimate_space_read(current_setting('t.owner'),current_setting('t.reader'),
  'cherishly',current_setting('t.owner_space'),null), 'both consenting individuals can share through Cherishly');
select t.ok(public.authorize_intimate_space_read(current_setting('t.owner'),current_setting('t.reader'),
  'peer',current_setting('t.owner_space'),current_setting('t.canonical')), 'a selected peer app can check the current source');
select t.ok(not public.authorize_intimate_space_read(current_setting('t.owner'),current_setting('t.reader'),
  'unselected',current_setting('t.owner_space'),null), 'other apps cannot read or discover it');
select t.ok(public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'unselected') is null,
  'discovery withholds even the URI from unselected apps');
select t.ok(public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'peer') =
  current_setting('t.owner_space'), 'eligible discovery returns only the current URI');
select t.ok(public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'peer','Anna-member') =
  current_setting('t.owner_space'), 'approved readers can discover the exact member on a known household profile');
select t.ok(public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'peer','someone-else') is null,
  'a member key cannot alias the owner or another household member');
select t.ok(not public.authorize_intimate_space_read(current_setting('t.owner'),current_setting('t.reader'),
  'peer',current_setting('t.owner_space'),'bsomeotherrevision'), 'a wrong record revision is refused');
select t.ok(jsonb_array_length(public.intimate_space_read_targets(current_setting('t.rdruid')::uuid,'peer',
  array[current_setting('t.owner_pid')])) = 1, 'web and assistant can filter targets using the same rule');
select t.ok(not (public.assistant_view(current_setting('t.akey'))::text like '%intimate_tags%'),
  'the assistant profile index carries no private field');
select t.refused('select public.delete_my_account()', 'intimate_retire_required',
  'deletion cannot orphan an active native record');

select t.user(current_setting('t.otheruid')::uuid,'chris@intimate.test.invalid','Chris');
insert into public.people(id,household_id,position,name,age,genders,joined)
values (t.person(current_setting('t.otheruid')::uuid),current_setting('t.ownhh'),1,'Chris',30,array['Woman'],true);
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction
insert into public.odp_managed_accounts(user_id,did,handle,encrypted_secret,sharing_mode,sharing_app_ids)
values (current_setting('t.otheruid')::uuid,current_setting('t.other'),'chris.test.invalid','only-test','cherishly-only',array['cherishly']);
select t.commit_intimate(current_setting('t.otheruid')::uuid,current_setting('t.other'),'c',current_setting('t.settings')::jsonb);
select t.ok(public.prepare_intimate_space_settings(current_setting('t.otheruid')::uuid) -> 'profile_apps' -> 'app_ids'
  = '["cherishly","peer"]', 'a joined partner inherits the ordinary profile’s eligible apps and chooses their own sharing');
select t.ok(not public.authorize_intimate_space_read(current_setting('t.other'),current_setting('t.reader'),
  'peer',t.native_space(current_setting('t.other'),'c'),null),
  'another member of the household does not inherit an intimate match');
select t.ok(not public.authorize_intimate_space_read(current_setting('t.other'),current_setting('t.owner'),
  'peer',t.native_space(current_setting('t.other'),'c'),null), 'being partners does not grant native access');
update public.odp_managed_accounts set directory_pending = true
where user_id = current_setting('t.ownuid')::uuid;
select t.ok(public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'peer') is null
  and public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'cherishly')
    = current_setting('t.owner_space'),
  'an in-flight or interrupted ordinary app policy preserves local access but suspends peer grants');
update public.odp_managed_accounts set directory_pending = false
where user_id = current_setting('t.ownuid')::uuid;
update public.odp_managed_accounts set sharing_mode = 'cherishly-only'
where user_id = current_setting('t.ownuid')::uuid;
select t.ok(public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'peer') is null,
  'revoking the ordinary profile app also removes intimate eligibility');
update public.odp_managed_accounts set sharing_mode = 'selected'
where user_id = current_setting('t.ownuid')::uuid;
update public.conversations set closed_at = now()
where like_id = current_setting('t.like');
select t.ok(public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'peer') is null,
  'a closed conversation does not continue match access');
update public.conversations set closed_at = null where like_id = current_setting('t.like');

-- Suspend before changing audience or record. A failed write keeps grants off and preserves
-- old and pending URI anchors for native cleanup, even when its write lease is released.
select t.ok(public.suspend_intimate_space_settings(current_setting('t.ownuid')::uuid,false,null,true) is null
  and public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'peer')
    = current_setting('t.owner_space'),
  'a stale attempt cannot suspend a newer confirmed native record');
select set_config('t.claim',public.suspend_intimate_space_settings(current_setting('t.ownuid')::uuid)::text,true);
select t.ok(public.suspend_intimate_space_settings(current_setting('t.ownuid')::uuid) is null,
  'only one save may write a personal Space at a time');
select public.stage_intimate_space_write(current_setting('t.ownuid')::uuid,current_setting('t.claim')::uuid,
  current_setting('t.owner'),t.native_space(current_setting('t.owner'),'d'),null);
select t.ok(public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'peer') is null,
  'the anchor is not exposed during a source change');
select public.release_intimate_space_write(current_setting('t.ownuid')::uuid,current_setting('t.claim')::uuid);
select t.ok(public.prepare_intimate_space_settings(current_setting('t.ownuid')::uuid) ->> 'pending_space_uri'
  = t.native_space(current_setting('t.owner'),'d'), 'a pending native record can be cleaned on a retry');
select t.ok(public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'peer') is null,
  'failed source write leaves the old anchor suspended');
select set_config('t.retry',public.suspend_intimate_space_settings(current_setting('t.ownuid')::uuid)::text,true);
select t.refused($$ select public.stage_intimate_space_write(current_setting('t.ownuid')::uuid,current_setting('t.retry')::uuid,
  current_setting('t.owner'),t.native_space(current_setting('t.owner'),'e'),null) $$,
  'source_changed', 'a pending candidate cannot be silently forgotten');
select public.stage_intimate_space_write(current_setting('t.ownuid')::uuid,current_setting('t.retry')::uuid,
  current_setting('t.owner'),t.native_space(current_setting('t.owner'),'e'),t.native_space(current_setting('t.owner'),'d'));
select t.ok(public.prepare_intimate_space_settings(current_setting('t.ownuid')::uuid) -> 'cleanup_space_uris'
  = to_jsonb(array[t.native_space(current_setting('t.owner'),'d')]),
  'a newer candidate preserves the superseded native draft until it can be removed');
select t.refused($$ select public.finish_intimate_space_settings(current_setting('t.ownuid')::uuid,
  current_setting('t.retry')::uuid,current_setting('t.owner'),t.native_space(current_setting('t.owner'),'e'),
  current_setting('t.canonical'),current_setting('t.settings')::jsonb) $$,
  'cleanup_required', 'the old and superseded native Spaces must be verified absent before granting on the new one');
select public.finish_intimate_space_settings(current_setting('t.ownuid')::uuid,current_setting('t.retry')::uuid,
  current_setting('t.owner'),t.native_space(current_setting('t.owner'),'e'),current_setting('t.canonical'),
  '{"tags":["dominant"],"show":true,"visibility":"matches","appIds":["cherishly"]}',
  array[current_setting('t.owner_space'),t.native_space(current_setting('t.owner'),'d')]);
select t.ok(not public.authorize_intimate_space_read(current_setting('t.owner'),current_setting('t.reader'),
  'cherishly',current_setting('t.owner_space'),null), 'a credential for the old anchor cannot be reissued');
select t.ok(public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'peer') is null,
  'the removed app cannot discover the next Space');
select t.ok(public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'cherishly') =
  t.native_space(current_setting('t.owner'),'e'), 'remaining eligible readers see the new URI only');
update public.people set joined = false where id = current_setting('t.reader_pid');
select t.ok(public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'cherishly') is null,
  'a departed individual does not keep match access');
update public.people set joined = true where id = current_setting('t.reader_pid');

select t.as_user(current_setting('t.rdruid')::uuid);
select public.block_household(current_setting('t.ownhh'));
select t.ok(public.find_intimate_space_for_reader(current_setting('t.owner'),current_setting('t.reader'),'cherishly') is null,
  'blocking immediately stops new access and discovery');
select t.as_user(current_setting('t.ownuid')::uuid);
select set_config('t.retire',public.suspend_intimate_space_settings(current_setting('t.ownuid')::uuid)::text,true);
select public.clear_intimate_space_settings(current_setting('t.ownuid')::uuid,current_setting('t.retire')::uuid,
  current_setting('t.owner'),array[t.native_space(current_setting('t.owner'),'e')]);
select t.ok(public.delete_my_account() ->> 'ok' = 'true', 'completed native retirement permits account deletion');


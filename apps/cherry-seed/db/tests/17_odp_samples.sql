-- The ten fictional sample profiles (SPEC.md §13): real owner-held Space records on an exact
-- server-side allowlist, readable by everyone, able to receive nothing. And the twelve scripted
-- Supabase-only examples, retired from Browse with their rows and their chats intact.

-- ---------------------------------------------------------------------------------------------
-- the old examples are off Browse and stay off
--
-- Both kinds of profile carry households.example: the twelve retired scripted ones and the ten
-- fictional samples, which are marked fictional too (they are no one). What tells them apart is
-- the allowlist: a sample is on public.odp_sample_sources, a scripted example never is. So these
-- two assertions ask about the scripted ones only, by exactly the predicate the migration's own
-- one-time switch-off and `odp-samples.mjs status` use. Against production, where the ten samples
-- are registered and live, a plain `h.example and status = 'on'` would count them as scripted
-- examples still on Browse.

create function t.scripted_examples_on_browse() returns bigint
language sql stable as $$
  select count(*) from public.lights l
  join public.households h on h.id = l.household_id
  where h.example and l.status = 'on'
    and not exists (select 1 from public.odp_sample_sources s where s.household_id = h.id)
$$;

select t.ok(t.scripted_examples_on_browse() = 0, 'no scripted example listing is on Browse');
select private.refresh_examples();
select private.seed_examples();
select t.ok(t.scripted_examples_on_browse() = 0,
            'the hourly refresh cannot bring a scripted example back');

-- ---------------------------------------------------------------------------------------------
-- the allowlist: exactly ten, each ordinal bound to one did:web identity

-- A sample already registered in production keeps the record key of its own Space listing, and
-- register_odp_sample refuses a second key for the same profile. So the test asks for the key
-- that is already there and makes one up only for a sample that is not registered yet.
create function t.sample_rkey(ordinal integer) returns text
language sql stable as $$
  select coalesce((select regexp_replace(x.listing_uri, '^.*/', '')
                   from public.odp_profile_links x
                   where x.household_id = 'hh_odp_sample_' || lpad(ordinal::text, 2, '0')),
                  '3lzsample' || chr(96 + ordinal) || 'aaa')
$$;

do $$ begin
  for i in 1..10 loop
    perform public.register_odp_sample(i, t.sample_rkey(i));
  end loop;
end $$;

select t.ok((select count(*) from public.odp_sample_sources) = 10, 'ten samples are registered');
select t.ok((select count(*) from public.odp_sample_sources s
             where s.did = 'did:web:demo-' || lpad(s.ordinal::text, 2, '0') || '.pds.opendatingprotocol.com') = 10,
            'each one is demo-01 to demo-10 at pds.opendatingprotocol.com');
select t.ok((select count(*) from public.odp_profile_links x
             join public.odp_sample_sources s on s.household_id = x.household_id
             where x.profile_uri = 'at://did:plc:d3dxmnets3bsqzyrkuja6alw/space/com.opendatingprotocol.datingSpace/main/'
                 || s.did || '/com.opendatingprotocol.profile/self'
               and x.listing_uri like 'at://did:plc:d3dxmnets3bsqzyrkuja6alw/space/com.opendatingprotocol.datingSpace/main/'
                 || s.did || '/com.opendatingprotocol.listing/%') = 10,
            'with the normal canonical Space profile and listing URIs');
select t.ok((select count(*) from public.households h
             join public.odp_sample_sources s on s.household_id = h.id
             where h.example and not h.verified and h.example_reply is null) = 10,
            'marked fictional, never verified, and with no scripted reply');

select public.register_odp_sample(1, t.sample_rkey(1));
select t.ok((select count(*) from public.odp_sample_sources) = 10, 'registering again changes nothing');
select t.refused($q$select public.register_odp_sample(11, '3lzsamplekaaa')$q$,
                 'ordinal from 1 to 10', 'an eleventh sample is refused');
select t.refused($q$select public.register_odp_sample(0, '3lzsampleaaaa')$q$,
                 'ordinal from 1 to 10', 'and so is a zeroth');
select t.refused($q$select public.register_odp_sample(1, 'not a record key')$q$,
                 'record key of its Space listing', 'a made-up listing key is refused');
select t.refused($q$select public.register_odp_sample(1, '3lzsampleaaaa', 'at://did:plc:aaa/space/com.example.other/main')$q$,
                 'canonical dating Space', 'a listing in another Space is refused');
select t.refused($q$update public.odp_sample_sources set did = 'did:web:someone.example.com' where ordinal = 3$q$,
                 null, 'the allowlist binds each ordinal to exactly one identity');

-- ---------------------------------------------------------------------------------------------
-- nothing shows until the Edge projector has read the owner-held Space record

-- In production the projector has already read all ten, so to test the step the test puts them
-- back where register_odp_sample leaves them: link inactive, listing off. (In this transaction
-- only; it is rolled back.)
update public.odp_profile_links set active = false
  where household_id ~ '^hh_odp_sample_[0-9]{2}$';
update public.lights set status = 'off' where household_id ~ '^hh_odp_sample_[0-9]{2}$';

select t.ok(not private.is_live(l), 'a registered sample is hidden until its Space source reads')
from public.lights l where l.id = 'li_odp_sample_01';
select t.ok(private.odp_sample_ids() = '[]'::jsonb, 'and it is not named as a sample');

-- what supabase/functions/odp-bind writes after reading the profile, its roster and the listing
update public.households set display_name = 'Fictional ' || right(id, 2), about = 'Made up for Cherishly.',
  picture = '', picture_kind = 'none', verified = false
  where id ~ '^hh_odp_sample_[0-9]{2}$';
update public.people set name = 'Sample ' || right(household_id, 2), age = 29,
  genders = array['Woman']::text[]
  where household_id ~ '^hh_odp_sample_[0-9]{2}$';
update public.lights set headline = 'A fictional sample profile', note = 'Made up for Cherishly.',
  meet = array['Man']::text[], open_to = array['dating']::text[], places = array['vrchat']::text[],
  status = 'on', last_confirmed_at = now()
  where household_id ~ '^hh_odp_sample_[0-9]{2}$';
update public.odp_profile_links set active = true, last_seen_at = now()
  where household_id ~ '^hh_odp_sample_[0-9]{2}$';
-- sample 10 is written so it fits the member below, which is how a like can reach the insert at all
update public.people set genders = array['Man']::text[] where household_id = 'hh_odp_sample_10';
update public.lights set meet = array['Woman']::text[] where household_id = 'hh_odp_sample_10';

select t.ok(jsonb_array_length(private.odp_sample_ids()) = 10, 'all ten read as samples');
select t.ok(private.odp_sample_ids() -> 0 = '"hh_odp_sample_01"'::jsonb
            and private.odp_sample_ids() -> 9 = '"hh_odp_sample_10"'::jsonb,
            'in the operator''s order');
select t.ok(private.is_live(l), 'a projected sample is live')
from public.lights l where l.id = 'li_odp_sample_01';

-- ---------------------------------------------------------------------------------------------
-- a visitor sees the samples, and only the samples

select t.as_anon();
set local role anon;
select t.ok((select count(*) from public.households) = 10, 'a visitor reads the ten samples');
select t.ok(not exists (select 1 from public.households where id = 'hh_kit'),
            'and none of the retired scripted examples');
select t.ok(jsonb_array_length(public.street_view() -> 'odp_sample_ids') = 10,
            'street_view names which profiles are samples');
select t.ok((select count(*) from jsonb_array_elements(public.street_view() -> 'state' -> 'lights')) = 10,
            'ten listings in Browse, nothing else');
select t.ok(not exists (select 1 from jsonb_array_elements(public.street_view() -> 'state' -> 'households') h
                        where (h ->> 'verified')::boolean),
            'no sample claims to be verified');
select t.ok(not exists (select 1 from jsonb_array_elements(public.street_view() -> 'state' -> 'households') h
                        where coalesce(h ->> 'picture', '') <> ''),
            'and Cherishly holds no picture of its own for one');
select t.ok((select count(*) from jsonb_array_elements(public.street_view() -> 'state' -> 'lights') l
             where l -> 'when' ->> 'kind' = 'now') = 0, 'none of them says it is on now');
select t.refused($q$select public.send_knock('li_odp_sample_10', 'Your sample profile sounds like a lovely evening, hello!')$q$,
                 null, 'a signed-out visitor cannot like anything, a sample included');
reset role;

-- ---------------------------------------------------------------------------------------------
-- a real member sees them beside her matches, and cannot like one either

select t.user('00000000-0000-4000-8000-0000000000f1', 'fay@test.invalid', 'Fay', 30);
select t.as_user('00000000-0000-4000-8000-0000000000f1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.light(array['Man'], array['dating'], array['vrchat'], 'Fay in VR'));
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction
set local role authenticated;
select t.ok(jsonb_array_length(public.street_view() -> 'odp_sample_ids') = 10,
            'a member is told which profiles are samples too');
select t.ok(exists (select 1 from jsonb_array_elements(public.street_view() -> 'state' -> 'lights') l
                    where l ->> 'id' = 'li_odp_sample_01'),
            'and a sample that does not fit her at all is still in Browse');
select t.refused($q$select public.send_knock('li_odp_sample_10', 'Your sample profile sounds like a lovely evening, hello!')$q$,
                 'cannot receive likes',
                 'a like that passes every other rule is still refused by the sample itself');
select t.ok(not exists (select 1 from public.knocks), 'so no like to a sample is ever recorded');
reset role;

-- forged rows, past every function: the database itself refuses them
select t.refused($q$insert into public.knocks (id, light_id, from_household_id, to_household_id, reason, sent_via)
                   values ('kn_t_sample', 'li_odp_sample_01', 'hh_odp_sample_02', 'hh_odp_sample_01',
                           'Twenty characters at the very least here.', 'person')$q$,
                 'cannot receive likes', 'a forged like row to a sample is refused');
select t.refused($q$insert into public.conversations (id, household_a, household_b)
                   values ('c_t_sample', 'hh_odp_sample_01', 'hh_odp_sample_02')$q$,
                 'cannot hold a chat', 'a forged chat with a sample is refused');
select t.refused($q$insert into public.messages (id, conversation_id, household_id, via, body)
                   values ('m_t_sample', 'c_t_nothing', 'hh_odp_sample_01', 'person', 'Hello?')$q$,
                 'cannot receive messages', 'a forged message to a sample is refused');

-- ---------------------------------------------------------------------------------------------
-- purge: pulled from the allowlist, unreadable at the source, or pointed at another identity

select public.retire_odp_sample(5);
select t.ok((select count(*) from public.odp_sample_sources) = 9, 'a pulled sample leaves the allowlist');
select t.ok(jsonb_array_length(private.odp_sample_ids()) = 9, 'and is no longer named as one');
select t.ok(not private.is_live(l) and l.status = 'off' and l.headline = 'Removed profile'
            and l.note = '' and cardinality(l.open_to) = 0,
            'pulling it purges the copied listing')
from public.lights l where l.id = 'li_odp_sample_05';
select t.ok(h.display_name = 'Removed profile' and h.about = '' and h.picture = '',
            'and the copied profile view')
from public.households h where h.id = 'hh_odp_sample_05';
select t.ok(exists (select 1 from public.lights where id = 'li_odp_sample_05')
            and exists (select 1 from public.households where id = 'hh_odp_sample_05'),
            'while the stable ids stay, as for a departed member');
select t.refused($q$select public.retire_odp_sample(5)$q$, 'No fictional sample',
                 'pulling it twice is refused');

select public.inactivate_odp_profile('hh_odp_sample_06');
select t.ok(jsonb_array_length(private.odp_sample_ids()) = 8,
            'a sample whose Space source stops reading is hidden, like a member''s');
update public.households set display_name = 'Fictional 06 again', about = 'Read again from its Space.'
  where id = 'hh_odp_sample_06';
update public.lights set headline = 'A fictional sample profile', meet = array['Man']::text[],
  open_to = array['dating']::text[], places = array['vrchat']::text[], status = 'on'
  where id = 'li_odp_sample_06';
update public.odp_profile_links set active = true where household_id = 'hh_odp_sample_06';
select t.ok(jsonb_array_length(private.odp_sample_ids()) = 9,
            'and a fresh read of the same Space source brings it back');

update public.odp_profile_links set
  did = 'did:web:someone.example.com',
  profile_uri = 'at://did:plc:d3dxmnets3bsqzyrkuja6alw/space/com.opendatingprotocol.datingSpace/main/did:web:someone.example.com/com.opendatingprotocol.profile/self',
  listing_uri = 'at://did:plc:d3dxmnets3bsqzyrkuja6alw/space/com.opendatingprotocol.datingSpace/main/did:web:someone.example.com/com.opendatingprotocol.listing/3lzsamplegaaa'
  where household_id = 'hh_odp_sample_07';
select t.ok(jsonb_array_length(private.odp_sample_ids()) = 8,
            'a link pointed at another identity is not that sample any more');
select t.ok(not private.is_live(l), 'so its listing leaves Browse at once')
from public.lights l where l.id = 'li_odp_sample_07';

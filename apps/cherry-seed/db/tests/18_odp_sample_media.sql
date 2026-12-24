-- The index of what each fictional sample's own Space record says its gallery holds, and the one
-- thing that matters about it: it exists only for a sample that is live on the allowlist, and it
-- leaves the moment that stops being true. No picture and no video is ever stored here.

-- The samples, as the release importer and then the Edge projector leave them (this transaction
-- only; it is rolled back). The same helper as 17_odp_samples.sql: a sample already registered in
-- production keeps the record key of its own Space listing.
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
update public.odp_profile_links set active = true, last_seen_at = now()
  where household_id ~ '^hh_odp_sample_[0-9]{2}$';

-- ---------------------------------------------------------------------------------------------
-- what the projector writes after reading one sample's Space profile

select public.set_odp_sample_media('hh_odp_sample_03', $j$[
  {"kind": "image", "position": 0, "picture_kind": "avatar", "alt": "Sam's avatar"},
  {"kind": "image", "position": 1, "picture_kind": "photo", "alt": "Sam on a balcony"},
  {"kind": "video", "position": 0, "alt": "Sam saying hello", "duration_ms": 8200}
]$j$::jsonb);
select t.ok((select count(*) from public.odp_sample_media where household_id = 'hh_odp_sample_03') = 3,
            'the index holds what that record declares');
select t.ok((select picture_kind from public.odp_sample_media
             where household_id = 'hh_odp_sample_03' and kind = 'image' and position = 0) = 'avatar',
            'with the kind of each picture');
select t.ok((select duration_ms from public.odp_sample_media
             where household_id = 'hh_odp_sample_03' and kind = 'video' and position = 0) = 8200,
            'and how long each video runs');

-- A sample with no picture at all is normal, and says so by holding no rows.
select public.set_odp_sample_media('hh_odp_sample_10', '[]'::jsonb);
select t.ok((select count(*) from public.odp_sample_media where household_id = 'hh_odp_sample_10') = 0,
            'a sample that keeps no picture holds no index');

-- The owner took a picture out of the Space record: the next read replaces the whole index, so
-- nothing is left telling a visitor to ask for a picture that is not there any more.
select public.set_odp_sample_media('hh_odp_sample_03', $j$[
  {"kind": "image", "position": 0, "picture_kind": "photo", "alt": "Sam on a balcony"}
]$j$::jsonb);
select t.ok((select count(*) from public.odp_sample_media where household_id = 'hh_odp_sample_03') = 1
            and not exists (select 1 from public.odp_sample_media
                            where household_id = 'hh_odp_sample_03' and kind = 'video'),
            'a fresh read replaces the index instead of adding to it');

-- ---------------------------------------------------------------------------------------------
-- only a sample on the allowlist has one of these at all

select t.user('00000000-0000-4000-8000-0000000000e1', 'eve@test.invalid', 'Eve', 31);
select t.as_user('00000000-0000-4000-8000-0000000000e1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['Man'], array['dating'], array['vrchat'], 'Eve in VR'));
reset role;

select t.refused(
  format($q$select public.set_odp_sample_media(%L, '[{"kind":"image","position":0}]'::jsonb)$q$,
         (select household_id from public.people where id = (
            select person_id from public.accounts
            where user_id = '00000000-0000-4000-8000-0000000000e1'))),
  'on the allowlist', 'a real member''s profile can never be given one');
select t.refused($q$select public.set_odp_sample_media('hh_kit', '[{"kind":"image","position":0}]'::jsonb)$q$,
                 'on the allowlist', 'nor can a retired scripted example');
select t.refused($q$select public.set_odp_sample_media('hh_nothing_at_all', '[]'::jsonb)$q$,
                 'on the allowlist', 'nor a profile that does not exist');
select t.refused($q$insert into public.odp_sample_media (household_id, kind, position)
                   values ('hh_kit', 'image', 0)$q$,
                 null, 'and a forged row past the function is refused by the table');

-- ---------------------------------------------------------------------------------------------
-- removal: the index goes when the sample does

select public.inactivate_odp_profile('hh_odp_sample_03');
select t.ok((select count(*) from public.odp_sample_media where household_id = 'hh_odp_sample_03') = 0,
            'a sample whose Space source stops reading keeps no index of its pictures');

select public.set_odp_sample_media('hh_odp_sample_04', $j$[
  {"kind": "image", "position": 0, "picture_kind": "photo", "alt": "Four"}
]$j$::jsonb);
select public.retire_odp_sample(4);
select t.ok((select count(*) from public.odp_sample_media where household_id = 'hh_odp_sample_04') = 0,
            'and a pulled sample takes its index off the server with it');
select t.ok(exists (select 1 from public.households where id = 'hh_odp_sample_04'),
            'while the stable ids stay, as for a departed member');

-- ---------------------------------------------------------------------------------------------
-- nobody but the server reads or writes it

select t.as_anon();
set local role anon;
select t.refused($q$select count(*) from public.odp_sample_media$q$, null,
                 'a visitor cannot read the index table');
select t.refused($q$select public.set_odp_sample_media('hh_odp_sample_05', '[]'::jsonb)$q$, null,
                 'and cannot write one');
reset role;
select t.as_user('00000000-0000-4000-8000-0000000000e1');
set local role authenticated;
select t.refused($q$select count(*) from public.odp_sample_media$q$, null,
                 'a signed-in member cannot read it either');
select t.refused($q$select public.set_odp_sample_media('hh_odp_sample_05', '[]'::jsonb)$q$, null,
                 'and cannot write one');
reset role;

-- ---------------------------------------------------------------------------------------------
-- the shape of a gallery, as the Lexicon bounds it

select t.refused($q$select public.set_odp_sample_media('hh_odp_sample_05',
                   '[{"kind":"video","position":0,"alt":"No length"}]'::jsonb)$q$,
                 null, 'a video with no length is refused');
select t.refused($q$select public.set_odp_sample_media('hh_odp_sample_05',
                   '[{"kind":"image","position":0,"duration_ms":4000}]'::jsonb)$q$,
                 null, 'and so is a picture that claims one');
select t.refused($q$select public.set_odp_sample_media('hh_odp_sample_05',
                   '[{"kind":"video","position":3,"duration_ms":4000}]'::jsonb)$q$,
                 null, 'a fourth video is refused');
select t.refused($q$select public.set_odp_sample_media('hh_odp_sample_05',
                   '[{"kind":"image","position":12}]'::jsonb)$q$,
                 null, 'a thirteenth picture is refused');
select t.refused($q$select public.set_odp_sample_media('hh_odp_sample_05',
                   '[{"kind":"captions","position":0}]'::jsonb)$q$,
                 null, 'and anything that is neither a picture nor a video');
select t.refused($q$select public.set_odp_sample_media('hh_odp_sample_05',
                   '[{"kind":"video","position":0,"duration_ms":30001}]'::jsonb)$q$,
                 null, 'a video longer than a short video is refused');
select t.refused($q$select public.set_odp_sample_media('hh_odp_sample_05',
                   '[{"kind":"image","position":0,"picture_kind":"painting"}]'::jsonb)$q$,
                 null, 'and a kind of picture Cherishly does not hold');
select t.refused($q$select public.set_odp_sample_media('hh_odp_sample_05', '"a picture, honestly"'::jsonb)$q$,
                 'list of pictures', 'an index that is not a list is refused');

select public.set_odp_sample_media('hh_odp_sample_05', jsonb_build_array(
  jsonb_build_object('kind', 'image', 'position', 0, 'alt', repeat('long alt text ', 40))));
select t.ok((select length(alt) from public.odp_sample_media
             where household_id = 'hh_odp_sample_05' and kind = 'image' and position = 0) = 300,
            'long alt text is cut to what the record may hold, not refused');

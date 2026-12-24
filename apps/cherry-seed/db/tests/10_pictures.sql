-- A picture of one's own: only into the household's own folder of the "pictures" bucket, and
-- only after an upload does the household show it.

select t.user('00000000-0000-4000-8000-0000000000a1', 'anna@test.invalid', 'Anna');
select t.user('00000000-0000-4000-8000-0000000000d1', 'dan@test.invalid', 'Dan');

select t.as_user('00000000-0000-4000-8000-0000000000d1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"man"},"partners":[]}',
  t.listing(array['women'], array['dating'], array['vrchat'], 'Dan in VR'));
select set_config('t.dhh', public.my_account() ->> 'household_id', false);
reset role;

select t.ok((select public and file_size_limit = 1048576 and allowed_mime_types @> array['image/webp']
             and not ('image/svg+xml' = any (allowed_mime_types)) from storage.buckets where id = 'pictures'),
            'the bucket takes images only, 1 MB at most');

select t.as_user('00000000-0000-4000-8000-0000000000a1');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.listing(array['men'], array['dating'], array['vrchat'], 'Anna in VR'));
select set_config('t.ahh', public.my_account() ->> 'household_id', false);
select t.refused($q$select public.set_picture('photo')$q$, 'no_picture', 'no picture before an upload');
select t.refused($q$insert into storage.objects (bucket_id, name, owner) values ('pictures', current_setting('t.dhh') || '/picture.webp', auth.uid())$q$,
                 'row-level security', 'nobody writes into another household''s folder');
select t.refused($q$insert into storage.objects (bucket_id, name, owner) values ('pictures', current_setting('t.ahh') || '/another.webp', auth.uid())$q$,
                 'row-level security', 'a household keeps one picture, nothing else');
insert into storage.objects (bucket_id, name, owner) values ('pictures', current_setting('t.ahh') || '/picture.webp', auth.uid());
select t.refused($q$select public.set_picture('selfie')$q$, 'bad_input', 'a picture is a photo, an avatar or a game character');
select t.ok((public.set_picture('avatar') ->> 'picture') like
            current_setting('app.storage_url') || '/object/public/pictures/' || current_setting('t.ahh') || '/picture.webp?v=%',
            'after the upload the household shows it');
select t.ok((select picture_kind from public.households where id = current_setting('t.ahh')) = 'avatar',
            'as the kind of picture it is');
select public.set_picture(p_remove => true);
select t.ok((select picture from public.households where id = current_setting('t.ahh')) = '', 'and it can be removed');
reset role;

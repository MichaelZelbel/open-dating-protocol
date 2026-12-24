-- This file belongs to a migration (0085_db_access.sql). A key with every switch off cannot read the
-- partner invites; with "post listings" it can; signed in, nothing changes.

select t.user('00000000-0000-4000-8000-000000852001', 'pat85@test.invalid', 'Pat', 30);
select t.as_user('00000000-0000-4000-8000-000000852001');
set local role authenticated;
select public.finish_wizard('{"kind":"couple","me":{"gender":"woman"},"partners":[{"name":"Rob","gender":"man","age":33}]}',
  t.listing(array['women'], array['social', 'invite_single'], array['vrchat'], 'Pat85 and Rob'));
select set_config('t.key', public.rotate_assistant_key(), false);
reset role;

-- a key reads the partner invites only with "post listings"

delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction
select t.as_anon();
set local role anon;
select t.refused($q$select public.my_invites(current_setting('t.key'))$q$, 'not_permitted',
                 'a key with every switch off cannot read the partner invites');
reset role;
select t.as_user('00000000-0000-4000-8000-000000852001');
set local role authenticated;
select public.set_mandate('{"browse":true,"post_listings":true,"send_likes":false,"answer_likes":false,"chat":false,"say_yes":false}', 10);
select t.ok(public.my_invites() -> 0 ->> 'name' = 'Rob', 'signed in, the invites are read as before');
reset role;
select t.as_anon();
set local role anon;
select t.ok(public.my_invites(current_setting('t.key')) -> 0 ->> 'token' is not null,
            'with "post listings" the key reads them');
reset role;

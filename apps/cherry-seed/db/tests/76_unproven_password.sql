-- 0116: a password from a sign-up nobody confirmed does not survive a code the owner of the address
-- asked for later. The password of one's own sign-up does.
create function t.up76(p_n text, p_sent interval, p_confirmed timestamptz default null) returns uuid language sql as $$
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data,
                          raw_app_meta_data, created_at, updated_at, confirmation_sent_at)
  values (('00000000-0000-4000-8000-0000000760' || p_n)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated',
          'authenticated', 'p' || p_n || '.76@test.invalid', extensions.crypt('chosen at sign-up', extensions.gen_salt('bf', 4)),
          p_confirmed, '{"name": "Vera", "birth_date": "1990-04-05", "consent": true, "terms": "2026-11-23"}',
          '{"provider":"email","providers":["email"]}', now() - interval '3 days', now(), now() - interval '3 days' + p_sent)
  returning id
$$;
create function t.opens76(p_id uuid) returns boolean language sql as $$
  select u.encrypted_password = extensions.crypt('chosen at sign-up', u.encrypted_password) from auth.users u where u.id = p_id
$$;

select t.up76('01', interval '2 days');
update auth.users set email_confirmed_at = now() where id = '00000000-0000-4000-8000-000000076001';
select t.ok(not t.opens76('00000000-0000-4000-8000-000000076001'), 'a code asked for later: the old password opens nothing');
select t.ok((select encrypted_password ~ '^\$2[aby]\$10\$' from auth.users where id = '00000000-0000-4000-8000-000000076001'),
            'a password nobody knows is in its place');

select t.up76('02', interval '8 seconds');
update auth.users set email_confirmed_at = now() where id = '00000000-0000-4000-8000-000000076002';
select t.ok(t.opens76('00000000-0000-4000-8000-000000076002'), 'the mail of the own sign-up, sent slowly: the password stays');

select t.up76('03', interval '2 days', now() - interval '1 day');
update auth.users set email_confirmed_at = now() where id = '00000000-0000-4000-8000-000000076003';
select t.ok(t.opens76('00000000-0000-4000-8000-000000076003'), 'a confirmed account keeps its password');

select t.up76('04', interval '2 days');
update auth.users set email_confirmed_at = now(),
  encrypted_password = extensions.crypt('new and proven', extensions.gen_salt('bf', 4))
  where id = '00000000-0000-4000-8000-000000076004';
select t.ok((select encrypted_password = extensions.crypt('new and proven', encrypted_password) from auth.users
             where id = '00000000-0000-4000-8000-000000076004'), 'a password set together with the proof stays');

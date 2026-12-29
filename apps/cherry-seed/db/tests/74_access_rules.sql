-- 0116: the rules of access that hold for every table and every function, whatever a later migration adds.
-- Each one names what breaks it. The state looked at is the one after all migrations.

-- every table has row level security on (a table without it is open to whoever is granted it later)
do $$
declare
  v text;
begin
  select string_agg(c.oid::regclass::text, ', ' order by c.oid::regclass::text) into v
  from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'private') and c.relkind in ('r', 'p') and not c.relrowsecurity;
  if v is not null then
    raise exception 'FAIL: tables without row level security (alter table ... enable row level security): %', v;
  end if;
end
$$;

-- nothing in private is granted to the browser's roles: no table, view or sequence, and no single column
do $$
declare
  v text;
begin
  select string_agg(distinct g.what, ', ') into v
  from (
    select c.relname || ' ' || a.privilege_type || ' to ' || coalesce(r.rolname, 'public') as what
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace,
         lateral pg_catalog.aclexplode(c.relacl) a left join pg_catalog.pg_roles r on r.oid = a.grantee
    where n.nspname = 'private' and (a.grantee = 0 or r.rolname in ('anon', 'authenticated'))
    union all
    select c.relname || '.' || t.attname || ' ' || a.privilege_type || ' to ' || coalesce(r.rolname, 'public')
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
         join pg_catalog.pg_attribute t on t.attrelid = c.oid,
         lateral pg_catalog.aclexplode(t.attacl) a left join pg_catalog.pg_roles r on r.oid = a.grantee
    where n.nspname = 'private' and (a.grantee = 0 or r.rolname in ('anon', 'authenticated'))
  ) g;
  if v is not null then raise exception 'FAIL: granted to the browser in schema private: %', v; end if;
end
$$;

-- the tables with rows that other members can see are read by named columns, never as a whole, so a column
-- added later is closed until somebody opens it; and the columns are the ones the app's own answers show.
-- (accounts, invites, mandates, activity and blocks show a person their own rows only.)
do $$
declare
  t record;
  r text;
  v text;
begin
  for t in select * from (values
    ('households', array['id', 'kind', 'display_name', 'home_base', 'about', 'picture', 'picture_kind',
                         'verified', 'last_active', 'example']),
    ('listings', array['id', 'household_id', 'meet', 'couple_mix', 'open_to', 'places', 'city', 'radius_km',
                       'other_vr', 'game', 'headline', 'note', 'boundaries', 'timing', 'status', 'written_by',
                       'posted_via', 'created_at', 'last_confirmed_at']),
    ('likes', array['id', 'listing_id', 'from_household_id', 'to_household_id', 'reason', 'sent_via', 'sent_by',
                    'created_at', 'status', 'answered_by', 'answered_via', 'answered_at', 'kind', 'answered_as']),
    ('people', array['id', 'household_id', 'position', 'name', 'age', 'pronouns', 'orientation', 'boundaries',
                     'interests', 'joined', 'verified', 'genders', 'tags']),
    ('conversations', array['id', 'household_a', 'household_b', 'like_id', 'created_at', 'kind']),
    ('messages', array['id', 'seq', 'conversation_id', 'household_id', 'person_id', 'via', 'body',
                       'created_at', 'like_id'])
  ) x (name, shown)
  loop
    foreach r in array array['anon', 'authenticated'] loop
      if has_table_privilege(r, 'public.' || t.name, 'select') then
        raise exception 'FAIL: % reads the whole table public.%', r, t.name;
      end if;
      select string_agg(a.attname, ', ' order by a.attnum) into v
      from pg_catalog.pg_attribute a
      where a.attrelid = ('public.' || t.name)::regclass and a.attnum > 0 and not a.attisdropped
        and has_column_privilege(r, a.attrelid, a.attnum, 'select') and not a.attname = any (t.shown);
      if v is not null then raise exception 'FAIL: % reads public.%: %', r, t.name, v; end if;
    end loop;
  end loop;
end
$$;

-- a function that runs with its owner's rights says where its names come from
do $$
declare
  v text;
begin
  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text) into v
  from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private') and p.prosecdef
    and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) s where s like 'search\_path=%');
  if v is not null then
    raise exception 'FAIL: security definer without a fixed search_path (set search_path = ''''): %', v;
  end if;
end
$$;

-- a function in schema private is a part of another one, and no browser role may call it. A new function is
-- open to everybody until its migration says otherwise: revoke all on function ... from public, anon,
-- authenticated. The exceptions, each with its reason:
do $$
declare
  v text;
begin
  select string_agg(r || ': ' || p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text, r) into v
  from unnest(array['anon', 'authenticated']) r,
       pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'private' and has_function_privilege(r, p.oid, 'execute')
    and not exists (
      select 1 from (values
        -- a row policy runs with the reader's own rights, so the reader must be allowed the functions in it
        ('anon', 'my_person', 'who is asking: households, people, listings'),
        ('anon', 'sees_household', 'households, people'),
        ('anon', 'sees_listing', 'listings'),
        ('authenticated', 'my_person', 'who is asking: households, people, listings, mandates'),
        ('authenticated', 'sees_household', 'households, people'),
        ('authenticated', 'sees_listing', 'listings'),
        ('authenticated', 'my_household', 'activity, invites, likes, conversations, blocks, the pictures'),
        ('authenticated', 'blocked_between', 'likes, conversations'),
        -- no policy uses this one any more; the helpers of 65_earlier_chats.sql and 66_leave_or_delete.sql
        -- call it as a signed-in person. It only answers which profile a person belongs to.
        ('authenticated', 'household_of', 'two tests')
      ) x (role, name, reason) where x.role = r and x.name = p.proname);
  if v is not null then raise exception 'FAIL: a browser role may call a function in schema private: %', v; end if;
end
$$;

-- the private tables that got row level security in 0116 have no policy: they stay open to the functions
-- that use them, which run as the tables' owner (the profile homes: 23_odp_independent_homes.sql)
select t.user('00000000-0000-4000-8000-000000074a01', 'ana.74@test.invalid', 'Ana', 29);
select t.as_user('00000000-0000-4000-8000-000000074a01');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Woman"]},"partners":[]}',
  t.listing(array['men'], array['friendship'], array['vrchat'], 'Ana74 in VR'));
select set_config('t.key', public.rotate_assistant_key(), false);
reset role;
select set_config('t.hh', household_id, false) from public.listings where headline = 'Ana74 in VR';
insert into private.odp_departed_members (household_id, member_key) values (current_setting('t.hh'), 'member74');
set local role service_role;
select public.advance_odp_sync_cursor(public.odp_sync_cursor() + 74);
select set_config('t.cursor', public.odp_sync_cursor()::text, false);
select set_config('t.left', public.odp_departed_keys(current_setting('t.hh'))::text, false);
select public.finish_assistant_home_operation((j ->> 'user_id')::uuid, j ->> 'person_id', 'create-profile', 'succeeded')
  from public.prepare_assistant_home_operation(current_setting('t.key'), 'create-profile') j;
reset role;
select t.ok(current_setting('t.cursor')::bigint >= 74, 'the server still writes and reads its place in the profile feed');
select t.ok(current_setting('t.left') = '{member74}', 'and still asks who left a profile');
select t.ok((select string_agg(outcome, ' ' order by id) from private.assistant_home_audit
             where user_id = '00000000-0000-4000-8000-000000074a01') = 'started succeeded',
            'what an assistant did at the profile home is still written down');

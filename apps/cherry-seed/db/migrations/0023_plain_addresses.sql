-- Links in emails follow the renamed web addresses: /knocks -> /likes, /home -> /account.
-- The functions are read back from the database and rewritten with only the address changed.
do $$
declare
  r record;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'private' and p.proname = 'on_knock_insert'
             and p.prosrc like '%''/knocks''%' loop
    execute replace(pg_get_functiondef(r.oid), '''/knocks''', '''/likes''');
  end loop;
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'private' and p.proname = 'notify_household'
             and p.prosrc like '%cherishly.love/home%' loop
    execute replace(pg_get_functiondef(r.oid), 'cherishly.love/home', 'cherishly.love/account');
  end loop;
end
$$;

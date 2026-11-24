-- Wording: the example profiles' hello says "Browse", not "the street". The function that writes it
-- is read back from the database and rewritten with the one phrase changed.
do $$
declare
  r record;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'private' and p.prosrc like '%so the street is never empty%' loop
    execute replace(pg_get_functiondef(r.oid), 'so the street is never empty', 'so Browse is never empty');
  end loop;
end
$$;
update public.messages set body = replace(body, 'so the street is never empty', 'so Browse is never empty')
where body like '%so the street is never empty%';

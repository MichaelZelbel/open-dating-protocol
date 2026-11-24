-- The like and match emails still spoke of knocks, lights and doors. Same words as the app now:
-- like, profile, match. Functions are read back from the database and rewritten with only these
-- phrases changed.
do $$
declare
  r record;
  def text;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'private'
             and (p.prosrc like '%knocked on your light%' or p.prosrc like '%See the knock%'
                  or p.prosrc like '%A door is open%' or p.prosrc like '%said yes to your knock%') loop
    def := pg_get_functiondef(r.oid);
    def := replace(def, ' knocked on your light "'' || coalesce(headline, '''') || ''" and said why. Open Cherishly to read it and answer.',
                        ' liked your profile and said why. Open Cherishly to read it and reply.');
    def := replace(def, ' knocked on your light', ' liked your profile');
    def := replace(def, 'Someone knocked on your light', 'Someone liked your profile');
    def := replace(def, 'See the knock', 'See the like');
    def := replace(def, 'A door is open', 'It is a match');
    def := replace(def, 'said yes to your knock', 'liked you back');
    execute def;
  end loop;
end
$$;

do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'private'
               and (p.prosrc like '%knocked on your light%' or p.prosrc like '%See the knock%'
                    or p.prosrc like '%A door is open%' or p.prosrc like '%said yes to your knock%')) then
    raise exception 'an email function still carries the old words';
  end if;
end
$$;

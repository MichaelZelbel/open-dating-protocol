-- Vendored from supabase/supabase docker/volumes/db/jwt.sql at commit 4466cc4e456aabd487699e0873b415f7a076478f (Apache-2.0).
-- Unmodified; bump it with the procedure in the README.
\set jwt_secret `echo "$JWT_SECRET"`
\set jwt_exp `echo "$JWT_EXP"`

ALTER DATABASE postgres SET "app.settings.jwt_secret" TO :'jwt_secret';
ALTER DATABASE postgres SET "app.settings.jwt_exp" TO :'jwt_exp';

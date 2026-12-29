-- The proof that a dating account is somebody's is used by one login: the same one may send it again.
grant usage on schema t to service_role;
select t.user('00000000-0000-4000-8000-000000820001', 'mia@proof.test.invalid', 'Mia');
select t.user('00000000-0000-4000-8000-000000820002', 'noa@proof.test.invalid', 'Noa');

create function t.uses(n integer, word text, lives interval default '1 minute') returns boolean language sql as $$
  select public.use_account_proof(('00000000-0000-4000-8000-00000082000' || n)::uuid, encode(sha256(convert_to(word, 'UTF8')), 'hex'), now() + lives)
$$;
grant execute on all functions in schema t to service_role;

set local role service_role;
select t.ok(t.uses(1, 'first'), 'a proof is good for the login that brings it');
select t.ok(t.uses(1, 'first'), 'and for the same login once more');
select t.ok(not t.uses(2, 'first'), 'but for no other');
select t.ok(not t.uses(2, 'first') and t.uses(1, 'first'), 'however often they try');
select t.ok(t.uses(2, 'second'), 'another proof is good for them');
reset role;

-- what ran out goes with the next use, some minutes later: two clocks are never quite the same
update private.used_account_proofs set expires_at = now() - interval '5 minutes' where user_id = '00000000-0000-4000-8000-000000820001';
set local role service_role;
select t.ok(not t.uses(2, 'first'), 'one that has just run out is still remembered');
reset role;
update private.used_account_proofs set expires_at = now() - interval '20 minutes' where user_id = '00000000-0000-4000-8000-000000820001';
set local role service_role;
select t.ok(t.uses(2, 'third'), 'a later use clears up');
reset role;
select t.ok((select count(*) from private.used_account_proofs where user_id = '00000000-0000-4000-8000-000000820001') = 0
  and (select count(*) from private.used_account_proofs where user_id = '00000000-0000-4000-8000-000000820002') = 2, 'and leaves those that still count');

-- a login that goes takes its lines with it
delete from auth.users where id = '00000000-0000-4000-8000-000000820002';
select t.ok((select count(*) from private.used_account_proofs where user_id = '00000000-0000-4000-8000-000000820002') = 0, 'nothing of a deleted login stays');

select t.ok(not has_function_privilege(r, 'public.use_account_proof(uuid,text,timestamptz)', 'execute'), r || ' cannot note a proof')
from unnest(array['anon', 'authenticated']) r;
select t.ok(not has_table_privilege(r, 'private.used_account_proofs', 'select, insert, update, delete'), r || ' cannot reach the list')
from unnest(array['anon', 'authenticated', 'service_role']) r;

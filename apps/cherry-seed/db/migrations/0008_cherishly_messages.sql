-- The site is called Cherishly since 2026-11-13. Three messages a person can see still said
-- Porchlight. Only those strings change: both functions are otherwise exactly as in 0003 and 0007.
-- (The advisory lock key 'porchlight:knock:' in 0007 is internal and stays.)

create or replace function private.on_auth_user_created() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}');
  n text := left(private.trim(m ->> 'name'), 41);
  ag integer;
begin
  begin
    ag := (m ->> 'age')::integer;
  exception when others then
    ag := null;
  end;
  if n = '' or char_length(n) > 40 then
    raise exception 'Tell us your first name (at most 40 characters).';
  end if;
  if ag is null or ag < 18 then raise exception 'Cherishly is for adults: you need to be 18 or older.'; end if;
  if ag > 120 then raise exception 'Check your age.'; end if;
  if coalesce(m ->> 'adult', '') <> 'true' then raise exception 'Confirm that you are 18 or older.'; end if;
  if coalesce(m ->> 'consent', '') <> 'true' then
    raise exception 'Cherishly needs your consent to store what you share about your sex life and orientation.';
  end if;
  insert into public.accounts (user_id, person_id, name, age, adult_confirmed_at, consent_at)
  values (new.id, private.uid('p'), n, ag, now(), now());
  return new;
end
$$;

create or replace function public.verify_person() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a private.actor := private.actor(null);
begin
  perform private.mine(a.person_id);
  perform private.fail('not_available',
    'Verification needs a real identity check, which Cherishly does not have yet. Until then nobody can mark themselves verified.');
  return null;
end
$$;

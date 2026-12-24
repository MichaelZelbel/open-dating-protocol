-- Small honest fixes (0.3.0, found lists 143 and 127).
-- 1. Every assistant switch starts off for a new account, as the Account page says: "My assistant may
--    say yes to a like" (`mandates.say_yes`) defaulted to on. Only the column's default changes, so
--    no existing row is touched and an existing account keeps its choice. An account with no row
--    yet has never allowed anything (`require_may` refuses it), so it now reads as off too.
--    mandate_of is 0056's body with that one word changed.
-- 2. Finishing sign-up (`finish_sign_up`) without a terms version is refused, so a finished account
--    always records which terms it accepted. The body is 0051's with that refusal. The sign-up
--    form's own path (the auth trigger) still takes the version from the form's metadata, which the
--    app always sends.

alter table public.mandates alter column say_yes set default false;

create or replace function private.mandate_of(person text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'person_id', coalesce(person, ''),
    'may', jsonb_build_object(
      'browse', coalesce(m.browse, false), 'post_listings', coalesce(m.post_listings, false),
      'send_likes', coalesce(m.send_likes, false),
      'answer_likes', coalesce(m.answer_likes, false), 'chat', coalesce(m.chat, false),
      'say_yes', coalesce(m.say_yes, false)),
    'likes_per_day', private.daily_limit(person),
    'limit_fixed', private.ext_daily_limit(person) is not null)
  from (select 1) as one left join public.mandates m on m.person_id = person
$function$
;

create or replace function public.finish_sign_up(
  p_name text, p_age integer, p_adult boolean, p_consent boolean, p_terms text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.accounts;
  n text := left(private.trim(p_name), 41);
  tv text := nullif(left(private.trim(p_terms), 20), '');
  problem text;
begin
  if auth.uid() is null then
    perform private.fail('not_signed_in', 'Sign in first. Your session may have ended.');
  end if;
  select * into a from public.accounts where user_id = auth.uid() for update;
  if a.user_id is null then
    perform private.fail('not_signed_in', 'Sign in first. Your session may have ended.');
  end if;
  if a.finished_at is not null then return jsonb_build_object('ok', true); end if;
  problem := private.sign_up_problem(n, p_age, p_adult, p_consent);
  if problem is not null then perform private.fail('bad_input', problem); end if;
  -- an account never finishes without a record of which terms it accepted
  if tv is null or tv !~ '^\d{4}-\d{2}-\d{2}$' then
    perform private.fail('bad_input', 'Accept the terms of use to finish signing up.');
  end if;
  update public.accounts
  set name = n, age = p_age, adult_confirmed_at = now(), consent_at = now(),
      terms_accepted_at = now(), terms_version = tv,
      finished_at = now()
  where user_id = a.user_id;
  return jsonb_build_object('ok', true);
end
$$;

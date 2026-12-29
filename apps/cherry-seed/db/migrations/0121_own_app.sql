-- Which app is this? A copy of the app has a name, an address, a support address and an id of its own
-- (ODP_APP_ID, the id it has at every home). Its database knew none of them:
--   - the rules for intimate tags compared with the word 'cherishly', so in a copy nobody could save a tag
--     ("Choose from the apps allowed to read your profile."), and an app registered as "cherishly" at the
--     same home would have been taken for the copy itself;
--   - refusals and mails named Cherishly and its support address, and links in mails led to its site;
--   - mails need Cherishly's mail service, so on any other server a member's report reached nobody.
--
-- A copy's start script calls set_own_app once per start. Cherishly sets nothing, and without the
-- settings every function here answers as before. 'cherishly-only' stays the stored word for "only the
-- app I use"; the server translates it.

create function private.own_app_id() returns text
language sql stable set search_path = '' as $$
  select coalesce(private.app_setting_text('app_id'), 'cherishly')
$$;
revoke all on function private.own_app_id() from public, anon, authenticated;

-- p_app: {"id", "name", "site_url", "support_email" (or null), "mail_outbox" (true or false)}.
-- mail_outbox keeps mails in private.mail_outbox for the server's own mail job (below).
create function public.set_own_app(p_app jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  outbox boolean := coalesce(p_app -> 'mail_outbox' = 'true'::jsonb, false);
  name text := left(private.trim(p_app ->> 'name'), 60);
  support text := nullif(p_app ->> 'support_email', '');
begin
  if coalesce(p_app ->> 'id', '') !~ '^[a-z][a-z0-9-]{1,40}$' then
    perform private.fail('bad_input', 'The app''s id is a lowercase word of 2 to 41 letters, digits or dashes.');
  end if;
  if coalesce(name, '') = '' or name ~ '[[:cntrl:]]' then
    perform private.fail('bad_input', 'The app''s name is one line of text.');
  end if;
  if coalesce(p_app ->> 'site_url', '') !~ '^https?://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$' then
    perform private.fail('bad_input', 'The app''s address looks like https://dates.example.org, with nothing after the name.');
  end if;
  if support is not null and support !~ '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' then
    perform private.fail('bad_input', 'The support address is an email address.');
  end if;
  if outbox and support is null then
    perform private.fail('bad_input', 'Mails need a support address, because reports from members go there.');
  end if;
  delete from private.app_settings where key in ('app_id', 'app_name', 'site_url', 'support_email', 'mail_outbox');
  insert into private.app_settings (key, value)
  select v.key, v.value from (values
    ('app_id', p_app -> 'id'), ('app_name', to_jsonb(name)), ('site_url', p_app -> 'site_url'),
    ('support_email', to_jsonb(support)), ('mail_outbox', to_jsonb(outbox))) v(key, value)
  where v.value is not null and jsonb_typeof(v.value) <> 'null';
end
$$;
revoke all on function public.set_own_app(jsonb) from public, anon, authenticated;
grant execute on function public.set_own_app(jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 1. the words a member reads

-- 0046, now with the site's address, and with plain words in a copy that has no support address.
create or replace function private.brand(t text, as_html boolean default false) returns text
language sql stable set search_path = '' as $$
  select replace(replace(replace(t,
    'support@cherishly.love', coalesce(private.app_setting_text('support_email'),
      case when private.own_app_id() = 'cherishly' then 'support@cherishly.love' else 'the operator of this site' end)),
    'https://cherishly.love', coalesce(private.app_setting_text('site_url'), 'https://cherishly.love')),
    'Cherishly', case when private.app_setting_text('app_name') is null then 'Cherishly'
                      when as_html then private.html(private.app_setting_text('app_name'))
                      else private.app_setting_text('app_name') end)
$$;

-- 0002: every refusal names this app. It runs as its owner because only the owner reads the settings.
create or replace function private.fail(code text, msg text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  raise exception using errcode = 'P0001', message = private.brand(msg), hint = code;
end
$$;

-- 0051 and 0088: the same sentences, with this app's name. Reading a setting makes them stable.
create or replace function private.sign_up_problem(p_name text, p_age integer, p_adult boolean, p_consent boolean)
returns text
language sql stable set search_path = '' as $$
  select private.brand(case
    when p_name is null or p_name = '' or char_length(p_name) > 40
      then 'Tell us your first name (at most 40 characters).'
    when p_age is null or p_age < 18 then 'Cherishly is for adults: you need to be 18 or older.'
    when p_age > 120 then 'Check your age.'
    when not coalesce(p_adult, false) then 'Confirm that you are 18 or older.'
    when not coalesce(p_consent, false)
      then 'Cherishly needs your consent to store what you share about your sex life and orientation.'
  end)
$$;

create or replace function private.birth_date_problem(p_birth date) returns text
language sql stable set search_path = '' as $$
  select private.brand(case
    when p_birth is null then 'Enter your date of birth.'
    when p_birth > (now() at time zone 'Pacific/Kiritimati')::date
      or private.age_on(p_birth, current_date) > 120 then 'Check your date of birth.'
    when private.age_on(p_birth, (now() at time zone 'Pacific/Kiritimati')::date) < 18
      then 'Sorry, Cherishly is only for adults.'
  end)
$$;

-- 0108: the note left on a like when its writer leaves. The function is long and only this sentence
-- changes, so it is changed in place, as in 0023.
do $$
declare
  old constant text := $q$'Written by someone who has left Cherishly.'$q$;
  def text := pg_get_functiondef('private.remove_person(text)'::regprocedure);
begin
  if position(old in def) = 0 then raise exception 'private.remove_person has other words than expected'; end if;
  execute replace(def, old, 'private.brand(' || old || ')');
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. mails on a server without Cherishly's mail service

-- One row per mail that still has to go out. The server's own mail job takes them (deploy/cherry-seed in
-- the open copy) and removes each one once the mail server accepted it.
create table private.mail_outbox (
  id bigint generated always as identity primary key,
  to_address text not null,
  subject text not null,
  html text not null,
  body text not null,
  idempotency_key text unique,
  created_at timestamptz not null default now(),
  attempts integer not null default 0,
  next_try_at timestamptz not null default now(),
  last_error text
);
create index mail_outbox_due on private.mail_outbox (next_try_at);
alter table private.mail_outbox enable row level security;
revoke all on private.mail_outbox from public, anon, authenticated;

-- The mails that are due, oldest first. Each is set aside for longer after every try (2 minutes, 4, 8,
-- up to 6 hours), so a job that stops halfway loses none and a mail server that is down is not pestered.
create function private.take_mails(p_limit integer) returns setof private.mail_outbox
language sql security definer set search_path = '' as $$
  update private.mail_outbox m
  set attempts = m.attempts + 1,
      next_try_at = now() + least(interval '1 minute' * power(2, least(m.attempts + 1, 9)), interval '6 hours')
  where m.id in (select o.id from private.mail_outbox o where o.next_try_at <= now()
                 order by o.id limit p_limit for update skip locked)
  returning m.*
$$;
revoke all on function private.take_mails(integer) from public, anon, authenticated;

-- 0083, with the outbox. Without that setting it is the same function.
create or replace function private.send_email(p_to text, p_subject text, p_html text, p_text text, p_idempotency_key text)
returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  k text;
begin
  if private.ext_no_mail(p_to) then return null; end if; -- linked app
  if p_to is null or p_to = '' then return null; end if;
  if private.app_setting('mail_outbox') = 'true'::jsonb then
    insert into private.mail_outbox (to_address, subject, html, body, idempotency_key)
    values (private.brand(p_to), private.brand(p_subject), private.brand(p_html, true), private.brand(p_text),
            nullif(left(p_idempotency_key, 256), ''))
    on conflict (idempotency_key) do nothing;
    return null;
  end if;
  select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'resend_send_key';
  if k is null then return null; end if;
  return net.http_post(
    url := 'https://api.resend.com/emails',
    body := jsonb_build_object(
      'from', coalesce(private.app_setting_text('email_from'), 'Cherishly <no-reply@cherishly.love>'),
      'to', jsonb_build_array(private.brand(p_to)),
      'subject', private.brand(p_subject),
      'html', private.brand(p_html, true), 'text', private.brand(p_text)),
    headers := jsonb_build_object('Authorization', 'Bearer ' || k,
                                  'Content-Type', 'application/json')
               || case when coalesce(p_idempotency_key, '') = '' then '{}'::jsonb -- 0083
                       else jsonb_build_object('Idempotency-Key', left(p_idempotency_key, 256)) end,
    timeout_milliseconds := 10000);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. intimate tags

-- The four functions of 0035 and 0056; only the fixed word is gone.
create or replace function private.intimate_space_validation(p_user_id uuid, p_settings jsonb) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare
  choices text[];
  own constant text := private.own_app_id();
  ordinary record;
begin
  perform private.validate_intimate_tags(p_settings);
  if jsonb_typeof(p_settings -> 'appIds') is distinct from 'array' then
    perform private.fail('bad_tags', 'Choose which apps can use these tags.');
  end if;
  if jsonb_array_length(p_settings -> 'appIds') > 32
     or exists (select 1 from jsonb_array_elements(p_settings -> 'appIds') v(value)
                where jsonb_typeof(v.value) <> 'string') then
    perform private.fail('bad_tags', 'Choose approved apps from the list.');
  end if;
  choices := array(select jsonb_array_elements_text(p_settings -> 'appIds') order by 1);
  if cardinality(choices) <> (select count(distinct v.id) from unnest(choices) v(id))
     or exists (select 1 from unnest(choices) v(id) where v.id !~ '^[a-z][a-z0-9-]{0,63}$') then
    perform private.fail('bad_tags', 'Choose each approved app only once.');
  end if;
  if p_settings ->> 'visibility' = 'reciprocal' and exists (
    select 1 from unnest(choices) v(id) where v.id <> own
  ) then
    perform private.fail('bad_tags', 'Sharing before a match is available only on Cherishly.');
  end if;
  select * into ordinary from private.intimate_space_profile_apps(p_user_id);
  if exists (select 1 from unnest(choices) v(id) where v.id <> own
             and coalesce(ordinary.sharing_mode, 'cherishly-only') <> 'all'
             and (coalesce(ordinary.sharing_mode, 'cherishly-only') <> 'selected'
                  or not v.id = any(coalesce(ordinary.app_ids, '{}')))) then
    perform private.fail('bad_tags', 'Choose from the apps allowed to read your profile.');
  end if;
  return choices;
end
$$;

create or replace function public.prepare_intimate_space_settings(p_user_id uuid, p_settings jsonb default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  did text;
  source private.intimate_space_settings;
  legacy jsonb;
  tag_labels jsonb;
  pending text;
  cleanup text[];
  profile_apps jsonb;
begin
  if not private.intimate_space_adult(p_user_id) then
    perform private.fail('not_permitted', 'A confirmed adult account is required.');
  end if;
  if p_settings is not null then
    perform private.intimate_space_validation(p_user_id, p_settings);
    select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'label', c.label) order by v.position), '[]')
    into tag_labels
    from jsonb_array_elements_text(p_settings -> 'tags') with ordinality v(id, position)
    join private.profile_tag_catalogue c on c.id = v.id;
  end if;
  select m.did into did from public.odp_managed_accounts m where m.user_id = p_user_id;
  select * into source from private.intimate_space_settings i where i.user_id = p_user_id;
  if source.user_id is not null and source.owner_did is distinct from did then
    perform private.fail('source_changed', 'The saved intimate Space belongs to a different identity.');
  end if;
  if source.user_id is null then
    select jsonb_build_object('tags', i.tags, 'show', i.show, 'visibility', i.visibility,
      'appIds', array[private.own_app_id()])
    into legacy from private.person_intimate_tags i where i.user_id = p_user_id;
  end if;
  select w.pending_space_uri, w.cleanup_space_uris into pending, cleanup
  from private.intimate_space_writes w where w.user_id = p_user_id;
  select jsonb_build_object('sharing_mode', a.sharing_mode, 'app_ids', a.app_ids) into profile_apps
  from private.intimate_space_profile_apps(p_user_id) a;
  return jsonb_build_object('owner_did', did,
    'source', case when source.user_id is not null then jsonb_build_object(
      'space_uri', source.space_uri, 'record_cid', source.record_cid, 'suspended', source.suspended) end,
    'legacy', legacy, 'pending_space_uri', pending, 'cleanup_space_uris', coalesce(cleanup, '{}'),
    'tag_labels', tag_labels, 'profile_apps', coalesce(profile_apps,
      jsonb_build_object('sharing_mode', 'cherishly-only', 'app_ids', jsonb_build_array(private.own_app_id()))));
end
$$;

create or replace function private.intimate_space_party(p_did text, p_app_id text)
 RETURNS TABLE(person_id text, household_id text, space_uri text, record_cid text, show boolean, visibility text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select a.person_id, p.household_id, i.space_uri, i.record_cid, i.show, i.visibility
  from private.intimate_space_settings i
  join public.odp_managed_accounts m on m.user_id = i.user_id and m.did = i.owner_did
  join public.accounts a on a.user_id = i.user_id
  join public.people p on p.id = a.person_id and p.joined
  join public.households h on h.id = p.household_id and not h.example
  left join lateral private.intimate_space_profile_apps(i.user_id) ordinary on true
  where m.did = p_did and not i.suspended and i.has_tags and i.visibility <> 'nobody'
    and p_app_id = any(i.app_ids)
    and (p_app_id = private.own_app_id() or (i.visibility = 'matches' and (
      ordinary.sharing_mode = 'all' or (ordinary.sharing_mode = 'selected' and p_app_id = any(ordinary.app_ids)))))
    and private.intimate_space_adult(i.user_id)
    and exists (select 1 from public.listings l where l.household_id = h.id and private.is_live(l))
$function$;

create or replace function public.authorize_intimate_space_read(
  p_owner_did text, p_reader_did text, p_app_id text, p_space_uri text, p_record_cid text default null
) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.intimate_space_party(p_owner_did, p_app_id) o
    cross join private.intimate_space_party(p_reader_did, p_app_id) r
    where r.show and o.household_id <> r.household_id
      and o.space_uri = p_space_uri and (p_record_cid is null or o.record_cid = p_record_cid)
      and not private.blocked_between(o.household_id, r.household_id)
      and ((p_app_id = private.own_app_id() and o.visibility = 'reciprocal' and r.visibility = 'reciprocal'
        and private.sees_household(r.person_id, o.household_id))
        or private.intimate_space_matched(o.person_id, o.household_id, r.person_id, r.household_id))
  )
$$;

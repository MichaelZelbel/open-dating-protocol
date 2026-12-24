-- A third way in for the person themself: a key that belongs to a link between the account and a
-- chat app of the person's (Cherishly's is Telegram, migration 0076, closed). The person taps every
-- action in that app themself, so such a key acts with the person's own rights: the mandate does
-- not narrow it (that exists for an assistant acting on its own), and its actions are recorded with
-- their own door, 'telegram'. It still reaches only the functions that take p_key, so everything
-- only a person can do in a browser (signing up, signing in, the password, the assistant's key,
-- deleting the account, the mandate) stays out of its reach, exactly as for an assistant key.
--
-- Three questions, neutral here, so an open build has no such door and sends every mail as before:
--   private.ext_key_actor(p_key)       the person a link key belongs to (null: none)
--   private.ext_no_mail(p_to)          an address that must never be mailed (false: none)
--   private.ext_account_extras(user)   extra keys of my_account ('{}': none)
--
-- The functions replaced below are exactly as their latest versions (named in each) apart from the
-- lines marked "linked app".

create function private.ext_key_actor(p_key text) returns private.actor
language sql stable security definer set search_path = '' as $$
  select null::private.actor
$$;
revoke all on function private.ext_key_actor(text) from public;

create function private.ext_no_mail(p_to text) returns boolean
language sql stable security definer set search_path = '' as $$
  select false
$$;
revoke all on function private.ext_no_mail(text) from public;

create function private.ext_account_extras(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select '{}'::jsonb
$$;
revoke all on function private.ext_account_extras(uuid) from public;

-- The records may name the new door.
alter table public.activity drop constraint activity_door_check,
  add constraint activity_door_check check (door in ('person', 'assistant', 'telegram'));
alter table public.messages drop constraint messages_via_check,
  add constraint messages_via_check check (via in ('person', 'assistant', 'telegram'));
alter table public.likes drop constraint likes_answered_via_check,
  add constraint likes_answered_via_check check (answered_via in ('person', 'assistant', 'telegram'));
alter table public.likes drop constraint likes_sent_via_check,
  add constraint likes_sent_via_check check (sent_via in ('person', 'assistant', 'telegram'));
alter table public.listings drop constraint listings_posted_via_check,
  add constraint listings_posted_via_check check (posted_via in ('person', 'assistant', 'telegram'));
alter table public.blocks drop constraint blocks_via_check,
  add constraint blocks_via_check check (via in ('person', 'assistant', 'telegram'));
alter table public.reports drop constraint reports_via_check,
  add constraint reports_via_check check (via in ('person', 'assistant', 'telegram'));

-- private.actor (0056_one_vocabulary.sql)
create or replace function private.actor(p_key text)
 RETURNS private.actor
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor;
begin
  if p_key is not null and p_key <> '' then
    if char_length(p_key) > 200 then
      perform private.fail('bad_key', 'This assistant address does not work (any more). Make a new one on Your account in the app.');
    end if;
    select ac.person_id, 'assistant', ac.user_id into a
    from public.assistant_keys k join public.accounts ac on ac.user_id = k.user_id
    where k.key_hash = private.key_hash(p_key) and ac.finished_at is not null;
    if a.person_id is null then
      a := private.ext_key_actor(p_key); -- linked app
    end if;
    if a.person_id is null then
      perform private.fail('bad_key', 'This assistant address does not work (any more). Make a new one on Your account in the app.');
    end if;
    return a;
  end if;
  select ac.person_id, 'person', ac.user_id into a
  from public.accounts ac where ac.user_id = auth.uid();
  if a.person_id is null then
    perform private.fail('not_signed_in', 'Sign in first. Your session may have ended.');
  end if;
  if not exists (select 1 from public.accounts ac where ac.user_id = a.user_id and ac.finished_at is not null) then
    perform private.fail('unfinished', 'Finish signing up first.');
  end if;
  return a;
end
$function$
;

-- public.assistant_key_ok (0051_code_sign_in.sql)
create or replace function public.assistant_key_ok(p_key text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select p_key is not null and char_length(p_key) <= 200
     and (exists (select 1 from public.assistant_keys k
                  join public.accounts a on a.user_id = k.user_id
                  where k.key_hash = private.key_hash(p_key) and a.finished_at is not null)
          or (private.ext_key_actor(p_key)).person_id is not null) -- linked app
$function$
;

-- private.require_person (0003_actions.sql): any key is refused, not only an assistant's
create or replace function private.require_person(a private.actor, what text)
 RETURNS void
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
begin
  if a.door is distinct from 'person' then -- linked app
    perform private.fail('only_a_person', 'Only a person can ' || what || '. Ask your person to do it in the app.');
  end if;
end
$function$
;

-- public.assistant_view (0056_one_vocabulary.sql): a linked app's key sees what the person sees
create or replace function public.assistant_view(p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor;
  permission public.mandates;
  hh text;
  linked boolean;
  v jsonb;
begin
  if p_key is null or p_key = '' then perform private.fail('bad_key', 'No assistant key.'); end if;
  perform private.refresh_examples();
  perform private.settle();
  a := private.actor(p_key);
  hh := private.household_of(a.person_id);
  linked := a.door not in ('person', 'assistant'); -- linked app
  select * into permission from public.mandates m where m.person_id = a.person_id;
  v := private.tag_aware_view(a.person_id,
      (linked or coalesce(permission.browse, false)) and not private.is_held(hh),
      linked or coalesce(permission.post_listings, false));
  -- linked app: the person's own rights, so every switch reads as on
  if linked and jsonb_array_length(coalesce(v -> 'mandates', '[]')) > 0 then
    v := jsonb_set(v, '{mandates,0,may}', jsonb_build_object(
      'browse', true, 'post_listings', true, 'send_likes', true,
      'answer_likes', true, 'chat', true, 'say_yes', true));
  end if;
  return jsonb_build_object('person_id', a.person_id, 'state', v);
end
$function$
;

-- private.setup_household_assistant (0054_assistant_first_profile.sql): any key may set up the
-- first profile (the person's own sign-in uses private.setup_household)
create or replace function private.setup_household_assistant(a private.actor, input jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  acc public.accounts;
  kind text := input ->> 'kind';
  partners jsonb := coalesce(input -> 'partners', '[]');
  n integer;
  gs text[];
  hh text := private.uid('hh');
  pr jsonb;
  pos integer := 1;
  pname text;
  pgs text[];
  page integer;
begin
  if a.door is not distinct from 'person' then perform private.fail('bad_key', 'An assistant key is required.'); end if; -- linked app
  if private.household_of(a.person_id) is not null then
    perform private.fail('has_household', 'You already have a profile account.');
  end if;
  if kind is null or not (kind = any (array['single', 'couple', 'group'])) then
    perform private.fail('bad_input', 'Choose whether this profile is for one person, a couple or a group.');
  end if;
  if jsonb_typeof(partners) <> 'array' then perform private.fail('bad_input', 'Choose who is in the profile.'); end if;
  n := jsonb_array_length(partners);
  if kind = 'single' and n <> 0 then perform private.fail('bad_input', 'A single profile has no partners.'); end if;
  if kind = 'couple' and n <> 1 then perform private.fail('bad_input', 'A couple is you and one partner.'); end if;
  if kind = 'group' and (n < 2 or n > 5) then
    perform private.fail('bad_input', 'A group is you and two to five more people.');
  end if;
  gs := private.genders_from(input -> 'me');
  select * into acc from public.accounts where user_id = a.user_id and person_id = a.person_id;
  if acc.user_id is null or acc.age < 18 or acc.adult_confirmed_at is null or acc.consent_at is null
     or not exists (select 1 from auth.users u where u.id = acc.user_id and u.email is not null
                    and u.email_confirmed_at is not null) then
    perform private.fail('not_permitted', 'A confirmed adult Cherishly account is required.');
  end if;
  insert into public.households (id, kind, display_name) values (hh, kind, acc.name);
  insert into public.people (id, household_id, position, name, age, genders, joined)
  values (a.person_id, hh, 0, acc.name, acc.age, gs, true);
  for pr in select e from jsonb_array_elements(partners) e loop
    pname := left(private.trim(pr ->> 'name'), 40);
    if pname = '' then perform private.fail('bad_input', 'Every partner needs a name.'); end if;
    pgs := private.genders_from(pr);
    page := private.partner_age(pr -> 'age');
    insert into public.people (id, household_id, position, name, age, genders, joined)
    values (private.uid('p'), hh, pos, pname, page, pgs, false);
    pos := pos + 1;
  end loop;
  perform private.refresh_household(hh);
  perform private.ensure_invites(hh, a.person_id);
  perform private.log(hh, a.person_id, a.door, 'Set up the profile.');
  return hh;
end
$function$
;

-- public.finish_wizard (0056_one_vocabulary.sql)
create or replace function public.finish_wizard(p_household jsonb, p_listing jsonb, p_edit_listing_id text, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  a private.actor := private.actor(p_key);
  hh text;
begin
  perform private.settle();
  -- Serialize first-profile attempts for the same account before deciding whether it exists.
  perform pg_advisory_xact_lock(hashtext('cherishly:first-profile:' || a.person_id));
  hh := private.household_of(a.person_id);
  if hh is not null or p_edit_listing_id is not null then
    perform private.require_may(a, 'post_listings', 'create profiles');
  end if;
  if hh is null then
    if p_household is null or jsonb_typeof(p_household) <> 'object' then
      perform private.fail('no_household', 'Give account details for the first profile.');
    end if;
    hh := case when a.door is distinct from 'person' -- linked app
      then private.setup_household_assistant(a, p_household)
      else private.setup_household(a, p_household) end;
    perform private.set_household_words(hh, p_household);
    if p_edit_listing_id is null then
      return private.create_listing_for(a, p_listing);
    end if;
  elsif p_edit_listing_id is not null and jsonb_typeof(p_household) = 'object' then
    perform private.update_household(a, p_household);
  end if;
  if p_edit_listing_id is not null then
    return public.edit_listing(p_edit_listing_id, p_listing, p_key);
  end if;
  return public.create_listing(p_listing, p_key);
end
$function$
;

-- private.send_email (0046_app_settings.sql): an address that reaches nobody is never mailed
create or replace function private.send_email(p_to text, p_subject text, p_html text, p_text text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  k text;
begin
  if private.ext_no_mail(p_to) then return null; end if; -- linked app
  select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'resend_send_key';
  if k is null or p_to is null or p_to = '' then return null; end if;
  return net.http_post(
    url := 'https://api.resend.com/emails',
    body := jsonb_build_object(
      'from', coalesce(private.app_setting_text('email_from'), 'Cherishly <no-reply@cherishly.love>'),
      'to', jsonb_build_array(private.brand(p_to)),
      'subject', private.brand(p_subject),
      'html', private.brand(p_html, true), 'text', private.brand(p_text)),
    headers := jsonb_build_object('Authorization', 'Bearer ' || k,
                                  'Content-Type', 'application/json'),
    timeout_milliseconds := 10000);
end
$function$
;

-- public.my_account (0065_checking_flag.sql)
create or replace function public.my_account()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'person_id', a.person_id, 'name', coalesce(a.name, ''), 'email', u.email, 'age', coalesce(a.age, 0),
    'finished', a.finished_at is not null,
    'household_id', private.household_of(a.person_id),
    'has_assistant_key', exists (select 1 from public.assistant_keys k where k.user_id = a.user_id),
    'email_notifications', a.email_notifications,
    'unread', coalesce((select sum(private.unread_in(c, private.household_of(a.person_id)))::integer
                        from public.conversations c
                        where private.in_conversation(private.household_of(a.person_id), c)), 0))
    -- held: only the owner of a held profile gets this key
    || jsonb_strip_nulls(jsonb_build_object('held', (
         select case when h.held_at is not null then
                  jsonb_build_object('at', private.iso(h.held_at), 'reason', h.held_reason,
                                     'closed', h.closed_at is not null) end
         from public.households h where h.id = private.household_of(a.person_id))))
    -- checking: only the owner, only while their profile waits for its check
    || jsonb_strip_nulls(jsonb_build_object('checking', (
         select case when h.held_at is null and private.ext_hidden_from_others(h.id) then true end
         from public.households h where h.id = private.household_of(a.person_id))))
    || private.ext_account_extras(a.user_id) -- linked app
  from public.accounts a join auth.users u on u.id = a.user_id
  where a.user_id = auth.uid()
$function$
;

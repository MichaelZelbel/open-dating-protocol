-- Purpose as a setting, part 1: one table of instance settings and the database's own mail words.
-- It has a migration. With no key set every function below returns what it did before.
--
-- Keys: open_to (list of "open to" values), purpose (dating, friends, walking, hangouts),
-- app_name, email_from, support_email. Only the service role writes them.

create table private.app_settings (
  key text primary key,
  value jsonb not null
);
alter table private.app_settings enable row level security;
revoke all on private.app_settings from public, anon, authenticated;

create function private.app_setting(k text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select s.value from private.app_settings s where s.key = k
$$;

create function private.app_setting_text(k text) returns text
language sql stable set search_path = '' as $$
  select nullif(private.app_setting(k) #>> '{}', '')
$$;

-- The one place the product's own words are substituted: the app name and the support address.
-- The lowercase address in cherishly.love links is not touched.
create function private.brand(t text, as_html boolean default false) returns text
language sql stable set search_path = '' as $$
  select replace(
    case when private.app_setting_text('app_name') is null then t
         else replace(t, 'Cherishly',
                      case when as_html then private.html(private.app_setting_text('app_name'))
                           else private.app_setting_text('app_name') end) end,
    'support@cherishly.love', coalesce(private.app_setting_text('support_email'), 'support@cherishly.love'))
$$;

-- Same as before, with the sender and the words taken from the settings when they are set.
create or replace function private.send_email(p_to text, p_subject text, p_html text, p_text text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  k text;
begin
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
$$;

-- Unchanged but for the product's name in the example profiles' hello (0041).
create or replace function private.on_knock_opened() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  ha text := least(new.from_household_id, new.to_household_id);
  hb text := greatest(new.from_household_id, new.to_household_id);
  mk text := coalesce(new.answered_as, new.kind);
  c public.conversations;
  dst public.households;
begin
  select * into c from public.conversations where household_a = ha and household_b = hb;
  if not found then
    insert into public.conversations (id, household_a, household_b, knock_id, kind)
    values (private.uid('cv'), ha, hb, new.id, mk)
    returning * into c;
  else
    update public.conversations set kind = mk, closed_at = null where id = c.id returning * into c;
  end if;
  -- the email about the match also covers the first message
  insert into public.conversation_members (conversation_id, household_id, last_emailed_at)
  values (c.id, new.from_household_id, now())
  on conflict (conversation_id, household_id) do update set last_emailed_at = now();
  insert into public.conversation_members (conversation_id, household_id, last_read_at)
  values (c.id, new.to_household_id, now())
  on conflict (conversation_id, household_id) do nothing;
  perform private.add_like_message(new, c.id);
  select * into dst from public.households where id = new.to_household_id;
  if dst.example then
    insert into public.messages (id, conversation_id, household_id, person_id, via, body)
    values (private.uid('msg'), c.id, dst.id, null, 'person',
      private.brand('Hello from ' || dst.display_name || '! We are one of Cherishly''s example profiles, made up so Browse is never empty, so nobody will write back here. When a real profile says yes to you, you talk with them right here, just like this.'));
  end if;
  if mk = 'friends' then
    perform private.notify_household(new.from_household_id, 'door_open', new.id,
      dst.display_name || ' liked you back as friends',
      'It is a match, as friends',
      dst.display_name || ' liked you back as friends. Your message is the first one in your chat, and you can write to each other on Cherishly now.',
      'Open the chat', '/chats/' || c.id);
  else
    perform private.notify_household(new.from_household_id, 'door_open', new.id,
      dst.display_name || ' liked you back',
      'It is a match',
      dst.display_name || ' liked you back. Your message is the first one in your chat, and you can write to each other on Cherishly now.',
      'Open the chat', '/chats/' || c.id);
  end if;
  return null;
end
$$;

-- The operator's door (service role only). A null value removes the key.
create function public.set_app_setting(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  terms constant text[] := array['friendship', 'talk_flirt', 'dating', 'casual', 'serious', 'meet_couple',
    'group_fun', 'massage_tantra', 'social', 'flirting', 'soft_swap', 'full_swap', 'same_room', 'invite_single'];
  single_always constant text[] := array['friendship', 'talk_flirt', 'dating', 'casual', 'serious', 'massage_tantra'];
  household_always constant text[] := array['social', 'friendship', 'flirting', 'soft_swap', 'full_swap',
    'same_room', 'massage_tantra'];
  t text := jsonb_typeof(p_value);
  s text := p_value #>> '{}';
begin
  if p_key is null or p_key not in ('open_to', 'purpose', 'app_name', 'email_from', 'support_email') then
    perform private.fail('bad_input', 'Unknown setting. The keys are open_to, purpose, app_name, email_from and support_email.');
  end if;
  if p_value is null or t = 'null' then
    delete from private.app_settings where key = p_key;
    return;
  end if;
  if p_key = 'open_to' then
    if t <> 'array' or jsonb_array_length(p_value) = 0
       or exists (select 1 from jsonb_array_elements(p_value) e
                  where jsonb_typeof(e) <> 'string' or not ((e #>> '{}') = any (terms))) then
      perform private.fail('bad_input', 'open_to is a list of these values: ' || array_to_string(terms, ', ') || '.');
    end if;
    if not exists (select 1 from jsonb_array_elements_text(p_value) e where e = any (single_always))
       or not exists (select 1 from jsonb_array_elements_text(p_value) e where e = any (household_always)) then
      perform private.fail('bad_input', 'open_to must leave every single and every couple or group at least one choice: one of '
        || array_to_string(single_always, ', ') || ' and one of ' || array_to_string(household_always, ', ') || '.');
    end if;
  elsif t <> 'string' then
    perform private.fail('bad_input', p_key || ' is a text.');
  elsif p_key = 'purpose' then
    if s not in ('dating', 'friends', 'walking', 'hangouts') then
      perform private.fail('bad_input', 'purpose is one of dating, friends, walking, hangouts.');
    end if;
  elsif p_key = 'app_name' then
    if char_length(s) not between 1 and 40 or s ~ '[<>&"\r\n]' then
      perform private.fail('bad_input', 'app_name is 1 to 40 characters with none of < > & " or a line break.');
    end if;
  elsif char_length(s) > 200 or s !~ '@' or s ~ '[\r\n]' then
    perform private.fail('bad_input', p_key || ' is an email address (200 characters at most, one line).');
  end if;
  insert into private.app_settings (key, value) values (p_key, p_value)
  on conflict (key) do update set value = excluded.value;
end
$$;

create function public.get_app_settings() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(s.key, s.value), '{}'::jsonb) from private.app_settings s
$$;

revoke all on function public.set_app_setting(text, jsonb), public.get_app_settings()
  from public, anon, authenticated;
grant execute on function public.set_app_setting(text, jsonb), public.get_app_settings() to service_role;
revoke all on function private.app_setting(text), private.app_setting_text(text), private.brand(text, boolean)
  from public, anon, authenticated;

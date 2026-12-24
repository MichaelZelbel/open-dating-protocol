-- Restore say_yes to the mandate read by the account page and assistant.
-- Keep the shared daily limit and the instance's fixed-limit indicator from 0048.

create or replace function private.mandate_of(person text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'person_id', coalesce(person, ''),
    'may', jsonb_build_object(
      'browse', coalesce(m.browse, false), 'post_lights', coalesce(m.post_lights, false),
      'send_knocks', coalesce(m.send_knocks, false),
      'answer_knocks', coalesce(m.answer_knocks, false), 'chat', coalesce(m.chat, false),
      'say_yes', coalesce(m.say_yes, true)),
    'knocks_per_day', private.daily_limit(person),
    'limit_fixed', private.ext_daily_limit(person) is not null)
  from (select 1) as one left join public.mandates m on m.person_id = person
$$;

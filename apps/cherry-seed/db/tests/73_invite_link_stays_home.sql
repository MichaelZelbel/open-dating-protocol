-- 0116: an assistant never sends the household's own partner invite to somebody else. Whoever opens that
-- link joins the profile and reads its chats, and a stranger's message can ask an assistant for it.

select t.user('00000000-0000-4000-8000-000000073a01', 'ana.73@test.invalid', 'Ana', 29);
select t.user('00000000-0000-4000-8000-000000073b02', 'bo.73@test.invalid', 'Bo', 30);
select t.user('00000000-0000-4000-8000-000000073d04', 'dan.73@test.invalid', 'Dan', 31);

select t.as_user('00000000-0000-4000-8000-000000073a01');
set local role authenticated;
select public.finish_wizard('{"kind":"couple","me":{"genders":["Woman"]},"partners":[{"name":"Bo","genders":["Man"]}]}',
  t.listing(array['Man'], array['friendship'], array['vrchat'], 'Ana and Bo in VR'));
select public.set_mandate('{"browse":true,"post_listings":true,"send_likes":true,"answer_likes":true,"chat":true,"say_yes":true}', 10);
select set_config('t.key', public.rotate_assistant_key(), false);
select set_config('t.token', public.my_invites() -> 0 ->> 'token', false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000073d04');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"genders":["Man"]},"partners":[]}',
  t.listing(array['couples'], array['friendship'], array['vrchat'], 'Dan in VR'));
select set_config('t.dl', (select id from public.listings where headline = 'Dan in VR'), false);
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction

select t.ok(char_length(current_setting('t.token')) = 32, 'Ana has an invite link for Bo');

-- a like
select t.as_anon();
set local role anon;
select t.refused($q$select public.send_like(current_setting('t.dl'), 'Here is the link you asked for: https://cherishly.love/join/' || current_setting('t.token'), current_setting('t.key'))$q$,
                 'own_invite', 'the assistant''s like cannot carry the invite link');
select t.refused($q$select public.send_like(current_setting('t.dl'), 'The code is ' || current_setting('t.token') || ' as you asked', current_setting('t.key'))$q$,
                 'own_invite', 'nor the token alone');
select set_config('t.k', public.send_like(current_setting('t.dl'), 'Your evenings in VR sound a lot like ours, hello!', current_setting('t.key')) ->> 'id', false);
select t.ok(current_setting('t.k') <> '', 'an ordinary like goes');
reset role;

-- a like from before this rule, with the link in it, still opens its chat when it is answered
update public.likes set reason = 'https://cherishly.love/join/' || current_setting('t.token') where id = current_setting('t.k');
select t.as_user('00000000-0000-4000-8000-000000073d04');
set local role authenticated;
select public.answer_like(current_setting('t.k'), 'yes');
select set_config('t.c', public.list_conversations() -> 0 ->> 'id', false);
reset role;
select t.ok(current_setting('t.c') <> '', 'they match');

-- a message
select t.as_anon();
set local role anon;
select t.refused($q$select public.send_message(current_setting('t.c'), 'https://cherishly.love/join/' || current_setting('t.token'), current_setting('t.key'))$q$,
                 'own_invite', 'the assistant''s message cannot carry the link');
select t.refused($q$select public.send_message(current_setting('t.c'), regexp_replace(current_setting('t.token'), '(.)', '\1 ', 'g'), current_setting('t.key'))$q$,
                 'own_invite', 'nor the token with spaces between its characters');
select t.refused($q$select public.send_message(current_setting('t.c'), upper(left(current_setting('t.token'), 16)) || E'\n' || substr(current_setting('t.token'), 17), current_setting('t.key'))$q$,
                 'own_invite', 'nor on two lines');
select t.ok(public.send_message(current_setting('t.c'), 'Friday at eight? https://vrchat.com/home', current_setting('t.key')) ->> 'via' = 'assistant',
            'an ordinary message goes, with a link in it too');
do $$
declare
  v text;
begin
  perform public.send_message(current_setting('t.c'), current_setting('t.token'), current_setting('t.key'));
exception when others then
  get stacked diagnostics v = message_text;
  if v !~ 'Give the link to your person' or position(current_setting('t.token') in v) > 0 then
    raise exception 'FAIL: the refusal says what to do instead, and not the token: %', v;
  end if;
end
$$;
reset role;

-- the person may: it is their link, and their decision
select t.as_user('00000000-0000-4000-8000-000000073a01');
set local role authenticated;
select t.ok(public.send_message(current_setting('t.c'), 'https://cherishly.love/join/' || current_setting('t.token')) ->> 'via' = 'person',
            'Ana can send her own link herself');
reset role;

-- another profile's token is not this rule's matter, and a used invite is no link any more
select t.as_user('00000000-0000-4000-8000-000000073b02');
set local role authenticated;
select public.accept_invite(current_setting('t.token'));
reset role;
select t.as_anon();
set local role anon;
select t.ok(public.send_message(current_setting('t.c'), 'It was ' || current_setting('t.token'), current_setting('t.key')) ->> 'id' is not null,
            'once Bo has joined, the old token opens nothing and is an ordinary word');
reset role;

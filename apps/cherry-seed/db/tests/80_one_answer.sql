-- A listing that is gone, one that is turned off and one whose owner blocked the caller are answered in
-- the same words, so no refusal tells a member that they were blocked.

-- What a refused call says: its code and its sentence, without the id the caller sent.
create function t.said(stmt text, id text) returns text
language plpgsql as $$
declare
  h text;
  m text;
begin
  execute stmt;
  return 'not refused';
exception when others then
  get stacked diagnostics h = pg_exception_hint, m = message_text;
  return h || ': ' || replace(m, id, '<id>');
end
$$;

create function t.liked(id text) returns text language sql as $$
  select t.said(format('select public.send_like(%L, %L)', id, 'Your listing made me smile, shall we meet?'), id)
$$;
create function t.changed(id text) returns text[] language sql as $$
  select array[
    t.said(format('select public.edit_listing(%L, t.listing(array[''women''], array[''dating''], array[''vrchat''], ''Mine now''))', id), id),
    t.said(format('select public.remove_listing(%L)', id), id),
    t.said(format('select public.turn_back_on(%L)', id), id)]
$$;
grant execute on all functions in schema t to authenticated;

select t.user('00000000-0000-4000-8000-000000800001', 'asta@one-answer.test.invalid', 'Asta');
select t.user('00000000-0000-4000-8000-000000800002', 'bo@one-answer.test.invalid', 'Bo');
select t.user('00000000-0000-4000-8000-000000800003', 'cleo@one-answer.test.invalid', 'Cleo');

select t.as_user('00000000-0000-4000-8000-000000800001');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.listing(array['men'], array['dating'], array['vrchat'], 'Asta in VR'));
select set_config('t.asta', public.my_account() ->> 'household_id', false);
reset role;
select t.as_user('00000000-0000-4000-8000-000000800003');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"woman"},"partners":[]}',
  t.listing(array['men'], array['dating'], array['vrchat'], 'Cleo in VR'));
reset role;
select t.as_user('00000000-0000-4000-8000-000000800002');
set local role authenticated;
select public.finish_wizard('{"kind":"single","me":{"gender":"man"},"partners":[]}',
  t.listing(array['women'], array['dating'], array['vrchat'], 'Bo in VR'));
select set_config('t.bo', public.my_account() ->> 'household_id', false);
reset role;
delete from private.profile_checks; -- published profiles count as checked: the 30-second window cannot pass inside one transaction
select set_config('t.la', (select id from public.listings where headline = 'Asta in VR'), false);
select set_config('t.lb', (select id from public.listings where headline = 'Bo in VR'), false);
select set_config('t.lc', (select id from public.listings where headline = 'Cleo in VR'), false);

-- Cleo turns hers off; Asta blocks Bo
select t.as_user('00000000-0000-4000-8000-000000800003');
set local role authenticated;
select public.remove_listing(current_setting('t.lc'));
reset role;
insert into public.blocks (household_id, blocked_household_id, via)
values (current_setting('t.asta'), current_setting('t.bo'), 'person');

select t.as_user('00000000-0000-4000-8000-000000800002');
set local role authenticated;
select t.ok(t.liked(current_setting('t.lc')) = 'listing_not_live: That listing is not on the browse.',
            'a like to a listing that is turned off says so');
select t.ok(t.liked(current_setting('t.la')) = t.liked(current_setting('t.lc')),
            'a like to somebody who blocked you says the same');
select t.ok(t.liked('li_never_was') = t.liked(current_setting('t.lc')), 'and so does a like to a listing that is gone');

select t.ok(t.changed(current_setting('t.la')) = t.changed('li_never_was'),
            'the ids of other people''s listings cannot be told from ids that never were');
select t.ok(t.changed(current_setting('t.lc')) = t.changed('li_never_was'), 'turned off or not');
select t.ok((select bool_and(said like 'not_found: There is no listing <id>%') from unnest(t.changed(current_setting('t.la'))) said),
            'the sentence says which listing was meant');

-- one's own listing is changed and switched as before
select t.ok(public.remove_listing(current_setting('t.lb')) ->> 'status' = 'off', 'a member turns their own listing off');
select t.ok(public.turn_back_on(current_setting('t.lb')) ->> 'status' = 'on', 'and on again');
select t.ok(public.edit_listing(current_setting('t.lb'), t.listing(array['women'], array['dating'], array['vrchat'], 'Bo again'))
  ->> 'headline' = 'Bo again', 'and changes it');
reset role;

-- without the block the like is sent
delete from public.blocks where household_id = current_setting('t.asta');
select t.as_user('00000000-0000-4000-8000-000000800002');
set local role authenticated;
select t.ok(public.send_like(current_setting('t.la'), 'Your listing made me smile, shall we meet?') ->> 'status' = 'waiting',
            'a listing a member can see takes their like');
reset role;

-- an older profile of one's own keeps its own sentence
update public.listings set status = 'off', retired_at = now() where id = current_setting('t.lb');
select t.as_user('00000000-0000-4000-8000-000000800002');
set local role authenticated;
select t.refused($q$select public.turn_back_on(current_setting('t.lb'))$q$, 'retired', 'an older profile of one''s own was put away');
reset role;

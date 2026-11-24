-- Michael, 2026-11-14: the words are "Trans woman (MTF)" and "Trans man (FTM)". Woman and Man stay
-- plain. The old spellings stay readable as aliases, and stored data is converted.

create or replace function private.gender_words() returns text[]
language sql immutable set search_path = '' as $$
  select array['Woman', 'Man', 'Trans woman (MTF)', 'Trans man (FTM)', 'Non-binary', 'Genderqueer',
               'Genderfluid', 'Agender', 'Bigender', 'Two-spirit', 'Femboy', 'Tomboy', 'Demigirl',
               'Demiboy', 'Questioning']
$$;

create or replace function private.canon_word(w text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(
    (select x from unnest(private.gender_words()) x where lower(x) = lower(private.trim(w))),
    case lower(private.trim(w)) when 'nonbinary' then 'Non-binary' when 'non binary' then 'Non-binary'
                                when 'trans woman' then 'Trans woman (MTF)'
                                when 'trans man' then 'Trans man (FTM)'
                                else private.trim(w) end)
$$;

create or replace function private.norm_meet(m text) returns text
language sql immutable set search_path = '' as $$
  select case lower(private.trim(m))
    when 'women' then 'Woman' when 'men' then 'Man' when 'nonbinary' then 'Non-binary'
    when 'trans woman' then 'Trans woman (MTF)' when 'trans man' then 'Trans man (FTM)'
    when 'another word' then 'Another word' when 'couples' then 'couples' when 'groups' then 'groups'
    else (select x from unnest(private.gender_words()) x where lower(x) = lower(private.trim(m)))
  end
$$;

alter table public.lights drop constraint lights_meet_check;
update public.people set genders = array(
  select case g when 'Trans woman' then 'Trans woman (MTF)' when 'Trans man' then 'Trans man (FTM)' else g end
  from unnest(genders) with ordinality as t(g, n) order by n);
update public.lights set meet = array(
  select case m when 'Trans woman' then 'Trans woman (MTF)' when 'Trans man' then 'Trans man (FTM)' else m end
  from unnest(meet) with ordinality as t(m, n) order by n);
alter table public.lights add constraint lights_meet_check check (
  cardinality(meet) between 1 and 18
  and meet <@ array['Woman', 'Man', 'Trans woman (MTF)', 'Trans man (FTM)', 'Non-binary', 'Genderqueer',
                    'Genderfluid', 'Agender', 'Bigender', 'Two-spirit', 'Femboy', 'Tomboy',
                    'Demigirl', 'Demiboy', 'Questioning', 'Another word', 'couples', 'groups']);

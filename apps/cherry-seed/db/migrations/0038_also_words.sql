-- Michael, 2026-11-21: "I am" and "Who would you like to meet" get two groups. Gender keeps today's
-- words and adds Catgender and Xenogender (the umbrella for doggender and similar); Also adds Furry,
-- Robot, Drone and Cyborg. Matching stays an overlap of exact words, so someone who ticks Woman and
-- Drone is found by people seeking Woman and by people seeking Drone. A person still stores one to six
-- words; "Another word" and "Anyone" work as before ("Anyone" ticks every word, not couples or groups).
--
-- Only the list of listed words changes: private.gender_words() (used by canon_word, norm_meet and
-- the error text) and the check constraint on lights.meet, which now allows the 22 words for people
-- plus couples and groups (24 entries). Every word stored today is still valid. Two stored-data steps
-- keep what people meant (below): "Anyone" and an own word that is now a listed word.

create or replace function private.gender_words() returns text[]
language sql immutable set search_path = '' as $$
  select array['Woman', 'Man', 'Trans woman (MTF)', 'Trans man (FTM)', 'Non-binary', 'Genderqueer',
               'Genderfluid', 'Agender', 'Bigender', 'Two-spirit', 'Femboy', 'Tomboy', 'Demigirl',
               'Demiboy', 'Questioning', 'Catgender', 'Xenogender',
               'Furry', 'Robot', 'Drone', 'Cyborg']
$$;

alter table public.lights drop constraint lights_meet_check;

-- "Anyone" was stored as every word there was (the 16 words for people). Those profiles get the six
-- new words too, so they still mean everyone; it restores their choice and widens nobody's.
update public.lights set meet = meet || array['Catgender', 'Xenogender', 'Furry', 'Robot', 'Drone', 'Cyborg']
where meet @> array['Woman', 'Man', 'Trans woman (MTF)', 'Trans man (FTM)', 'Non-binary', 'Genderqueer',
                    'Genderfluid', 'Agender', 'Bigender', 'Two-spirit', 'Femboy', 'Tomboy', 'Demigirl',
                    'Demiboy', 'Questioning', 'Another word'];

-- A person who typed one of the new words as their own word (any case) now has that listed word, so
-- people seeking it find them. Order is kept and a repeat is dropped. Such a person is no longer
-- found through "Another word" for that word.
update public.people set genders = array(
  select w from (
    select distinct on (c) c as w, n from (
      select case when lower(private.trim(g)) in ('catgender', 'xenogender', 'furry', 'robot', 'drone', 'cyborg')
                  then private.canon_word(g) else g end as c, n
      from unnest(genders) with ordinality as t(g, n)) x
    order by c, n) y order by n)
where exists (select 1 from unnest(genders) g
              where lower(private.trim(g)) in ('catgender', 'xenogender', 'furry', 'robot', 'drone', 'cyborg')
                and g <> private.canon_word(g));
alter table public.lights add constraint lights_meet_check check (
  cardinality(meet) between 1 and 24
  and meet <@ array['Woman', 'Man', 'Trans woman (MTF)', 'Trans man (FTM)', 'Non-binary', 'Genderqueer',
                    'Genderfluid', 'Agender', 'Bigender', 'Two-spirit', 'Femboy', 'Tomboy',
                    'Demigirl', 'Demiboy', 'Questioning', 'Catgender', 'Xenogender',
                    'Furry', 'Robot', 'Drone', 'Cyborg', 'Another word', 'couples', 'groups']);

-- "I am" offers the common gender words (Michael, 2026-11-14): Trans woman, Genderqueer, Agender and
-- so on. The four stored groups (woman, man, nonbinary, other) stay: they are what matching and
-- "who would you like to meet" use. A specific word is stored next to its group as gender_word, for
-- every group (before, only "other" could carry a word). The word is shown instead of the group's name.
create or replace function private.clean_word(g text, word text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  w text := left(private.trim(word), 40);
begin
  if g <> 'other' then return nullif(w, ''); end if;
  if w = '' then perform private.fail('bad_input', 'Say the word you use for yourself.'); end if;
  return w;
end
$$;

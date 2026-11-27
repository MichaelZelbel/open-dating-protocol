-- Lab only: the kept demo's database (demo/run.sh --keep), never a production or self-host install.
-- The ten fictional samples are did:web:demo-NN.<host> accounts. Production binds that host in the
-- migration itself (0029_odp_samples.sql); a lab home has a lab host, so here the same exact rule
-- (ordinal NN <-> did:web:demo-NN.<host>) holds for the one host the lab registers first, and for
-- no other. Safe to apply again.

create table if not exists public.odp_lab_sample_host (
  only_row boolean primary key default true check (only_row),
  host text not null check (host ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$')
);
alter table public.odp_lab_sample_host enable row level security;
revoke all on public.odp_lab_sample_host from public, anon, authenticated;

alter table public.odp_sample_sources drop constraint if exists odp_sample_sources_check;

create or replace function private.odp_lab_sample_rule() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.did is distinct from 'did:web:demo-' || lpad(new.ordinal::text, 2, '0') || '.'
       || (select h.host from public.odp_lab_sample_host h) then
    raise exception 'A lab sample is demo-NN on the lab sample host, nothing else';
  end if;
  return new;
end
$$;
revoke all on function private.odp_lab_sample_rule() from public;
drop trigger if exists odp_lab_sample_rule on public.odp_sample_sources;
create trigger odp_lab_sample_rule before insert or update on public.odp_sample_sources
for each row execute function private.odp_lab_sample_rule();

-- register_odp_sample for the lab host: the first call records the host and every later call must use it.
-- It repeats the rows of register_odp_sample for the lab DID, so the projector sees the same shapes.
create or replace function public.register_odp_sample_lab(
  p_host text,
  p_ordinal integer,
  p_listing_rkey text,
  p_space_uri text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  suffix text;
  hh text;
  light text;
  source_did text;
begin
  insert into public.odp_lab_sample_host(host) values (p_host) on conflict (only_row) do nothing;
  if (select h.host from public.odp_lab_sample_host h) <> p_host then
    raise exception 'The lab has one sample host';
  end if;
  if p_ordinal is null or p_ordinal not between 1 and 10 then
    raise exception 'A fictional sample has an ordinal from 1 to 10';
  end if;
  if p_listing_rkey is null or p_listing_rkey !~ '^[a-z2-7]{13}$' then
    raise exception 'A fictional sample needs the record key of its Space listing';
  end if;
  if p_space_uri is null or p_space_uri !~ '^at://did:[a-z0-9]+:[^/]+/space/com\.opendatingprotocol\.datingSpace/[^/]+$' then
    raise exception 'A fictional sample needs the canonical dating Space URI';
  end if;
  suffix := lpad(p_ordinal::text, 2, '0');
  hh := 'hh_odp_sample_' || suffix;
  light := 'li_odp_sample_' || suffix;
  source_did := 'did:web:demo-' || suffix || '.' || p_host;

  insert into public.households(id, kind, display_name, about, picture, picture_kind,
                                verified, example, example_reply)
    values (hh, 'single', 'Fictional sample ' || suffix, '', '', 'none', false, true, null)
    on conflict (id) do nothing;
  insert into public.people(id, household_id, position, name, age, genders, joined, verified)
    values ('p_odp_sample_' || suffix, hh, 0, 'Member', 0, array['Another word']::text[], false, false)
    on conflict (id) do nothing;
  insert into public.lights(id, household_id, meet, open_to, places, headline, timing, status, posted_via)
    values (light, hh, array['Another word']::text[], array['social']::text[], array['vrchat']::text[],
      'Fictional sample', '{"kind":"open"}'::jsonb, 'off', 'person')
    on conflict (id) do nothing;
  insert into public.odp_profile_links(household_id, did, profile_uri, listing_uri, author_user_id, active)
    values (hh, source_did,
      p_space_uri || '/' || source_did || '/com.opendatingprotocol.profile/self',
      p_space_uri || '/' || source_did || '/com.opendatingprotocol.listing/' || p_listing_rkey,
      null, false)
    on conflict (household_id) do nothing;
  insert into public.odp_sample_sources(ordinal, household_id, did) values (p_ordinal, hh, source_did)
    on conflict (ordinal) do nothing;
end
$$;
revoke all on function public.register_odp_sample_lab(text, integer, text, text) from public, anon, authenticated;
grant execute on function public.register_odp_sample_lab(text, integer, text, text) to service_role;

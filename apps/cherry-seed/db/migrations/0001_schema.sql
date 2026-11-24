-- Porchlight on its own Supabase project (SPEC.md §9, "Storage and sign-in").
--
-- Tables of the protocol, one row per object. Row level security is on for every table and nothing
-- is allowed by default. People may only READ, and only what the consent rules let them see (the
-- policies are in 0002). Nobody writes to a table directly: every change goes through one of the
-- functions in 0003, which act for exactly one person (the session's, or the assistant key's).
--
-- Ids are text, as in the protocol ("hh_mara_jonas", "li_...", "p_..."). A signed-in person is
-- found through public.accounts (auth user -> person id).

create schema if not exists private;

-- ---------------------------------------------------------------------------------------------
-- households and people

create table public.households (
  id text primary key,
  kind text not null check (kind in ('single', 'couple', 'group')),
  display_name text not null,
  home_base text,
  about text not null default '',
  picture text not null default '',
  picture_kind text not null default 'none'
    check (picture_kind in ('photo', 'avatar', 'game_character', 'none')),
  verified boolean not null default false,
  last_active timestamptz not null default now(),
  -- fictional example household with scripted replies; nobody signs in as one
  example boolean not null default false,
  example_reply text check (example_reply in ('yes', 'no')),
  created_at timestamptz not null default now()
);

create table public.people (
  id text primary key,
  household_id text not null references public.households (id) on delete cascade,
  position integer not null default 0,
  name text not null check (char_length(name) between 1 and 40),
  age integer not null default 0 check (age = 0 or age between 18 and 120),
  gender text not null check (gender in ('woman', 'man', 'nonbinary', 'other')),
  gender_word text check (char_length(gender_word) <= 40),
  pronouns text,
  orientation text,
  boundaries text[] not null default '{}',
  interests text[] not null default '{}',
  -- false while invited and not joined yet
  joined boolean not null default false,
  verified boolean not null default false
);
create index people_household on public.people (household_id);

-- Rule 5: contact stays closed until the door opens. Kept apart from the household, so the row
-- policy can decide who reads it.
create table public.household_contacts (
  household_id text primary key references public.households (id) on delete cascade,
  discord text,
  text text check (char_length(text) <= 120)
);

-- ---------------------------------------------------------------------------------------------
-- lights and knocks

create table public.lights (
  id text primary key,
  household_id text not null references public.households (id) on delete cascade,
  meet text[] not null,
  couple_mix text[],
  open_to text[] not null,
  places text[] not null,          -- the protocol's "where"
  city text,
  radius_km integer check (radius_km between 1 and 500),
  other_vr text,
  game text,
  headline text not null check (char_length(headline) between 3 and 80),
  note text not null default '' check (char_length(note) <= 400),
  boundaries text[] not null default '{}',
  timing jsonb not null default '{"kind":"open"}',   -- the protocol's "when"
  status text not null default 'on' check (status in ('on', 'off')),
  -- person id -> yes | waiting | no; the light reaches the street only when every person said yes
  approvals jsonb not null default '{}',
  written_by text,
  posted_via text not null check (posted_via in ('person', 'assistant')),
  created_at timestamptz not null default now(),
  last_confirmed_at timestamptz not null default now()
);
create index lights_household on public.lights (household_id);

create table public.knocks (
  id text primary key,
  light_id text not null references public.lights (id) on delete cascade,
  from_household_id text not null references public.households (id) on delete cascade,
  to_household_id text not null references public.households (id) on delete cascade,
  reason text not null check (char_length(reason) between 20 and 280),
  sent_via text not null check (sent_via in ('person', 'assistant')),
  sent_by text,
  created_at timestamptz not null default now(),
  -- person id -> yes | no | waiting, for every person on BOTH sides
  answers jsonb not null default '{}',
  answered_by jsonb not null default '{}',
  answered_at jsonb not null default '{}',
  status text not null default 'waiting'
    check (status in ('waiting', 'door_open', 'declined', 'withdrawn')),
  -- scripted replies of an example household: person id -> {answer, after_ms}
  script jsonb
);
create index knocks_from on public.knocks (from_household_id, created_at desc);
create index knocks_to on public.knocks (to_household_id);
create index knocks_light on public.knocks (light_id);
create index knocks_scripted on public.knocks (id) where script is not null and status = 'waiting';

-- ---------------------------------------------------------------------------------------------
-- a person's own settings

create table public.standing_permissions (
  id text primary key,
  person_id text not null references public.people (id) on delete cascade,
  description text not null check (char_length(description) between 1 and 140),
  match jsonb,
  goes_with text references public.people (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index standing_permissions_person on public.standing_permissions (person_id);

create table public.mandates (
  person_id text primary key references public.people (id) on delete cascade,
  browse boolean not null default false,
  post_lights boolean not null default false,
  send_knocks boolean not null default false,
  answer_knocks boolean not null default false,
  knocks_per_day integer not null default 10 check (knocks_per_day between 0 and 50)
);

create table public.activity (
  id text primary key,
  seq bigserial,
  at timestamptz not null default now(),
  door text not null check (door in ('person', 'assistant')),
  household_id text not null references public.households (id) on delete cascade,
  person_id text,
  text text not null
);
create index activity_household on public.activity (household_id, at desc, seq desc);

-- ---------------------------------------------------------------------------------------------
-- accounts and secrets

-- One login per person. Made by a trigger when Supabase Auth creates the user (0003).
create table public.accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  person_id text not null unique,
  name text not null check (char_length(name) between 1 and 40),
  age integer not null check (age between 18 and 120),
  adult_confirmed_at timestamptz not null,
  -- explicit consent to keep special category data (GDPR Art. 9)
  consent_at timestamptz not null,
  created_at timestamptz not null default now()
);

-- The personal assistant address. Only the SHA-256 of the key is kept; the key is shown once.
create table public.assistant_keys (
  user_id uuid primary key references auth.users (id) on delete cascade,
  key_hash text not null unique,
  created_at timestamptz not null default now()
);

-- One personal invite link per invited partner, single use. The joined people of the household
-- may read it (to pass the link on); nobody else.
create table public.invites (
  person_id text primary key references public.people (id) on delete cascade,
  token text not null unique,
  household_id text not null references public.households (id) on delete cascade,
  invited_by text,
  created_at timestamptz not null default now()
);

-- bookkeeping: applied migrations, when the example households were last brought up to date
create table private.meta (
  key text primary key,
  value text,
  at timestamptz not null default now()
);
create table private.migrations (
  name text primary key,
  applied_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------------------
-- default deny

alter table public.households enable row level security;
alter table public.people enable row level security;
alter table public.household_contacts enable row level security;
alter table public.lights enable row level security;
alter table public.knocks enable row level security;
alter table public.standing_permissions enable row level security;
alter table public.mandates enable row level security;
alter table public.activity enable row level security;
alter table public.accounts enable row level security;
alter table public.assistant_keys enable row level security;
alter table public.invites enable row level security;
alter table private.meta enable row level security;
alter table private.migrations enable row level security;

-- Reading only, and only through the row policies. No insert, update or delete for anyone.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
grant select on
  public.households, public.people, public.household_contacts, public.lights, public.knocks,
  public.standing_permissions, public.mandates, public.activity, public.accounts, public.invites
  to anon, authenticated;
-- assistant_keys: no grant at all

revoke all on schema private from public;
grant usage on schema private to anon, authenticated;
revoke all on all tables in schema private from public, anon, authenticated;

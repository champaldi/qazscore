-- Phase 2 / 1 of 4: tables and constraints. No access rules here (see ..._04_rls_grants.sql).
-- Everything is plain Postgres so it can move to any host later.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- Students and admins. One row per auth user, created by trigger (see ..._03_functions.sql).
create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  full_name    text not null default '' check (char_length(full_name) <= 120),
  role         text not null default 'student' check (role in ('student', 'admin')),
  status       text not null default 'pending' check (status in ('pending', 'active', 'suspended')),
  access_until date,
  lang         text not null default 'ru' check (lang in ('ru', 'kz')),
  created_at   timestamptz not null default now()
);

create table public.tests (
  id             uuid primary key default gen_random_uuid(),
  slug           text not null unique check (slug ~ '^[a-z0-9-]{3,80}$'),
  skill          text not null check (skill in ('listening', 'reading')),
  module         text not null check (module in ('academic', 'general', 'any')),
  mode           text not null check (mode in ('full', 'part')),
  title          text not null check (char_length(title) between 1 and 200),
  duration_min   int  not null check (duration_min between 1 and 180),
  question_count int  not null check (question_count between 1 and 40),
  published      boolean not null default false,
  content        jsonb not null default '{}'::jsonb,   -- passages and questions, never answers
  created_at     timestamptz not null default now(),
  -- band conversion tables assume 40 questions
  check (mode <> 'full' or question_count = 40),
  -- listening has one scale; reading differs by module
  check ((skill = 'listening' and module = 'any') or (skill = 'reading' and module in ('academic', 'general')))
);

-- Answer keys. answers: {"1": ["accepted", "alternative"], ...}; explanations: {"1": "text", ...}.
create table public.test_keys (
  test_id      uuid primary key references public.tests (id) on delete cascade,
  answers      jsonb not null check (jsonb_typeof(answers) = 'object'),
  explanations jsonb not null default '{}'::jsonb check (jsonb_typeof(explanations) = 'object')
);

create table public.audio_assets (
  id         uuid primary key default gen_random_uuid(),
  test_id    uuid not null references public.tests (id) on delete cascade,
  section    int  not null check (section between 1 and 4),
  path       text not null unique check (path ~ '^[a-z0-9][a-z0-9/_.-]{2,200}$'),
  duration_s int  check (duration_s > 0),
  bytes      int  check (bytes > 0 and bytes <= 10485760),
  unique (test_id, section)
);

-- Raw score to band. module 'any' is the single Listening scale.
create table public.band_tables (
  skill   text not null check (skill in ('listening', 'reading')),
  module  text not null check (module in ('academic', 'general', 'any')),
  min_raw int  not null check (min_raw between 0 and 40),
  band    numeric(2, 1) not null check (band between 0 and 9),
  primary key (skill, module, min_raw)
);

create table public.attempts (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  test_id      uuid not null references public.tests (id) on delete restrict,
  status       text not null default 'in_progress' check (status in ('in_progress', 'submitted', 'expired')),
  answers      jsonb not null default '{}'::jsonb check (jsonb_typeof(answers) = 'object'),
  version      int  not null default 1,
  started_at   timestamptz not null default now(),
  deadline_at  timestamptz not null,
  updated_at   timestamptz not null default now(),
  submitted_at timestamptz,
  raw          int check (raw between 0 and 40),
  band         numeric(2, 1)
);

-- At most one open attempt per student and test.
create unique index attempts_one_open on public.attempts (user_id, test_id) where status = 'in_progress';
create index attempts_user_started on public.attempts (user_id, started_at desc);

create table public.feedback (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  test_id    uuid references public.tests (id) on delete set null,
  message    text not null check (char_length(btrim(message)) between 1 and 2000),
  created_at timestamptz not null default now()
);

-- Landing page beta signups. Written by anonymous visitors, read only by admins.
create table public.beta_requests (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(btrim(name)) between 2 and 120),
  email      text not null check (char_length(email) <= 254 and email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  exam       text not null check (exam in ('Academic', 'General Training', 'Not sure')),
  band       text not null check (band in ('Not sure', '6.0', '6.5', '7.0', '7.5', '8.0+')),
  experience text not null check (experience in ('First time', 'Retaking')),
  exam_date  date check (exam_date is null or exam_date >= date '2026-01-01'),
  notes      text check (notes is null or char_length(notes) <= 1000),
  lang       text not null default 'ru' check (lang in ('ru', 'kz')),
  hp         text check (hp is null or hp = ''),   -- honeypot: any non-empty value is rejected
  created_at timestamptz not null default now()
);

create unique index beta_requests_email_key on public.beta_requests (lower(email));

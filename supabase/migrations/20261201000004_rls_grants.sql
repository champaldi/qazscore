-- Phase 2 / 4 of 4: privileges, row level security, storage policies.
-- Principle: deny by default. Supabase grants broad privileges on new public objects to anon and
-- authenticated (via default privileges); we remove all of that and grant back only what is needed.

-- 1. Remove inherited and default privileges ---------------------------------------------------

alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from public, anon, authenticated;

revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public  from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;

grant usage on schema public to anon, authenticated;

-- 2. Row level security on every table (no policy = no access) --------------------------------

alter table public.profiles      enable row level security;
alter table public.tests         enable row level security;
alter table public.test_keys     enable row level security;   -- no policy, no grant: definer functions only
alter table public.audio_assets  enable row level security;
alter table public.band_tables   enable row level security;   -- no policy, no grant: definer functions only
alter table public.attempts      enable row level security;
alter table public.feedback      enable row level security;
alter table public.beta_requests enable row level security;

-- 3. Table privileges (RLS policies below narrow these further) -------------------------------

grant select on public.profiles, public.tests, public.audio_assets, public.attempts to authenticated;

-- feedback: students may insert only these two columns; user_id defaults to auth.uid()
grant select on public.feedback to authenticated;
grant insert (test_id, message) on public.feedback to authenticated;

-- beta_requests: anonymous visitors may insert, nothing else; admins read through the policy
grant insert (name, email, exam, band, experience, exam_date, notes, lang, hp) on public.beta_requests to anon;
grant select on public.beta_requests to authenticated;

-- 4. Policies (all `to authenticated` unless stated; auth functions wrapped in select for caching)

create policy profiles_select_own on public.profiles
  for select to authenticated
  using (id = (select auth.uid()));

create policy profiles_select_admin on public.profiles
  for select to authenticated
  using ((select public.is_admin()));

create policy tests_select on public.tests
  for select to authenticated
  using ((published and (select public.is_active())) or (select public.is_admin()));

create policy audio_assets_select on public.audio_assets
  for select to authenticated
  using (
    (select public.is_admin())
    or (
      (select public.is_active())
      and exists (select 1 from public.tests t where t.id = audio_assets.test_id and t.published)
    )
  );

create policy attempts_select on public.attempts
  for select to authenticated
  using (
    (user_id = (select auth.uid()) and (select public.is_active()))
    or (select public.is_admin())
  );

create policy feedback_select on public.feedback
  for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));

create policy feedback_insert on public.feedback
  for insert to authenticated
  with check (user_id = (select auth.uid()) and (select public.is_active()));

create policy beta_requests_insert on public.beta_requests
  for insert to anon
  with check (true);   -- validation lives in column constraints (format, lengths, honeypot)

create policy beta_requests_select_admin on public.beta_requests
  for select to authenticated
  using ((select public.is_admin()));

-- 5. Function privileges: explicit allow-list -------------------------------------------------

grant execute on function public.is_active()                        to authenticated;
grant execute on function public.is_admin()                         to authenticated;
grant execute on function public.start_attempt(uuid)                to authenticated;
grant execute on function public.save_draft(uuid, jsonb, int)       to authenticated;
grant execute on function public.submit_attempt(uuid, jsonb)        to authenticated;
grant execute on function public.get_attempt_review(uuid)           to authenticated;
grant execute on function public.update_my_profile(text, text)      to authenticated;

-- 6. Storage: private audio bucket, readable only for published tests by active students ------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('audio', 'audio', false, 10485760, array['audio/mpeg', 'audio/mp4', 'audio/aac'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy audio_objects_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'audio'
    and (select public.is_active())
    and exists (
      select 1
      from public.audio_assets a
      join public.tests t on t.id = a.test_id
      where a.path = storage.objects.name and t.published
    )
  );
-- Uploads and deletes are done by the project owner (dashboard / service role), never by students.

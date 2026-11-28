-- Phase 2 / 3 of 4: helper functions, signup trigger, attempt RPCs, admin helpers.
--
-- Rules for every function in this file (see the hardening checklist in the plan):
--   * SECURITY DEFINER functions set `search_path = ''` and use fully qualified names.
--   * Identity comes from auth.uid(), never from a parameter.
--   * No dynamic SQL.
--   * EXECUTE is revoked from public/anon/authenticated in ..._04_rls_grants.sql and granted back
--     one function at a time. Functions in schema `private` are not reachable through the API.

-- ---------------------------------------------------------------------------------------------
-- Access helpers (used by RLS policies and RPCs)
-- ---------------------------------------------------------------------------------------------

create function public.is_active()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = (select auth.uid())
      and p.status = 'active'
      and (p.access_until is null or p.access_until >= current_date)
  );
$$;

create function public.is_admin()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = (select auth.uid())
      and p.role = 'admin'
      and p.status = 'active'
  );
$$;

-- ---------------------------------------------------------------------------------------------
-- Signup trigger: every auth user gets a profile, status 'pending' until an admin activates it
-- ---------------------------------------------------------------------------------------------

create function private.handle_new_user()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name, lang)
  values (
    new.id,
    left(coalesce(new.raw_user_meta_data ->> 'full_name', ''), 120),
    case when new.raw_user_meta_data ->> 'lang' = 'kz' then 'kz' else 'ru' end
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- ---------------------------------------------------------------------------------------------
-- Internal helpers (schema private, never exposed)
-- ---------------------------------------------------------------------------------------------

create function private.norm(p text)
returns text
language sql immutable set search_path = ''
as $$
  select lower(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')));
$$;

-- Rejects anything that is not a small object of {known question id: short string}.
create function private.validate_answers(p_test_id uuid, p_answers jsonb)
returns void
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_keys jsonb;
begin
  if p_answers is null or jsonb_typeof(p_answers) <> 'object' then
    raise exception 'invalid_answers' using errcode = '22023';
  end if;
  if octet_length(p_answers::text) > 20000 then
    raise exception 'answers_too_large' using errcode = '22023';
  end if;

  select k.answers into v_keys from public.test_keys k where k.test_id = p_test_id;
  if v_keys is null then
    raise exception 'test_not_ready' using errcode = 'P0002';
  end if;

  if exists (
    select 1
    from jsonb_each(p_answers) as e (qid, val)
    where not (v_keys ? e.qid)
       or jsonb_typeof(e.val) <> 'string'
       or char_length(e.val #>> '{}') > 200
  ) then
    raise exception 'invalid_answers' using errcode = '22023';
  end if;
end;
$$;

-- Scores an open attempt against test_keys and closes it. Band is only set for full tests.
create function private.score_attempt(p_attempt_id uuid, p_answers jsonb, p_status text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_att  public.attempts;
  v_test public.tests;
  v_raw  int;
  v_band numeric(2, 1);
begin
  select * into v_att from public.attempts a where a.id = p_attempt_id for update;
  select * into v_test from public.tests t where t.id = v_att.test_id;

  select count(*) filter (
           where p_answers ? e.qid
             and exists (
               select 1
               from jsonb_array_elements_text(e.accepted) as x (v)
               where private.norm(x.v) = private.norm(p_answers ->> e.qid)
             )
         )
    into v_raw
  from public.test_keys k
  cross join lateral jsonb_each(k.answers) as e (qid, accepted)
  where k.test_id = v_att.test_id;

  if v_test.mode = 'full' then
    select b.band into v_band
    from public.band_tables b
    where b.skill = v_test.skill and b.module = v_test.module and b.min_raw <= v_raw
    order by b.min_raw desc
    limit 1;
  end if;

  update public.attempts
     set answers      = p_answers,
         status       = p_status,
         raw          = v_raw,
         band         = v_band,
         submitted_at = now(),
         updated_at   = now(),
         version      = version + 1
   where id = p_attempt_id;
end;
$$;

-- Result and per-question review of a closed attempt. Callers must check ownership first.
create function private.build_review(p_attempt_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'attempt_id', a.id,
    'status',     a.status,
    'raw',        a.raw,
    'band',       a.band,
    'total',      (select count(*) from jsonb_object_keys(k.answers)),
    'review', (
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'id',          e.qid,
            'given',       a.answers -> e.qid,
            'accepted',    e.accepted,
            'correct',     (a.answers ? e.qid and exists (
                             select 1
                             from jsonb_array_elements_text(e.accepted) as x (v)
                             where private.norm(x.v) = private.norm(a.answers ->> e.qid))),
            'explanation', k.explanations -> e.qid
          )
          order by (case when e.qid ~ '^[0-9]+$' then e.qid::int end), e.qid
        ),
        '[]'::jsonb)
      from jsonb_each(k.answers) as e (qid, accepted)
    )
  )
  from public.attempts a
  join public.test_keys k on k.test_id = a.test_id
  where a.id = p_attempt_id;
$$;

-- ---------------------------------------------------------------------------------------------
-- Student RPCs: the only write path for attempts
-- ---------------------------------------------------------------------------------------------

-- Starts a test, or resumes the open attempt. An open attempt past its deadline is closed as
-- 'expired' (scored on its last saved draft) and a fresh attempt is created.
create function public.start_attempt(p_test_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_test public.tests;
  v_att  public.attempts;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if not public.is_active() then
    raise exception 'access_denied' using errcode = '42501';
  end if;

  select * into v_test from public.tests t where t.id = p_test_id and t.published;
  if not found then
    raise exception 'test_not_found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.test_keys k where k.test_id = p_test_id) then
    raise exception 'test_not_ready' using errcode = 'P0002';
  end if;

  select * into v_att
  from public.attempts a
  where a.user_id = v_uid and a.test_id = p_test_id and a.status = 'in_progress'
  for update;

  if found and v_att.deadline_at < now() then
    perform private.score_attempt(v_att.id, v_att.answers, 'expired');
    v_att := null;
  end if;

  if v_att.id is null then
    begin
      insert into public.attempts (user_id, test_id, deadline_at)
      values (v_uid, p_test_id, now() + make_interval(mins => v_test.duration_min) + interval '30 seconds')
      returning * into v_att;
    exception when unique_violation then
      -- a concurrent start won the race: resume that attempt
      select * into v_att
      from public.attempts a
      where a.user_id = v_uid and a.test_id = p_test_id and a.status = 'in_progress';
    end;
  end if;

  return jsonb_build_object(
    'attempt_id',  v_att.id,
    'version',     v_att.version,
    'answers',     v_att.answers,
    'deadline_at', v_att.deadline_at,
    'remaining_s', greatest(0, least(v_test.duration_min * 60,
                                     floor(extract(epoch from (v_att.deadline_at - now())))::int))
  );
end;
$$;

-- Replaces the stored draft. The caller must hold the current version; a stale tab gets 40001.
create function public.save_draft(p_attempt_id uuid, p_answers jsonb, p_expected_version int)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_att public.attempts;
  v_ver int;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if not public.is_active() then
    raise exception 'access_denied' using errcode = '42501';
  end if;

  select * into v_att
  from public.attempts a
  where a.id = p_attempt_id and a.user_id = v_uid
  for update;
  if not found then
    raise exception 'attempt_not_found' using errcode = 'P0002';
  end if;
  if v_att.status <> 'in_progress' then
    raise exception 'attempt_closed' using errcode = '55000';
  end if;
  if now() > v_att.deadline_at then
    raise exception 'deadline_passed' using errcode = '55000';
  end if;
  if v_att.version is distinct from p_expected_version then
    raise exception 'version_conflict' using errcode = '40001';
  end if;

  perform private.validate_answers(v_att.test_id, p_answers);

  update public.attempts
     set answers = p_answers, version = version + 1, updated_at = now()
   where id = v_att.id
  returning version into v_ver;

  return jsonb_build_object(
    'version',     v_ver,
    'remaining_s', greatest(0, floor(extract(epoch from (v_att.deadline_at - now())))::int)
  );
end;
$$;

-- Scores and closes the attempt. Idempotent: a closed attempt just returns its stored review.
-- On time: scored on p_answers ('submitted'). Late: scored on the last saved draft ('expired').
create function public.submit_attempt(p_attempt_id uuid, p_answers jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_att public.attempts;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if not public.is_active() then
    raise exception 'access_denied' using errcode = '42501';
  end if;

  select * into v_att
  from public.attempts a
  where a.id = p_attempt_id and a.user_id = v_uid
  for update;
  if not found then
    raise exception 'attempt_not_found' using errcode = 'P0002';
  end if;

  if v_att.status <> 'in_progress' then
    return private.build_review(v_att.id);
  end if;

  if now() <= v_att.deadline_at then
    perform private.validate_answers(v_att.test_id, p_answers);
    perform private.score_attempt(v_att.id, p_answers, 'submitted');
  else
    perform private.score_attempt(v_att.id, v_att.answers, 'expired');
  end if;

  return private.build_review(v_att.id);
end;
$$;

-- Review of an attempt that is already closed (history screen).
create function public.get_attempt_review(p_attempt_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_att public.attempts;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if not public.is_active() then
    raise exception 'access_denied' using errcode = '42501';
  end if;

  select * into v_att
  from public.attempts a
  where a.id = p_attempt_id and a.user_id = v_uid;
  if not found then
    raise exception 'attempt_not_found' using errcode = 'P0002';
  end if;
  if v_att.status = 'in_progress' then
    raise exception 'attempt_not_closed' using errcode = '55000';
  end if;

  return private.build_review(v_att.id);
end;
$$;

-- Students may change only their display name and language; role/status stay admin-only.
create function public.update_my_profile(p_full_name text, p_lang text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_name text := btrim(coalesce(p_full_name, ''));
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if char_length(v_name) not between 1 and 120 or p_lang is null or p_lang not in ('ru', 'kz') then
    raise exception 'invalid_profile' using errcode = '22023';
  end if;

  update public.profiles set full_name = v_name, lang = p_lang where id = v_uid;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Admin helpers: run from the Supabase SQL editor (role postgres). Not granted to any API role,
-- and they also refuse to run when a user JWT is present.
-- ---------------------------------------------------------------------------------------------

create function private.admin_activate(p_email text, p_until date default null)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is not null then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  update public.profiles p
     set status = 'active', access_until = p_until
    from auth.users u
   where u.id = p.id and lower(u.email) = lower(btrim(p_email));
  if not found then
    raise exception 'user_not_found' using errcode = 'P0002';
  end if;
end;
$$;

create function private.admin_suspend(p_email text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is not null then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  update public.profiles p
     set status = 'suspended'
    from auth.users u
   where u.id = p.id and lower(u.email) = lower(btrim(p_email));
  if not found then
    raise exception 'user_not_found' using errcode = 'P0002';
  end if;
end;
$$;

create function private.admin_make_admin(p_email text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is not null then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  update public.profiles p
     set role = 'admin', status = 'active', access_until = null
    from auth.users u
   where u.id = p.id and lower(u.email) = lower(btrim(p_email));
  if not found then
    raise exception 'user_not_found' using errcode = 'P0002';
  end if;
end;
$$;

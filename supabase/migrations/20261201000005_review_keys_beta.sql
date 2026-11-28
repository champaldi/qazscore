-- Phase 2 / 5: fixes from the pre-frontend audit. Apply after 01-04; do not edit those (already hosted).
--   1. Accepted answers and explanations are never in the submit response. get_attempt_review shows
--      them only for tests where an admin set tests.show_answers = true.
--   2. A full test cannot be started or submitted unless its key has exactly questions 1..40, each
--      with at least one non-empty accepted answer. Part tests are unchanged.
--   3. A repeated beta email is skipped by a trigger: a plain POST /rest/v1/beta_requests
--      (Prefer: return=minimal) answers 201 for new and repeated emails alike.

-- 1. Answer reveal ------------------------------------------------------------------------------

alter table public.tests add column show_answers boolean not null default false;

drop function private.build_review(uuid);

-- Result and per-question review of a closed attempt. Callers must check ownership first.
create function private.build_review(p_attempt_id uuid, p_reveal boolean)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'attempt_id',    a.id,
    'status',        a.status,
    'raw',           a.raw,
    'band',          a.band,
    'answers_shown', p_reveal,
    'total',         (select count(*) from jsonb_object_keys(k.answers)),
    'review', (
      select coalesce(
        jsonb_agg(
          jsonb_build_object(
            'id',      e.qid,
            'given',   a.answers -> e.qid,
            'correct', (a.answers ? e.qid and exists (
                         select 1
                         from jsonb_array_elements_text(e.accepted) as x (v)
                         where private.norm(x.v) = private.norm(a.answers ->> e.qid)))
          )
          || case when p_reveal
                  then jsonb_build_object('accepted', e.accepted, 'explanation', k.explanations -> e.qid)
                  else '{}'::jsonb end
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

-- 2. Key readiness --------------------------------------------------------------------------------

-- True when the test has a key, and for full tests the key is exactly questions 1..40, each with a
-- non-empty array of non-empty strings.
create function private.key_ready(p_test_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.test_keys k
    join public.tests t on t.id = k.test_id
    where k.test_id = p_test_id
      and (
        t.mode <> 'full'
        or (
          (select count(*) from jsonb_object_keys(k.answers)) = 40
          and (select count(*)
               from jsonb_each(k.answers) as e (qid, accepted)
               where e.qid ~ '^([1-9]|[1-3][0-9]|40)$'
                 -- case, not and: Postgres may evaluate and-ed terms in any order
                 and case when jsonb_typeof(e.accepted) <> 'array' then false
                          else jsonb_array_length(e.accepted) > 0
                               and not exists (
                                 select 1 from jsonb_array_elements(e.accepted) as x (v)
                                 where jsonb_typeof(x.v) <> 'string' or btrim(x.v #>> '{}') = '')
                     end) = 40
        )
      )
  );
$$;

-- Same as in 03, except: the key check uses private.key_ready.
create or replace function public.start_attempt(p_test_id uuid)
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
  if not private.key_ready(p_test_id) then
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

-- Same as in 03, except: refuses a test whose key is not ready, and never reveals answers.
create or replace function public.submit_attempt(p_attempt_id uuid, p_answers jsonb)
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
    return private.build_review(v_att.id, false);
  end if;
  if not private.key_ready(v_att.test_id) then
    raise exception 'test_not_ready' using errcode = 'P0002';
  end if;

  if now() <= v_att.deadline_at then
    perform private.validate_answers(v_att.test_id, p_answers);
    perform private.score_attempt(v_att.id, p_answers, 'submitted');
  else
    perform private.score_attempt(v_att.id, v_att.answers, 'expired');
  end if;

  return private.build_review(v_att.id, false);
end;
$$;

-- Same as in 03, except: answers are revealed only when the test allows it.
create or replace function public.get_attempt_review(p_attempt_id uuid)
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

  return private.build_review(
    v_att.id,
    coalesce((select t.show_answers from public.tests t where t.id = v_att.test_id), false)
  );
end;
$$;

-- New functions in `private` get PUBLIC execute by default; 04's revoke only covered existing ones.
revoke all on function private.build_review(uuid, boolean) from public, anon, authenticated;
revoke all on function private.key_ready(uuid)             from public, anon, authenticated;

-- 3. Repeated beta emails are skipped quietly -----------------------------------------------------

-- A repeated email (any case) inserts nothing and the request still succeeds, so the landing form
-- gets the same result for new and known emails. The unique index from 01 stays as the guarantee;
-- shortcut: two inserts of one new email in the same instant can still hit it (409), retry is safe.
create function private.skip_duplicate_beta_request()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.beta_requests b where lower(b.email) = lower(new.email)) then
    return null;
  end if;
  return new;
end;
$$;
revoke all on function private.skip_duplicate_beta_request() from public, anon, authenticated;

create trigger beta_requests_skip_duplicate
  before insert on public.beta_requests
  for each row execute function private.skip_duplicate_beta_request();

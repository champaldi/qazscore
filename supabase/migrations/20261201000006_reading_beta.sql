-- Closed beta, step 4: Reading levels, evidence, per-item responses and Guided Training.
-- Apply after 01-05; do not edit those. Rules: Closed-Beta Spec sections 3 and 6 (step 4).
--   * Level 1 (Guided Training) items are answered one by one through check_item. Levels 2-3 use
--     attempts (start_attempt / save_draft / submit_attempt). Transfer-pool sets are only served
--     through check_item, never as an attempt.
--   * Evidence (1-2 sentence ids) is collected at Levels 1-2; Level 3 and older tests take none.
--   * Every answered item becomes one row in item_responses, written only by these functions.
--     first_ever marks a student's first answer to an item; metrics count only those rows.
--   * Answers, evidence keys, error codes and explanations are revealed only after an attempt closes
--     (and in check_item after the last try). Tests without a level keep the show_answers rule of 05.
--   * Once a test has attempts or responses, its content and key are frozen (only published and
--     show_answers may change). Corrections become a new slug.

-- 1. Columns and guards ------------------------------------------------------------------------

alter table public.tests
  add column level int check (level between 1 and 3),   -- null: older tests (full mocks, part tests)
  add column pool  text not null default 'main' check (pool in ('main', 'transfer')),
  add constraint tests_transfer_is_level1 check (pool = 'main' or level = 1),
  -- QA fixtures may exist unpublished in local tests; nobody can publish one
  add constraint tests_no_published_fixture check (not (published and slug like 'qa-fixture-%'));

-- meta: {item id: {type, evidence, subskill, option_errors, hint, explain, transfer_to}} (scripts/load-reading.mjs)
alter table public.test_keys
  add column meta jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object');

-- evidence: {item id: [sentence id, ...]}, saved with the answers
alter table public.attempts
  add column evidence jsonb not null default '{}'::jsonb check (jsonb_typeof(evidence) = 'object');

-- 2. Per-item responses ------------------------------------------------------------------------

create table public.item_responses (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  test_id     uuid not null references public.tests (id) on delete restrict,
  item_id     text not null check (char_length(item_id) between 1 and 40),
  attempt_id  uuid references public.attempts (id) on delete cascade,   -- null for check_item tries
  kind        text not null check (kind in ('set', 'guided', 'transfer')),
  try_no      smallint not null default 1 check (try_no in (1, 2)),
  answer      text check (char_length(answer) <= 200),                  -- null: left blank
  evidence    jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence) = 'array'),
  correct     boolean not null,
  evidence_ok boolean,                                                  -- null where evidence is not collected
  error_code  text,                                                     -- trap code of the chosen wrong option
  first_ever  boolean not null,
  elapsed_ms  int check (elapsed_ms between 0 and 86400000),            -- time on the item, from the client
  created_at  timestamptz not null default now(),
  check ((kind = 'set') = (attempt_id is not null)),
  check (kind = 'set' or try_no = 1 or first_ever = false)
);

-- shortcut: two simultaneous first answers to one item raise 23505 instead of waiting; a retry is safe
create unique index item_responses_first_ever on public.item_responses (user_id, test_id, item_id) where first_ever;
create unique index item_responses_per_attempt on public.item_responses (attempt_id, item_id) where attempt_id is not null;
create unique index item_responses_per_try on public.item_responses (user_id, test_id, item_id, try_no) where attempt_id is null;
create index item_responses_user_created on public.item_responses (user_id, created_at);

alter table public.item_responses enable row level security;
grant select on public.item_responses to authenticated;   -- no insert/update/delete: definer functions only

create policy item_responses_select on public.item_responses
  for select to authenticated
  using (
    (user_id = (select auth.uid()) and (select public.is_active()))
    or (select public.is_admin())
  );

-- 3. Internal helpers --------------------------------------------------------------------------

create function private.is_correct(p_accepted jsonb, p_answer text)
returns boolean
language sql immutable set search_path = ''
as $$
  select p_answer is not null and exists (
    select 1 from jsonb_array_elements_text(p_accepted) as x (v)
    where private.norm(x.v) = private.norm(p_answer));
$$;

-- Evidence is valid when at least one selected sentence is in the key's evidence list.
create function private.evidence_ok(p_meta jsonb, p_evidence jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select exists (
    select 1 from jsonb_array_elements_text(coalesce(p_evidence, '[]'::jsonb)) as x (v)
    where coalesce(p_meta -> 'evidence', '[]'::jsonb) ? x.v);
$$;

-- Trap code of a wrong answer: its own code, else the Headings "default", else ERR-UNCL.
-- Null for a blank answer or a test without meta.
create function private.error_code(p_meta jsonb, p_answer text)
returns text
language sql immutable set search_path = ''
as $$
  select case
    when jsonb_typeof(p_meta -> 'option_errors') is distinct from 'object' or btrim(coalesce(p_answer, '')) = '' then null
    else coalesce(
      (select e.value from jsonb_each_text(p_meta -> 'option_errors') as e (key, value)
       where e.key <> 'default' and private.norm(e.key) = private.norm(p_answer) limit 1),
      p_meta -> 'option_errors' ->> 'default',
      'ERR-UNCL')
  end;
$$;

-- One item's selected sentences: p_min..2 distinct ids of this passage (Levels 1-2), none otherwise.
-- Headings items may only cite sentences of their own paragraph.
create function private.check_evidence(p_test_id uuid, p_item_id text, p_evidence jsonb, p_min int)
returns void
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_test public.tests;
  v_max  int;
  v_para text;
begin
  select * into v_test from public.tests t where t.id = p_test_id;
  v_max := case when v_test.level in (1, 2) then 2 else 0 end;

  if p_evidence is null or jsonb_typeof(p_evidence) <> 'array'
     or jsonb_array_length(p_evidence) < p_min or jsonb_array_length(p_evidence) > v_max then
    raise exception 'invalid_evidence' using errcode = '22023';
  end if;
  if jsonb_array_length(p_evidence) = 0 then
    return;
  end if;

  select i ->> 'paragraph' into v_para
  from jsonb_array_elements(v_test.content -> 'groups') as g (grp)
  cross join lateral jsonb_array_elements(g.grp -> 'items') as i
  where i ->> 'id' = p_item_id
  limit 1;

  if (select count(distinct x.v) from jsonb_array_elements(p_evidence) as x (v)) <> jsonb_array_length(p_evidence)
     or exists (
       select 1 from jsonb_array_elements(p_evidence) as x (v)
       where jsonb_typeof(x.v) <> 'string'
          or not exists (
            select 1
            from jsonb_array_elements(v_test.content -> 'passage' -> 'paragraphs') as p (para)
            cross join lateral jsonb_array_elements(p.para -> 'sentences') as s
            where s ->> 'id' = x.v #>> '{}' and (v_para is null or p.para ->> 'id' = v_para))) then
    raise exception 'invalid_evidence' using errcode = '22023';
  end if;
end;
$$;

-- An attempt's evidence object: {known item id: [sentence ids]}, each item checked as above.
create function private.validate_evidence(p_test_id uuid, p_evidence jsonb)
returns void
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_keys jsonb;
  v_item text;
  v_ids  jsonb;
begin
  if p_evidence is null or jsonb_typeof(p_evidence) <> 'object' then
    raise exception 'invalid_evidence' using errcode = '22023';
  end if;
  if octet_length(p_evidence::text) > 10000 then
    raise exception 'evidence_too_large' using errcode = '22023';
  end if;
  select k.answers into v_keys from public.test_keys k where k.test_id = p_test_id;
  for v_item, v_ids in select e.key, e.value from jsonb_each(p_evidence) as e loop
    if v_keys is null or not (v_keys ? v_item) then
      raise exception 'invalid_evidence' using errcode = '22023';
    end if;
    perform private.check_evidence(p_test_id, v_item, v_ids, 0);
  end loop;
end;
$$;

-- Same as in 05, plus: leveled tests need meta for every key item with a non-empty evidence list,
-- and Level 1 items need a hint.
create or replace function private.key_ready(p_test_id uuid)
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
      and (
        t.level is null
        or not exists (
          select 1 from jsonb_object_keys(k.answers) as q (qid)
          where case when jsonb_typeof(k.meta -> q.qid -> 'evidence') is distinct from 'array' then true
                     else jsonb_array_length(k.meta -> q.qid -> 'evidence') = 0
                          or (t.level = 1 and btrim(coalesce(k.meta -> q.qid ->> 'hint', '')) = '')
                end)
      )
  );
$$;

-- Same as in 03, plus: writes one item_responses row per key item and takes raw from them.
-- Evidence comes from the attempt row (callers store it first).
create or replace function private.score_attempt(p_attempt_id uuid, p_answers jsonb, p_status text)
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

  insert into public.item_responses
    (user_id, test_id, item_id, attempt_id, kind, answer, evidence, correct, evidence_ok, error_code, first_ever)
  select v_att.user_id, v_att.test_id, e.qid, v_att.id, 'set',
         nullif(btrim(p_answers ->> e.qid), ''),
         coalesce(v_att.evidence -> e.qid, '[]'::jsonb),
         c.ok,
         case when v_test.level in (1, 2) then private.evidence_ok(k.meta -> e.qid, v_att.evidence -> e.qid) end,
         case when not c.ok then private.error_code(k.meta -> e.qid, p_answers ->> e.qid) end,
         not exists (select 1 from public.item_responses r
                     where r.user_id = v_att.user_id and r.test_id = v_att.test_id and r.item_id = e.qid)
  from public.test_keys k
  cross join lateral jsonb_each(k.answers) as e (qid, accepted)
  cross join lateral (select private.is_correct(e.accepted, p_answers ->> e.qid) as ok) as c
  where k.test_id = v_att.test_id;

  select count(*) filter (where r.correct) into v_raw from public.item_responses r where r.attempt_id = v_att.id;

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

-- Same as in 05, plus: the student's evidence per item; with p_reveal, leveled tests also get the
-- type, key evidence, evidence judgement, error code and the full explanation.
create or replace function private.build_review(p_attempt_id uuid, p_reveal boolean)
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
            'id',             e.qid,
            'given',          a.answers -> e.qid,
            'given_evidence', coalesce(a.evidence -> e.qid, '[]'::jsonb),
            'correct',        private.is_correct(e.accepted, a.answers ->> e.qid)
          )
          || case when not p_reveal then '{}'::jsonb
                  else jsonb_build_object('accepted', e.accepted, 'explanation', k.explanations -> e.qid)
                       || case when k.meta ? e.qid
                               then jsonb_build_object(
                                      'type',         k.meta -> e.qid -> 'type',
                                      'key_evidence', k.meta -> e.qid -> 'evidence',
                                      'explain',      k.meta -> e.qid -> 'explain',
                                      'evidence_ok',  r.evidence_ok,
                                      'error_code',   r.error_code)
                               else '{}'::jsonb end
             end
          order by (case when e.qid ~ '^[0-9]+$' then e.qid::int end), e.qid
        ),
        '[]'::jsonb)
      from jsonb_each(k.answers) as e (qid, accepted)
      left join public.item_responses r on r.attempt_id = a.id and r.item_id = e.qid
    )
  )
  from public.attempts a
  join public.test_keys k on k.test_id = a.test_id
  where a.id = p_attempt_id;
$$;

-- 4. Student RPCs --------------------------------------------------------------------------------

-- Same as in 05, except: Level 1 and transfer-pool tests are refused (check_item serves them), and
-- the saved evidence is returned with the answers.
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
  if v_test.level = 1 or v_test.pool <> 'main' then
    raise exception 'use_check_item' using errcode = '22023';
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
    'evidence',    v_att.evidence,
    'deadline_at', v_att.deadline_at,
    'remaining_s', greatest(0, least(v_test.duration_min * 60,
                                     floor(extract(epoch from (v_att.deadline_at - now())))::int))
  );
end;
$$;

-- New signatures: evidence travels with the answers.
drop function public.save_draft(uuid, jsonb, int);
drop function public.submit_attempt(uuid, jsonb);

-- Same as in 03, plus evidence (validated and stored with the draft).
create function public.save_draft(p_attempt_id uuid, p_answers jsonb, p_evidence jsonb, p_expected_version int)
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
  perform private.validate_evidence(v_att.test_id, p_evidence);

  update public.attempts
     set answers = p_answers, evidence = p_evidence, version = version + 1, updated_at = now()
   where id = v_att.id
  returning version into v_ver;

  return jsonb_build_object(
    'version',     v_ver,
    'remaining_s', greatest(0, floor(extract(epoch from (v_att.deadline_at - now())))::int)
  );
end;
$$;

-- Same as in 05, plus evidence. On time: scored on p_answers and p_evidence ('submitted'). Late:
-- scored on the last saved draft ('expired'). The response reveals the key for leveled tests only.
create function public.submit_attempt(p_attempt_id uuid, p_answers jsonb, p_evidence jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_att    public.attempts;
  v_reveal boolean;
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
  select t.level is not null into v_reveal from public.tests t where t.id = v_att.test_id;

  if v_att.status <> 'in_progress' then
    return private.build_review(v_att.id, v_reveal);
  end if;
  if not private.key_ready(v_att.test_id) then
    raise exception 'test_not_ready' using errcode = 'P0002';
  end if;

  if now() <= v_att.deadline_at then
    perform private.validate_answers(v_att.test_id, p_answers);
    perform private.validate_evidence(v_att.test_id, p_evidence);
    update public.attempts set evidence = p_evidence where id = v_att.id;
    perform private.score_attempt(v_att.id, p_answers, 'submitted');
  else
    perform private.score_attempt(v_att.id, v_att.answers, 'expired');
  end if;

  return private.build_review(v_att.id, v_reveal);
end;
$$;

-- Same as in 05, except: leveled tests always reveal after close; other tests keep show_answers.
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
    coalesce((select t.level is not null or t.show_answers from public.tests t where t.id = v_att.test_id), false)
  );
end;
$$;

-- Guided Training (Level 1, main or transfer pool): one item, answer + 1-2 evidence sentences.
-- Try 1 wrong: only the hint. Try 1 right or try 2: the full key and explanation, plus the
-- near-transfer item if the student has never answered it. No try after a right answer or a second try.
create function public.check_item(p_test_id uuid, p_item_id text, p_answer text, p_evidence jsonb, p_elapsed_ms int)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid      uuid := (select auth.uid());
  v_test     public.tests;
  v_accepted jsonb;
  v_meta     jsonb;
  v_tries    int;
  v_done     boolean;
  v_correct  boolean;
  v_code     text;
  v_ev_ok    boolean;
  v_target   public.tests;
  v_t_item   text;
  v_transfer jsonb;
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
  if v_test.level is distinct from 1 then
    raise exception 'not_guided' using errcode = '22023';
  end if;
  if not private.key_ready(p_test_id) then
    raise exception 'test_not_ready' using errcode = 'P0002';
  end if;

  select k.answers -> p_item_id, k.meta -> p_item_id into v_accepted, v_meta
  from public.test_keys k where k.test_id = p_test_id;
  if v_accepted is null then
    raise exception 'item_not_found' using errcode = 'P0002';
  end if;
  if btrim(coalesce(p_answer, '')) = '' or char_length(p_answer) > 200 then
    raise exception 'invalid_answers' using errcode = '22023';
  end if;
  perform private.check_evidence(p_test_id, p_item_id, p_evidence, 1);
  if p_elapsed_ms is not null and p_elapsed_ms not between 0 and 86400000 then
    raise exception 'invalid_elapsed' using errcode = '22023';
  end if;

  -- one student, one item at a time: tries are counted and written without races
  perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_test_id::text || p_item_id, 0));

  select count(*), coalesce(bool_or(r.correct), false) into v_tries, v_done
  from public.item_responses r
  where r.user_id = v_uid and r.test_id = p_test_id and r.item_id = p_item_id and r.attempt_id is null;
  if v_done or v_tries >= 2 then
    raise exception 'item_done' using errcode = '55000';
  end if;

  v_correct := private.is_correct(v_accepted, p_answer);
  v_ev_ok := private.evidence_ok(v_meta, p_evidence);
  v_code := case when not v_correct then private.error_code(v_meta, p_answer) end;

  insert into public.item_responses
    (user_id, test_id, item_id, kind, try_no, answer, evidence, correct, evidence_ok, error_code, first_ever, elapsed_ms)
  values (
    v_uid, p_test_id, p_item_id,
    case when v_test.pool = 'transfer' then 'transfer' else 'guided' end,
    v_tries + 1, btrim(p_answer), p_evidence, v_correct, v_ev_ok, v_code,
    not exists (select 1 from public.item_responses r
                where r.user_id = v_uid and r.test_id = p_test_id and r.item_id = p_item_id),
    p_elapsed_ms);

  if v_tries = 0 and not v_correct then
    return jsonb_build_object('try', 1, 'correct', false, 'done', false, 'hint', v_meta ->> 'hint');
  end if;

  -- near transfer: "slug#item" in a published Level 1 transfer-pool set the student never answered
  if v_test.pool = 'main' and position('#' in coalesce(v_meta ->> 'transfer_to', '')) > 0 then
    v_t_item := substr(v_meta ->> 'transfer_to', position('#' in v_meta ->> 'transfer_to') + 1);
    select * into v_target from public.tests t
    where t.slug = split_part(v_meta ->> 'transfer_to', '#', 1) and t.published and t.pool = 'transfer' and t.level = 1;
    if found and not exists (
      select 1 from public.item_responses r
      where r.user_id = v_uid and r.test_id = v_target.id and r.item_id = v_t_item
    ) then
      v_transfer := jsonb_build_object('test_id', v_target.id, 'slug', v_target.slug, 'item_id', v_t_item);
    end if;
  end if;

  return jsonb_build_object(
    'try',            v_tries + 1,
    'correct',        v_correct,
    'done',           true,
    'accepted',       v_accepted,
    'given_evidence', p_evidence,
    'key_evidence',   v_meta -> 'evidence',
    'evidence_ok',    v_ev_ok,
    'error_code',     v_code,
    'explain',        v_meta -> 'explain',
    'transfer',       v_transfer
  );
end;
$$;

-- 5. Frozen content once used ---------------------------------------------------------------------

create function private.refuse_used_test_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_test uuid;
begin
  -- separate branches: plpgsql fails on a field the row type does not have, even in an unused case arm
  if tg_table_name = 'tests' then
    v_test := old.id;
  else
    v_test := old.test_id;
  end if;
  if not exists (select 1 from public.attempts a where a.test_id = v_test)
     and not exists (select 1 from public.item_responses r where r.test_id = v_test) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_table_name = 'tests' then
    if (to_jsonb(new) - 'published' - 'show_answers') is distinct from (to_jsonb(old) - 'published' - 'show_answers') then
      raise exception 'test_in_use' using errcode = '55000',
        hint = 'Students have answered this test. Publish a corrected copy under a new slug and unpublish this one.';
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' or to_jsonb(new) is distinct from to_jsonb(old) then
    raise exception 'test_in_use' using errcode = '55000',
      hint = 'Students have answered this test. Publish a corrected copy under a new slug and unpublish this one.';
  end if;
  return new;
end;
$$;

create trigger tests_frozen_when_used
  before update on public.tests
  for each row execute function private.refuse_used_test_change();

create trigger test_keys_frozen_when_used
  before update or delete on public.test_keys
  for each row execute function private.refuse_used_test_change();

-- 6. Privileges ---------------------------------------------------------------------------------------

revoke all on function public.save_draft(uuid, jsonb, jsonb, int)              from public, anon, authenticated;
revoke all on function public.submit_attempt(uuid, jsonb, jsonb)               from public, anon, authenticated;
revoke all on function public.check_item(uuid, text, text, jsonb, int)         from public, anon, authenticated;
revoke all on function private.is_correct(jsonb, text)                         from public, anon, authenticated;
revoke all on function private.evidence_ok(jsonb, jsonb)                       from public, anon, authenticated;
revoke all on function private.error_code(jsonb, text)                         from public, anon, authenticated;
revoke all on function private.check_evidence(uuid, text, jsonb, int)          from public, anon, authenticated;
revoke all on function private.validate_evidence(uuid, jsonb)                  from public, anon, authenticated;
revoke all on function private.refuse_used_test_change()                       from public, anon, authenticated;

grant execute on function public.save_draft(uuid, jsonb, jsonb, int)      to authenticated;
grant execute on function public.submit_attempt(uuid, jsonb, jsonb)       to authenticated;
grant execute on function public.check_item(uuid, text, text, jsonb, int) to authenticated;

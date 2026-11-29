-- Closed beta: transfer-pool content is reachable only after check_item offered it.
-- Apply after 01-06; do not edit those.
--   * Students read only published main-pool tests. Transfer-pool sets are no longer readable through the
--     tests table (also not through joins or policies that look tests up with the student's rights).
--   * A transfer item is "offered" when the student has finished (right answer, or two tries) a Level 1
--     main-pool source item whose key links to it (test_keys.meta -> transfer_to). Only check_item can finish an
--     item, so this is exactly the condition under which check_item offers the transfer item.
--   * get_transfer_item returns that one item's public content, rebuilt field by field from an allow-list.
--   * resume_transfer lets the Level 1 screen find, after a reload, the transfer item it was offered for one
--     source set and has not finished. It returns at most one item, only for that set, only for the caller.
--   * check_item refuses a transfer-pool item until it is offered. Everything else in check_item is unchanged.
--   * Every refusal for transfer content is the same error, so it never confirms whether a transfer exists.

-- 1. Students see published main-pool tests only (admins still see every test) -------------------------

alter policy tests_select on public.tests
  using ((published and pool = 'main' and (select public.is_active())) or (select public.is_admin()));

-- 2. Offer check ---------------------------------------------------------------------------------------------

-- True when p_user finished a Level 1 item through check_item: a right answer, or two tries.
create function private.item_finished(p_user uuid, p_test_id uuid, p_item_id text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(bool_or(r.correct) or count(*) >= 2, false)
  from public.item_responses r
  where r.user_id = p_user and r.test_id = p_test_id and r.item_id = p_item_id and r.attempt_id is null;
$$;

-- True when p_user has finished a Level 1 main-pool item that links to item p_item_id of the published Level 1
-- transfer-pool test p_test_id. Only p_user's own responses count.
create function private.transfer_unlocked(p_user uuid, p_test_id uuid, p_item_id text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.tests target
    cross join public.tests src
    join public.test_keys k on k.test_id = src.id
    cross join lateral jsonb_each(k.meta) as m (item_id, item)
    where target.id = p_test_id
      and target.published and target.pool = 'transfer' and target.level = 1
      and src.level = 1 and src.pool = 'main'
      and m.item ->> 'transfer_to' = target.slug || '#' || p_item_id
      and private.item_finished(p_user, src.id, m.item_id)
  );
$$;

-- 3. Transfer content ---------------------------------------------------------------------------------------

-- The offered transfer item as public content: the passage and that one item with its group's instructions
-- and headings. Every level is rebuilt from an allow-list, so even a hand-edited tests.content cannot leak
-- other fields, and nothing is read from test_keys.
create function public.get_transfer_item(p_test_id uuid, p_item_id text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_uid     uuid := (select auth.uid());
  v_content jsonb;
  v_title   text;
  v_group   jsonb;
  v_passage jsonb;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if not public.is_active() then
    raise exception 'access_denied' using errcode = '42501';
  end if;
  if not private.transfer_unlocked(v_uid, p_test_id, p_item_id) then
    raise exception 'transfer_not_available' using errcode = 'P0002';
  end if;

  select t.content, t.title into v_content, v_title from public.tests t where t.id = p_test_id;

  select jsonb_strip_nulls(jsonb_build_object(
           'type',         g.grp -> 'type',
           'instructions', g.grp -> 'instructions',
           'headings',     (select jsonb_agg(jsonb_build_object('id', h -> 'id', 'text', h -> 'text') order by hn)
                            from jsonb_array_elements(case when jsonb_typeof(g.grp -> 'headings') = 'array'
                                                           then g.grp -> 'headings' end) with ordinality as x (h, hn)),
           'items',        jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
                             'id', i.item -> 'id', 'stem', i.item -> 'stem', 'paragraph', i.item -> 'paragraph')))))
    into v_group
  from jsonb_array_elements(v_content -> 'groups') as g (grp)
  cross join lateral jsonb_array_elements(g.grp -> 'items') as i (item)
  where i.item ->> 'id' = p_item_id
  limit 1;
  if v_group is null then
    raise exception 'transfer_not_available' using errcode = 'P0002';
  end if;

  select jsonb_build_object(
           'id',    v_content -> 'passage' -> 'id',
           'title', v_content -> 'passage' -> 'title',
           'paragraphs', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'id', p -> 'id',
                      'sentences', coalesce((
                        select jsonb_agg(jsonb_build_object('id', s -> 'id', 'text', s -> 'text') order by sn)
                        from jsonb_array_elements(p -> 'sentences') with ordinality as y (s, sn)), '[]'::jsonb))
                    order by pn)
             from jsonb_array_elements(v_content -> 'passage' -> 'paragraphs') with ordinality as z (p, pn)), '[]'::jsonb))
    into v_passage;

  return jsonb_build_object(
    'test_id', p_test_id,
    'title',   v_title,
    'content', jsonb_build_object('passage', v_passage, 'groups', jsonb_build_array(v_group))
  );
end;
$$;

-- For the Level 1 screen after a reload: the transfer item the caller was offered from source set p_test_id
-- and has not finished, or null. At most one item, only for a published Level 1 main-pool source set, only from
-- the caller's own finished source items. It returns ids, never content (get_transfer_item does that).
create function public.resume_transfer(p_test_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_res jsonb;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if not public.is_active() then
    raise exception 'access_denied' using errcode = '42501';
  end if;

  select jsonb_build_object(
           'test_id', target.id,
           'item_id', o.target_item,
           'tries',   (select count(*)::int from public.item_responses r
                       where r.user_id = v_uid and r.test_id = target.id and r.item_id = o.target_item and r.attempt_id is null))
    into v_res
  from public.tests src
  join public.test_keys k on k.test_id = src.id
  cross join lateral jsonb_each(k.meta) as m (item_id, item)
  cross join lateral (
    select split_part(m.item ->> 'transfer_to', '#', 1) as target_slug,
           substr(m.item ->> 'transfer_to', position('#' in m.item ->> 'transfer_to') + 1) as target_item
  ) as o
  join public.tests target on target.slug = o.target_slug
  join public.test_keys tk on tk.test_id = target.id
  where src.id = p_test_id and src.published and src.pool = 'main' and src.level = 1
    and position('#' in coalesce(m.item ->> 'transfer_to', '')) > 0
    and target.published and target.pool = 'transfer' and target.level = 1
    and tk.answers ? o.target_item
    and private.item_finished(v_uid, src.id, m.item_id)            -- the caller finished this source item
    and not private.item_finished(v_uid, target.id, o.target_item) -- and has not finished the transfer item
  order by (case when m.item_id ~ '^[0-9]+$' then m.item_id::int end), m.item_id
  limit 1;
  return v_res;
end;
$$;

-- 4. check_item: same as in 06, plus the transfer gate after the level check ----------------------------------

create or replace function public.check_item(p_test_id uuid, p_item_id text, p_answer text, p_evidence jsonb, p_elapsed_ms int)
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
  -- 07: a transfer-pool item only after check_item offered it (its source item is finished)
  if v_test.pool = 'transfer' and not private.transfer_unlocked(v_uid, p_test_id, p_item_id) then
    raise exception 'transfer_not_available' using errcode = 'P0002';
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

-- 5. Privileges ---------------------------------------------------------------------------------------------------
-- check_item keeps its 06 grant (create or replace keeps privileges).

revoke all on function private.item_finished(uuid, uuid, text)     from public, anon, authenticated;
revoke all on function private.transfer_unlocked(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.get_transfer_item(uuid, text)        from public, anon, authenticated;
revoke all on function public.resume_transfer(uuid)                from public, anon, authenticated;
grant execute on function public.get_transfer_item(uuid, text)     to authenticated;
grant execute on function public.resume_transfer(uuid)             to authenticated;

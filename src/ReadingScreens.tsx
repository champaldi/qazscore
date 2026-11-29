// Reading, Levels 2 and 3: set list, test runner (answers, evidence, autosave, server-deadline timer) and review.
// Level 1 (Guided Training, check_item) is step 6.
import { Fragment, useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import taxonomy from "../content/taxonomy.json";
import { Link } from "./Link";
import {
  EVIDENCE_MAX, LEVEL_NAME, OPTIONS, allItems, canCite, clockText, compactEvidence, rpcMessage, sentenceText, toggleEvidence, unansweredCount,
  type Answers, type Content, type Evidence, type Group, type Item,
} from "./reading";

type Nav = (to: string) => void;
type TestRow = { id: string; title: string; level: number; question_count: number };
type AttemptRow = { id: string; test_id: string; status: "in_progress" | "submitted" | "expired"; raw: number | null };
type SaveState = "idle" | "saving" | "saved" | "offline" | "conflict" | "closed";

const DESCRIPTION: Record<number, string> = {
  2: "Вопросы к одному тексту. Отвечай и отмечай предложения, которые подтверждают ответ. Проверка — когда закончишь.",
  3: "Один текст, 12–14 вопросов, 20 минут, без подсказок. Разбор ошибок — после теста.",
};
const narrow = () => matchMedia("(max-width: 860px)").matches;
const errorTitle = (code: string | null | undefined) =>
  code ? ((taxonomy.errors as Record<string, { student: { ru: string } | null }>)[code]?.student?.ru ?? null) : null;

// ---- list ---------------------------------------------------------------------------------------

export function ReadingList({ db, uid, navigate }: { db: SupabaseClient; uid: string; navigate: Nav }) {
  const [data, setData] = useState<{ tests: TestRow[]; attempts: AttemptRow[] } | { error: string }>();

  useEffect(() => {
    // RLS shows only published tests; transfer-pool sets are never listed. Own attempts only (an admin sees all).
    Promise.all([
      db.from("tests").select("id, title, level, question_count").eq("pool", "main").in("level", [2, 3]).order("level").order("title"),
      db.from("attempts").select("id, test_id, status, raw").eq("user_id", uid).order("started_at", { ascending: false }),
    ]).then(([t, a]) =>
      setData(t.error || a.error ? { error: rpcMessage(t.error ?? a.error) } : { tests: t.data as TestRow[], attempts: a.data as AttemptRow[] }));
  }, [db, uid]);

  return (
    <>
      <p className="eyebrow">Reading</p>
      <h1 className="app-h1">Задания</h1>
      {!data ? (
        <p className="section-subtitle" role="status">Загрузка…</p>
      ) : "error" in data ? (
        <p className="field-error" role="alert">{data.error}</p>
      ) : (
        <>
          {[2, 3].map((level) => {
            const tests = data.tests.filter((t) => t.level === level);
            return (
              <section key={level} className="rd-level" aria-labelledby={`level-${level}`}>
                <h2 id={`level-${level}`}>{LEVEL_NAME[level]}</h2>
                <p className="app-muted">{DESCRIPTION[level]}</p>
                {tests.length === 0 ? (
                  <p className="app-muted rd-empty">Заданий пока нет. Мы сообщим, когда они появятся.</p>
                ) : (
                  <ul className="rd-sets">
                    {tests.map((t) => <SetRow key={t.id} test={t} attempts={data.attempts.filter((a) => a.test_id === t.id)} navigate={navigate} />)}
                  </ul>
                )}
              </section>
            );
          })}
          <section className="rd-level" aria-labelledby="level-1">
            <h2 id="level-1">{LEVEL_NAME[1]}</h2>
            <p className="app-muted">По одному вопросу: подсказка, вторая попытка и подробное объяснение. Появится скоро.</p>
          </section>
        </>
      )}
      <div className="app-actions">
        <Link to="/app/" navigate={navigate} className="btn btn-lg btn-secondary">← В кабинет</Link>
      </div>
    </>
  );
}

function SetRow({ test, attempts, navigate }: { test: TestRow; attempts: AttemptRow[]; navigate: Nav }) {
  const open = attempts.find((a) => a.status === "in_progress");
  const last = attempts.find((a) => a.status !== "in_progress");
  return (
    <li className="app-card rd-set">
      <div>
        <h3>{test.title}</h3>
        <p className="app-muted">
          {test.question_count} {plural(test.question_count, "вопрос", "вопроса", "вопросов")}
          {last && ` · последний результат: ${last.raw ?? 0} из ${test.question_count}`}
          {open && " · начато"}
        </p>
      </div>
      <div className="rd-set-actions">
        {last && <Link to={`/app/reading/review/${last.id}`} navigate={navigate} className="btn btn-sm btn-secondary">Разбор</Link>}
        <Link to={`/app/reading/${test.id}`} navigate={navigate} className="btn btn-sm btn-primary">
          {open ? "Продолжить" : last ? "Пройти ещё раз" : "Начать"}
        </Link>
      </div>
    </li>
  );
}

// ---- runner -------------------------------------------------------------------------------------

export function ReadingSet({ db, testId, navigate }: { db: SupabaseClient; testId: string; navigate: Nav }) {
  const [test, setTest] = useState<{ title: string; level: number; content: Content }>();
  const [attempt, setAttempt] = useState<{ id: string; deadline: number }>();
  const [answers, setAnswers] = useState<Answers>({});
  const [evidence, setEvidence] = useState<Evidence>({});
  const [active, setActive] = useState<string | null>(null); // item whose evidence is being chosen
  const [note, setNote] = useState("");
  const [save, setSave] = useState<SaveState>("idle");
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [submitting, setSubmitting] = useState(false);

  const version = useRef(0);
  const dirty = useRef(false);
  const latest = useRef({ answers, evidence });
  const chain = useRef(Promise.resolve());
  const attemptRef = useRef(attempt);
  const submitted = useRef(false);
  latest.current = { answers, evidence };
  attemptRef.current = attempt;

  useEffect(() => {
    let live = true;
    Promise.all([
      db.from("tests").select("title, level, content").eq("id", testId).maybeSingle(),
      db.rpc("start_attempt", { p_test_id: testId }),
    ]).then(([t, s]) => {
      if (!live) return;
      if (t.error || !t.data || s.error) return setError(rpcMessage(s.error ?? t.error ?? { code: "P0002", message: "test_not_found" }));
      version.current = s.data.version;
      setTest(t.data as { title: string; level: number; content: Content });
      setAnswers(s.data.answers ?? {});
      setEvidence(s.data.evidence ?? {});
      // Server says how many seconds are left; counting from the local clock avoids clock skew.
      setAttempt({ id: s.data.attempt_id, deadline: Date.now() + s.data.remaining_s * 1000 });
    });
    return () => {
      live = false;
    };
  }, [db, testId]);

  // One save at a time, always with the latest answers and the current version.
  const flush = () =>
    (chain.current = chain.current.then(async () => {
      const att = attemptRef.current;
      if (!dirty.current || !att || submitted.current) return;
      dirty.current = false;
      setSave("saving");
      const { answers, evidence } = latest.current;
      const { data, error } = await db.rpc("save_draft", {
        p_attempt_id: att.id, p_answers: answers, p_evidence: compactEvidence(evidence), p_expected_version: version.current,
      });
      if (!error) {
        version.current = data.version;
        setSave("saved");
      } else if (/version_conflict/.test(error.message)) {
        setSave("conflict");
      } else if (/deadline_passed|attempt_closed/.test(error.message)) {
        setSave("closed"); // the effect below submits; the server then scores the last saved draft
      } else {
        dirty.current = true;
        setSave("offline");
      }
    }));

  useEffect(() => {
    if (!dirty.current || save === "conflict") return;
    const t = setTimeout(flush, 1200);
    return () => clearTimeout(t);
  }, [answers, evidence]);

  useEffect(() => {
    if (save !== "offline") return;
    const retry = () => void flush();
    const t = setInterval(retry, 15000);
    addEventListener("online", retry);
    return () => {
      clearInterval(t);
      removeEventListener("online", retry);
    };
  }, [save]);

  const timed = test?.level === 3;
  useEffect(() => {
    if (!timed) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [timed]);
  const remaining = attempt ? (attempt.deadline - now) / 1000 : 0;

  async function submit() {
    const att = attemptRef.current;
    if (!att || submitted.current) return;
    submitted.current = true;
    dirty.current = false;
    setSubmitting(true);
    setError("");
    await chain.current; // let a running save finish first
    const { answers, evidence } = latest.current;
    const { error } = await db.rpc("submit_attempt", { p_attempt_id: att.id, p_answers: answers, p_evidence: compactEvidence(evidence) });
    if (error) {
      submitted.current = false;
      setSubmitting(false);
      setError(rpcMessage(error));
      return;
    }
    navigate(`/app/reading/review/${att.id}`);
  }

  useEffect(() => {
    if ((timed && attempt && remaining <= 0) || save === "closed") void submit();
  }, [timed, attempt, remaining <= 0, save]);

  if (error && !test) {
    return (
      <div className="app-card">
        <h1 className="app-h1">Не получилось открыть задание</h1>
        <p className="field-error" role="alert">{error}</p>
        <div className="app-actions">
          <Link to="/app/reading" navigate={navigate} className="btn btn-lg btn-secondary">← К заданиям</Link>
        </div>
      </div>
    );
  }
  if (!test || !attempt) return <p className="section-subtitle" role="status">Загрузка…</p>;

  const content = test.content;
  const withEvidence = test.level === 2;
  const activeItem = allItems(content).find((it) => it.id === active) ?? null;
  const left = unansweredCount(content, answers);

  const setAnswer = (id: string, value: string) => {
    dirty.current = true;
    setAnswers(({ [id]: _old, ...rest }) => (value ? { ...rest, [id]: value } : rest));
  };
  const pick = (sentenceId: string) => {
    if (!activeItem) return;
    const next = toggleEvidence(evidence[activeItem.id] ?? [], sentenceId);
    if (!next) return setNote(`Можно выбрать до ${EVIDENCE_MAX} предложений.`);
    setNote("");
    dirty.current = true;
    setEvidence((e) => ({ ...e, [activeItem.id]: next }));
  };
  const toggleActive = (id: string) => {
    setNote("");
    if (active === id) {
      setActive(null);
      if (narrow()) document.getElementById(`q-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      setActive(id);
      if (narrow()) document.getElementById("passage")?.scrollIntoView({ behavior: "smooth" });
    }
  };

  return (
    <div className="rd-run">
      <div className="rd-top">
        <div className="rd-top-title">
          <p className="eyebrow">{LEVEL_NAME[test.level]}</p>
          <h1>{test.title}</h1>
        </div>
        <div className="rd-top-status">
          {timed && (
            <span className={`rd-timer${remaining < 120 ? " is-low" : ""}`} role="timer" aria-label="Осталось времени">
              {clockText(remaining)}
            </span>
          )}
          <SaveStatus state={save} />
        </div>
      </div>

      <div className="rd-layout">
        <section id="passage" className="app-card rd-passage" aria-label="Текст">
          <h2>{content.passage.title}</h2>
          {content.passage.paragraphs.map((p) => (
            <p key={p.id} className="rd-para">
              <span className="rd-para-id">{p.id}</span>
              {p.sentences.map((s) => {
                const selectable = withEvidence && activeItem && canCite(activeItem, p.id);
                const chosen = Boolean(activeItem && evidence[activeItem.id]?.includes(s.id));
                return (
                  <Fragment key={s.id}>
                    {selectable ? (
                      <button type="button" className={`rd-sent is-pick${chosen ? " is-chosen" : ""}`} aria-pressed={chosen} onClick={() => pick(s.id)}>
                        {s.text}
                      </button>
                    ) : (
                      <span className="rd-sent">{s.text}</span>
                    )}{" "}
                  </Fragment>
                );
              })}
            </p>
          ))}
        </section>

        <section className="rd-questions" aria-label="Вопросы">
          {content.groups.map((g, gi) => (
            <div key={gi} className="app-card rd-group">
              <p className="rd-instr">{g.instructions}</p>
              {g.type === "headings" && (
                <ul className="rd-headings">
                  {g.headings?.map((h) => <li key={h.id}><b>{h.id}</b> {h.text}</li>)}
                </ul>
              )}
              {g.items.map((it) => (
                <div key={it.id} id={`q-${it.id}`} className={`rd-item${active === it.id ? " is-active" : ""}`}>
                  <p className="rd-q"><span className="rd-num">{it.id}</span>{g.type === "headings" ? `Абзац ${it.paragraph}` : it.stem}</p>
                  <AnswerInput group={g} item={it} value={answers[it.id] ?? ""} onChange={(v) => setAnswer(it.id, v)} />
                  {withEvidence && (
                    <div className="rd-proof">
                      <button type="button" className={`btn btn-sm ${active === it.id ? "btn-primary" : "btn-secondary"}`} aria-pressed={active === it.id} onClick={() => toggleActive(it.id)}>
                        {active === it.id ? "Готово" : evidence[it.id]?.length ? "Изменить подтверждение" : "Найти подтверждение"}
                      </button>
                      {active === it.id && (
                        <p className="rd-hint">
                          Нажми на предложение в тексте, которое подтверждает ответ. Можно выбрать до {EVIDENCE_MAX}.
                          {it.paragraph && ` Только из абзаца ${it.paragraph}.`}
                        </p>
                      )}
                      {active === it.id && note && <p className="field-error" role="alert">{note}</p>}
                      {(evidence[it.id]?.length ?? 0) > 0 && (
                        <ul className="rd-chosen" aria-label="Выбранные предложения">
                          {evidence[it.id].map((id) => <li key={id}>{sentenceText(content, id)}</li>)}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))}

          <div className="app-card rd-submit">
            <p className="app-muted">{left === 0 ? "Ответы есть на все вопросы." : `Без ответа: ${left}.`}</p>
            {error && <p className="field-error" role="alert">{error}</p>}
            <button className="btn btn-lg btn-primary" onClick={() => void submit()} disabled={submitting || save === "conflict"}>
              {submitting ? "Проверяем…" : timed ? "Завершить тест" : "Завершить и проверить"}
            </button>
          </div>
        </section>
      </div>

      {withEvidence && activeItem && (
        <div className="rd-mobile-bar" role="status">
          <span>Вопрос {activeItem.id}: выбрано {evidence[activeItem.id]?.length ?? 0} из {EVIDENCE_MAX}{note && ` — ${note}`}</span>
          <button type="button" className="btn btn-sm btn-secondary" onClick={() => toggleActive(activeItem.id)}>Готово</button>
        </div>
      )}
    </div>
  );
}

function AnswerInput({ group, item, value, onChange }: { group: Group; item: Item; value: string; onChange: (v: string) => void }) {
  if (group.type === "headings") {
    return (
      <select className="rd-select" value={value} onChange={(e) => onChange(e.target.value)} aria-label={`Заголовок для абзаца ${item.paragraph}`}>
        <option value="">Выбери заголовок</option>
        {group.headings?.map((h) => <option key={h.id} value={h.id}>{h.id} — {h.text}</option>)}
      </select>
    );
  }
  return (
    <div className="rd-options" role="radiogroup" aria-label={`Ответ на вопрос ${item.id}`}>
      {OPTIONS[group.type].map((o) => (
        <label key={o} className={`rd-opt${value === o ? " is-on" : ""}`}>
          <input type="radio" name={`q-${item.id}`} value={o} checked={value === o} onChange={() => onChange(o)} />
          {o}
        </label>
      ))}
    </div>
  );
}

function SaveStatus({ state }: { state: SaveState }) {
  const text: Record<SaveState, string> = {
    idle: "",
    saving: "Сохраняем…",
    saved: "Сохранено",
    offline: "Нет связи — сохраним, когда интернет вернётся",
    conflict: rpcMessage({ code: "40001", message: "version_conflict" }),
    closed: "Время вышло, проверяем…",
  };
  return <span className={`rd-save${state === "offline" || state === "conflict" ? " is-warn" : ""}`} role="status">{text[state]}</span>;
}

// ---- review -------------------------------------------------------------------------------------

type ReviewItem = {
  id: string;
  given: string | null;
  given_evidence: string[];
  correct: boolean;
  accepted?: string[];
  explanation?: string;
  key_evidence?: string[];
  explain?: { logic: string; evidence_note?: string; paraphrase?: [string, string][] };
  evidence_ok?: boolean | null;
  error_code?: string | null;
};
type Review = { status: string; raw: number; total: number; review: ReviewItem[] };

export function ReadingReview({ db, attemptId, navigate }: { db: SupabaseClient; attemptId: string; navigate: Nav }) {
  const [data, setData] = useState<{ review: Review; testId: string; title: string; level: number; content: Content } | { error: string }>();

  useEffect(() => {
    (async () => {
      const r = await db.rpc("get_attempt_review", { p_attempt_id: attemptId });
      if (r.error) return setData({ error: rpcMessage(r.error) });
      const a = await db.from("attempts").select("test_id").eq("id", attemptId).maybeSingle();
      const t = a.data && (await db.from("tests").select("title, level, content").eq("id", a.data.test_id).maybeSingle());
      if (!t || t.error || !t.data) return setData({ error: rpcMessage(a.error ?? t?.error ?? { code: "P0002", message: "test_not_found" }) });
      setData({ review: r.data as Review, testId: a.data!.test_id, ...(t.data as { title: string; level: number; content: Content }) });
    })();
  }, [db, attemptId]);

  if (!data) return <p className="section-subtitle" role="status">Загрузка…</p>;
  if ("error" in data) {
    return (
      <div className="app-card">
        <h1 className="app-h1">Разбор недоступен</h1>
        <p className="field-error" role="alert">{data.error}</p>
        <div className="app-actions">
          <Link to="/app/reading" navigate={navigate} className="btn btn-lg btn-secondary">← К заданиям</Link>
        </div>
      </div>
    );
  }

  const { review, content, level } = data;
  const groupOf = new Map(content.groups.flatMap((g) => g.items.map((it) => [it.id, { g, it }] as const)));
  const label = (g: Group | undefined, v: string | null | undefined) => {
    if (!v) return "нет ответа";
    const h = g?.type === "headings" ? g.headings?.find((x) => x.id === v) : undefined;
    return h ? `${h.id} — ${h.text}` : v;
  };

  return (
    <>
      <p className="eyebrow">{LEVEL_NAME[level]} · разбор</p>
      <h1 className="app-h1">{data.title}</h1>
      <div className="app-card rd-score">
        <p className="rd-score-num">Правильно: {review.raw} из {review.total}</p>
        {review.status === "expired" && <p className="app-muted">Время вышло: засчитаны ответы, сохранённые до конца времени.</p>}
      </div>

      <ol className="rd-review">
        {review.review.map((q) => {
          const { g, it } = groupOf.get(q.id) ?? {};
          const trap = q.correct ? null : errorTitle(q.error_code);
          const ex = q.explain;
          return (
            <li key={q.id} className={`app-card rd-rev ${q.correct ? "is-ok" : "is-bad"}`}>
              <p className="rd-q"><span className="rd-num">{q.id}</span>{g?.type === "headings" ? `Абзац ${it?.paragraph}` : it?.stem}</p>
              <p>
                <b>{q.correct ? "Верно." : "Неверно."}</b> Твой ответ: {label(g, q.given)}.
                {!q.correct && q.accepted && <> Правильный ответ: <b>{label(g, q.accepted[0])}</b>.</>}
              </p>
              {trap && <p className="rd-trap">На чём легко ошибиться: {trap}</p>}
              {(ex?.logic || q.explanation) && (
                <div>
                  <p className="rd-sub">{q.correct ? "Почему это правильный ответ" : "Почему ответ другой"}</p>
                  <p>{ex?.logic ?? q.explanation}</p>
                  {ex?.evidence_note && <p className="app-muted">{ex.evidence_note}</p>}
                </div>
              )}
              {ex?.paraphrase && ex.paraphrase.length > 0 && (
                <div>
                  <p className="rd-sub">Одна мысль — разные слова</p>
                  <ul className="rd-pairs">{ex.paraphrase.map(([a, b], i) => <li key={i}>«{a}» = «{b}»</li>)}</ul>
                </div>
              )}
              {level === 2 && (
                <div className="rd-evi">
                  <p className="rd-sub">Твоё подтверждение</p>
                  {q.given_evidence.length ? <ul>{q.given_evidence.map((id) => <li key={id}>{sentenceText(content, id)}</li>)}</ul> : <p className="app-muted">Не выбрано.</p>}
                  {q.evidence_ok != null && <p className={q.evidence_ok ? "app-ok" : "rd-trap"}>{q.evidence_ok ? "Подтверждение найдено верно." : "Подтверждение не совпало с нужным местом в тексте."}</p>}
                </div>
              )}
              {q.key_evidence && q.key_evidence.length > 0 && (
                <div className="rd-evi">
                  <p className="rd-sub">Где ответ в тексте</p>
                  <ul>{q.key_evidence.map((id) => <li key={id}>{sentenceText(content, id)}</li>)}</ul>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      <div className="app-actions">
        <Link to="/app/reading" navigate={navigate} className="btn btn-lg btn-secondary">← К заданиям</Link>
        <Link to={`/app/reading/${data.testId}`} navigate={navigate} className="btn btn-lg btn-primary">Пройти ещё раз</Link>
      </div>
    </>
  );
}

function plural(n: number, one: string, few: string, many: string) {
  const d = n % 10, h = n % 100;
  return d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
}

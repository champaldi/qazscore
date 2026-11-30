// Reading: set list (all levels), Levels 2-3 runner (answers, evidence, autosave, server-deadline timer) and review.
// Shared pieces (Passage, AnswerInput, ItemFeedback) are also used by the Level 1 screen in GuidedScreen.tsx.
import { Fragment, useEffect, useRef, useState, type CSSProperties } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import taxonomy from "../content/taxonomy.json";
import { Link } from "./Link";
import {
  EVIDENCE_MAX, LEVEL_NAME, OPTION_MEANING, OPTIONS, TEXT_SIZES, allItems, canCite, clampSize, clockText, compactEvidence, itemProgress, rpcMessage, sentenceText, toggleEvidence, unansweredCount,
  type Answers, type Content, type Evidence, type Group, type Item, type ResponseRow,
} from "./reading";

export type Nav = (to: string) => void;
type TestRow = { id: string; title: string; level: number; question_count: number };
type AttemptRow = { id: string; test_id: string; status: "in_progress" | "submitted" | "expired"; raw: number | null };
type SaveState = "idle" | "saving" | "saved" | "offline" | "conflict" | "closed";

const DESCRIPTION: Record<number, string> = {
  1: "По одному вопросу: ответ и подтверждение в тексте, подсказка, вторая попытка и подробное объяснение.",
  2: "Вопросы к одному тексту. Отвечай и отмечай предложения, которые подтверждают ответ. Проверка — когда закончишь.",
  3: "Один текст, 12–14 вопросов, 20 минут, без подсказок. Разбор ошибок — после теста.",
};
const narrow = () => matchMedia("(max-width: 860px)").matches;
export const errorTitle = (code: string | null | undefined) =>
  code ? ((taxonomy.errors as Record<string, { student: { ru: string } | null }>)[code]?.student?.ru ?? null) : null;

// ---- list ---------------------------------------------------------------------------------------

export function ReadingList({ db, uid, navigate }: { db: SupabaseClient; uid: string; navigate: Nav }) {
  const [data, setData] = useState<{ tests: TestRow[]; attempts: AttemptRow[]; responses: ResponseRow[] } | { error: string }>();

  useEffect(() => {
    // RLS shows only published tests; transfer-pool sets are never listed. Own rows only (an admin sees all).
    Promise.all([
      db.from("tests").select("id, title, level, question_count").eq("pool", "main").in("level", [1, 2, 3]).order("level").order("title"),
      db.from("attempts").select("id, test_id, status, raw").eq("user_id", uid).order("started_at", { ascending: false }),
      db.from("item_responses").select("test_id, item_id, correct").eq("user_id", uid),
    ]).then(([t, a, r]) => {
      const error = t.error ?? a.error ?? r.error;
      setData(error ? { error: rpcMessage(error) } : { tests: t.data as TestRow[], attempts: a.data as AttemptRow[], responses: r.data as ResponseRow[] });
    });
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
          {[1, 2, 3].map((level) => {
            const tests = data.tests.filter((t) => t.level === level);
            return (
              <section key={level} className="rd-level" aria-labelledby={`level-${level}`}>
                <h2 id={`level-${level}`}>{LEVEL_NAME[level]}</h2>
                <p className="app-muted">{DESCRIPTION[level]}</p>
                {tests.length === 0 ? (
                  <p className="app-muted rd-empty">Заданий пока нет. Мы сообщим, когда они появятся.</p>
                ) : (
                  <ul className="rd-sets">
                    {tests.map((t) =>
                      level === 1
                        ? <GuidedRow key={t.id} test={t} responses={data.responses} navigate={navigate} />
                        : <SetRow key={t.id} test={t} attempts={data.attempts.filter((a) => a.test_id === t.id)} navigate={navigate} />)}
                  </ul>
                )}
              </section>
            );
          })}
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

function GuidedRow({ test, responses, navigate }: { test: TestRow; responses: ResponseRow[]; navigate: Nav }) {
  const mine = responses.filter((r) => r.test_id === test.id);
  const done = new Set(mine.filter((r) => itemProgress(mine, test.id, r.item_id).done).map((r) => r.item_id)).size;
  const finished = done >= test.question_count;
  return (
    <li className="app-card rd-set">
      <div>
        <h3>{test.title}</h3>
        <p className="app-muted">
          {test.question_count} {plural(test.question_count, "вопрос", "вопроса", "вопросов")}
          {finished ? " · пройдено" : mine.length > 0 && ` · пройдено ${done} из ${test.question_count}`}
        </p>
      </div>
      <div className="rd-set-actions">
        <Link to={`/app/reading/guided/${test.id}`} navigate={navigate} className={`btn btn-sm ${finished ? "btn-secondary" : "btn-primary"}`}>
          {finished ? "Итоги" : mine.length > 0 ? "Продолжить" : "Начать"}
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
  const textSize = useTextSize();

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

  const words = content.passage.paragraphs.reduce((n, p) => n + p.sentences.reduce((m, s) => m + s.text.split(/\s+/).filter(Boolean).length, 0), 0);
  const total = allItems(content).length;

  return (
    <div className="rd-run" style={textSize.style}>
      <div className="rd-hud">
        <div className="rd-top">
          <div className="rd-top-title">
            <span className="rd-tag">{LEVEL_NAME[test.level]}</span>
            <h1>{test.title}</h1>
            <span className="rd-meta">
              {words} {plural(words, "слово", "слова", "слов")} · {total} {plural(total, "вопрос", "вопроса", "вопросов")}
            </span>
          </div>
          <div className="rd-top-status">
            <SaveStatus state={save} />
            {timed && (
              <span className={`rd-timer${remaining < 120 ? " is-low" : ""}`} role="timer" aria-label="Осталось времени">
                {clockText(remaining)}
              </span>
            )}
            {textSize.control}
          </div>
        </div>
        <QuestionStrip items={allItems(content)} answers={answers} />
      </div>

      <div className="rd-layout">
        <Passage content={content} citeFor={withEvidence ? activeItem : null} chosen={activeItem ? (evidence[activeItem.id] ?? []) : []} onPick={pick} />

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
                  <AnswerInput group={g} item={it} value={answers[it.id] ?? ""} onChange={(v) => setAnswer(it.id, v)} explain={!timed} />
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

/** A− / A+ for the passage text, remembered on this device. Spread `style` on the screen's root element. */
const SIZE_KEY = "qazscore_text_size";
export function useTextSize() {
  const [i, setI] = useState(() => clampSize(Number(localStorage.getItem(SIZE_KEY) ?? 1)));
  const set = (n: number) => {
    const v = clampSize(n);
    setI(v);
    localStorage.setItem(SIZE_KEY, String(v));
  };
  return {
    style: { "--reading-size": `${TEXT_SIZES[i]}px` } as CSSProperties,
    control: (
      <div className="rd-size" role="group" aria-label="Размер текста">
        <button type="button" className="rd-size-btn" onClick={() => set(i - 1)} disabled={i === 0} aria-label="Уменьшить текст">A−</button>
        <button type="button" className="rd-size-btn" onClick={() => set(i + 1)} disabled={i === TEXT_SIZES.length - 1} aria-label="Увеличить текст">A+</button>
      </div>
    ),
  };
}

/** Numbered question buttons (answered ones filled) and how many have an answer; a button jumps to its question. */
export function QuestionStrip({ items, answers }: { items: Item[]; answers: Answers }) {
  const jump = (id: string) => {
    const el = document.getElementById(`q-${id}`);
    el?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
    el?.querySelector<HTMLElement>("input, select")?.focus({ preventScroll: true });
  };
  const done = items.filter((it) => answers[it.id]?.trim()).length;
  return (
    <nav className="rd-strip-wrap" aria-label="Вопросы">
      <span className="rd-strip-label" aria-hidden="true">Вопросы</span>
      <ol className="rd-strip">
        {items.map((it) => {
          const on = Boolean(answers[it.id]?.trim());
          return (
            <li key={it.id}>
              <button type="button" className={`rd-chip${on ? " is-done" : ""}`} onClick={() => jump(it.id)} aria-label={`Вопрос ${it.id}, ${on ? "есть ответ" : "без ответа"}`}>
                {it.id}
              </button>
            </li>
          );
        })}
      </ol>
      <div className="rd-progress">
        <span className="rd-legend" aria-hidden="true">
          <i className="is-done" /> есть ответ <i /> без ответа
        </span>
        <progress max={items.length} value={done} aria-label="Вопросы с ответом" />
        <span>{done} из {items.length}</span>
      </div>
    </nav>
  );
}

export function AnswerInput({ group, item, value, onChange, disabled = false, explain = false }: { group: Group; item: Item; value: string; onChange: (v: string) => void; disabled?: boolean; explain?: boolean }) {
  if (group.type === "headings") {
    return (
      <select className="rd-select" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} aria-label={`Заголовок для абзаца ${item.paragraph}`}>
        <option value="">Выбери заголовок</option>
        {group.headings?.map((h) => <option key={h.id} value={h.id}>{h.id} — {h.text}</option>)}
      </select>
    );
  }
  return (
    <div className={`rd-options${explain ? " is-explained" : ""}`} role="radiogroup" aria-label={`Ответ на вопрос ${item.id}`}>
      {OPTIONS[group.type].map((o, i) => (
        <label key={o} className={`rd-opt${value === o ? " is-on" : ""}`}>
          <input type="radio" name={`q-${item.id}`} value={o} checked={value === o} disabled={disabled} onChange={() => onChange(o)} />
          <span className="rd-opt-text">
            <span className="rd-opt-label">{o}</span>
            {explain && <span className="rd-opt-sub">{OPTION_MEANING[group.type as "tfng" | "ynng"][o]}</span>}
          </span>
          {explain && <span className="rd-opt-key" aria-hidden="true"><span className="rd-opt-key-w">Вариант </span>{String.fromCharCode(65 + i)}</span>}
        </label>
      ))}
    </div>
  );
}

/** The passage; with `citeFor` set, the sentences that item may cite become buttons. */
export function Passage({ content, citeFor, chosen, onPick }: { content: Content; citeFor: Item | null; chosen: string[]; onPick: (id: string) => void }) {
  return (
    <section id="passage" className="app-card rd-passage" aria-label="Текст">
      <h2>{content.passage.title}</h2>
      {content.passage.paragraphs.map((p) => (
        <p key={p.id} className="rd-para">
          <span className="rd-para-id">{p.id}</span>
          {p.sentences.map((s) => {
            const on = chosen.includes(s.id);
            return (
              <Fragment key={s.id}>
                {citeFor && canCite(citeFor, p.id) ? (
                  <button type="button" className={`rd-sent is-pick${on ? " is-chosen" : ""}`} aria-pressed={on} onClick={() => onPick(s.id)}>
                    {s.text}
                  </button>
                ) : (
                  <span className={`rd-sent${on ? " is-chosen" : ""}`}>{s.text}</span>
                )}{" "}
              </Fragment>
            );
          })}
        </p>
      ))}
    </section>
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

export type Explain = { logic: string; evidence_note?: string; paraphrase?: [string, string][] };
type ReviewItem = {
  id: string;
  given: string | null;
  given_evidence: string[];
  correct: boolean;
  accepted?: string[];
  explanation?: string;
  key_evidence?: string[];
  explain?: Explain;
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
          return (
            <li key={q.id} className={`app-card rd-rev ${q.correct ? "is-ok" : "is-bad"}`}>
              <p className="rd-q"><span className="rd-num">{q.id}</span>{g?.type === "headings" ? `Абзац ${it?.paragraph}` : it?.stem}</p>
              <ItemFeedback
                group={g} content={content} correct={q.correct} given={q.given} accepted={q.accepted} errorCode={q.error_code}
                explain={q.explain ?? (q.explanation ? { logic: q.explanation } : undefined)}
                givenEvidence={level === 2 ? q.given_evidence : undefined} keyEvidence={q.key_evidence} evidenceOk={q.evidence_ok}
              />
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

/** Answer, trap, explanation, paraphrase pairs and both evidence lists for one answered item. */
export function ItemFeedback(p: {
  group: Group | undefined; content: Content; correct: boolean; given: string | null; accepted?: string[]; errorCode?: string | null;
  explain?: Explain; givenEvidence?: string[]; keyEvidence?: string[]; evidenceOk?: boolean | null; verdict?: boolean;
}) {
  const trap = p.correct ? null : errorTitle(p.errorCode);
  const ex = p.explain;
  return (
    <>
      <p>
        {p.verdict !== false && <b>{p.correct ? "Верно." : "Неверно."} </b>}Твой ответ: {label(p.group, p.given)}.
        {!p.correct && p.accepted && <> Правильный ответ: <b>{label(p.group, p.accepted[0])}</b>.</>}
      </p>
      {trap && <p className="rd-trap">На чём легко ошибиться: {trap}</p>}
      {ex?.logic && (
        <div>
          <p className="rd-sub">{p.correct ? "Почему это правильный ответ" : "Почему ответ другой"}</p>
          <p>{ex.logic}</p>
          {ex.evidence_note && <p className="app-muted">{ex.evidence_note}</p>}
        </div>
      )}
      {ex?.paraphrase && ex.paraphrase.length > 0 && (
        <div>
          <p className="rd-sub">Одна мысль — разные слова</p>
          <ul className="rd-pairs">{ex.paraphrase.map(([a, b], i) => <li key={i}>«{a}» = «{b}»</li>)}</ul>
        </div>
      )}
      {p.givenEvidence && (
        <div className="rd-evi">
          <p className="rd-sub">Твоё подтверждение</p>
          {p.givenEvidence.length ? <ul>{p.givenEvidence.map((id) => <li key={id}>{sentenceText(p.content, id)}</li>)}</ul> : <p className="app-muted">Не выбрано.</p>}
          {p.evidenceOk != null && <p className={p.evidenceOk ? "app-ok" : "rd-trap"}>{p.evidenceOk ? "Подтверждение найдено верно." : "Подтверждение не совпало с нужным местом в тексте."}</p>}
        </div>
      )}
      {p.keyEvidence && p.keyEvidence.length > 0 && (
        <div className="rd-evi">
          <p className="rd-sub">Где ответ в тексте</p>
          <ul>{p.keyEvidence.map((id) => <li key={id}>{sentenceText(p.content, id)}</li>)}</ul>
        </div>
      )}
    </>
  );
}

const label = (g: Group | undefined, v: string | null | undefined) => {
  if (!v) return "нет ответа";
  const h = g?.type === "headings" ? g.headings?.find((x) => x.id === v) : undefined;
  return h ? `${h.id} — ${h.text}` : v;
};

export function plural(n: number, one: string, few: string, many: string) {
  const d = n % 10, h = n % 100;
  return d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
}

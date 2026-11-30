// Level 1, Guided Training: one item at a time through check_item. A wrong first try gets the hint and a second
// try; then the key and explanation, then the near-transfer item on a new passage if the student never answered it.
import { useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Link } from "./Link";
import { AnswerInput, ItemFeedback, Passage, plural, useTextSize, type Explain, type Nav } from "./ReadingScreens";
import { PAGES } from "./TheoryScreen";
import { pageForError, pagesForSet } from "./theory";
import {
  EVIDENCE_MAX, LEVEL_NAME, allItems, itemProgress, pendingItems, rpcMessage, sentenceText, toggleEvidence,
  type Content, type Group, type Item, type ResponseRow,
} from "./reading";

type SetData = { id: string; title: string; content: Content; slug?: string };
type Current = { set: SetData; item: Item; group: Group; transfer: boolean; tries: number };
type Hint = { try: 1; correct: false; done: false; hint: string };
type Done = {
  try: number; correct: boolean; done: true; accepted: string[]; given_evidence: string[]; key_evidence: string[];
  evidence_ok: boolean; error_code: string | null; explain: Explain; transfer: { test_id: string; item_id: string } | null;
};

type DotState = "first" | "second" | "miss" | "now" | "todo";

// View-only progress: first-try, second-try, missed, current, ahead.
function dotState(rows: ResponseRow[], testId: string, itemId: string, currentId: string | null): DotState {
  const mine = rows.filter((r) => r.test_id === testId && r.item_id === itemId);
  if (mine.length && itemProgress(rows, testId, itemId).done) {
    return mine.some((r) => r.correct) ? (mine.length === 1 ? "first" : "second") : "miss";
  }
  return itemId === currentId ? "now" : "todo";
}

const DOT_LABEL: Record<DotState, string> = {
  first: "с первой попытки", second: "со второй попытки", miss: "не получилось", now: "текущий", todo: "впереди",
};

function GuidedDots({ items, rows, testId, currentId }: { items: Item[]; rows: ResponseRow[]; testId: string; currentId: string | null }) {
  return (
    <ol className="gd-dots" aria-label="Прогресс набора">
      {items.map((it) => {
        const st = dotState(rows, testId, it.id, currentId);
        return (
          <li key={it.id} className={`gd-dot is-${st}`} aria-current={st === "now" ? "step" : undefined}>
            <span aria-hidden="true">{it.id}</span>
            <span className="sr-only">Вопрос {it.id}: {DOT_LABEL[st]}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function GuidedSet({ db, uid, testId, navigate }: { db: SupabaseClient; uid: string; testId: string; navigate: Nav }) {
  const [main, setMain] = useState<SetData>();
  const [rows, setRows] = useState<ResponseRow[]>([]); // own responses for the main set
  const [current, setCurrent] = useState<Current | null>(null);
  const [answer, setAnswer] = useState("");
  const [evidence, setEvidence] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [result, setResult] = useState<Hint | Done | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [finished, setFinished] = useState(false);
  const shownAt = useRef(Date.now());
  const textSize = useTextSize();

  const loadSet = async (id: string) => {
    const { data, error } = await db.from("tests").select("id, slug, title, level, content").eq("id", id).maybeSingle();
    if (error || !data) throw error ?? { code: "P0002", message: "test_not_found" };
    return data as SetData & { level: number };
  };

  const show = (set: SetData, itemId: string, transfer: boolean, tries: number) => {
    const group = set.content.groups.find((g) => g.items.some((it) => it.id === itemId))!;
    setCurrent({ set, group, item: group.items.find((it) => it.id === itemId)!, transfer, tries });
    setAnswer("");
    setEvidence([]);
    setNote("");
    setResult(null);
    setError("");
    shownAt.current = Date.now();
    scrollTo({ top: 0 });
  };

  // Students cannot read transfer-pool tests directly (migration 07): only an offered item, through this RPC.
  const openTransfer = async (target: { test_id: string; item_id: string }, tries: number) => {
    const { data, error } = await db.rpc("get_transfer_item", { p_test_id: target.test_id, p_item_id: target.item_id });
    if (error || !data) return false; // the transfer item is optional: the caller goes on with the set
    show({ id: data.test_id, title: data.title, content: data.content }, target.item_id, true, tries);
    return true;
  };

  const nextMain = (set: SetData, done: ResponseRow[]) => {
    const [next] = pendingItems(set.content, done, set.id);
    if (next) show(set, next, false, itemProgress(done, set.id, next).tries);
    else setFinished(true);
  };

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const set = await loadSet(testId);
        if (set.level !== 1) throw { code: "22023", message: "not_guided" };
        const r = await db.from("item_responses").select("test_id, item_id, correct").eq("user_id", uid).eq("test_id", testId);
        if (r.error) throw r.error;
        // After a reload: a transfer item this set offered and the student has not finished comes first.
        const pending = await db.rpc("resume_transfer", { p_test_id: testId });
        if (!live) return;
        setMain(set);
        setRows(r.data as ResponseRow[]);
        if (!pending.error && pending.data && (await openTransfer(pending.data, pending.data.tries))) return;
        if (live) nextMain(set, r.data as ResponseRow[]);
      } catch (e) {
        if (live) setError(rpcMessage(e as { code?: string; message?: string }));
      }
    })();
    return () => {
      live = false;
    };
  }, [db, uid, testId]);

  async function check() {
    if (!current) return;
    setBusy(true);
    setError("");
    const { data, error } = await db.rpc("check_item", {
      p_test_id: current.set.id, p_item_id: current.item.id, p_answer: answer, p_evidence: evidence,
      p_elapsed_ms: Math.min(Date.now() - shownAt.current, 86400000),
    });
    setBusy(false);
    if (error) {
      // item_done: answered in another tab; move on instead of showing a dead end
      if (/item_done/.test(error.message) && !current.transfer && main) {
        const done = [...rows, { test_id: main.id, item_id: current.item.id, correct: true }];
        setRows(done);
        return nextMain(main, done);
      }
      return setError(rpcMessage(error));
    }
    const res = data as Hint | Done;
    if (!current.transfer) setRows((r) => [...r, { test_id: current.set.id, item_id: current.item.id, correct: res.correct }]);
    setResult(res);
    if (!res.done) {
      setCurrent({ ...current, tries: 1 });
      shownAt.current = Date.now();
    }
  }

  async function next() {
    if (!main || !current) return;
    const offer = result?.done ? result.transfer : null;
    if (offer && !current.transfer && (await openTransfer(offer, 0))) return;
    nextMain(main, rows);
  }

  if (error && !current && !finished) {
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
  if (!main) return <p className="section-subtitle" role="status">Загрузка…</p>;
  const theory = pagesForSet(PAGES, main.slug ?? "");

  if (finished) {
    const items = allItems(main.content);
    const firstTry = items.filter((it) => {
      const p = itemProgress(rows, main.id, it.id);
      return p.done && p.tries === 1;
    }).length;
    return (
      <div className="app-card">
        <p className="eyebrow">{LEVEL_NAME[1]}</p>
        <h1 className="app-h1">Набор пройден</h1>
        <p className="section-subtitle">{main.title}</p>
        <p className="rd-score-num gd-score"><span>{firstTry}</span> из {items.length} с первой попытки</p>
        <GuidedDots items={items} rows={rows} testId={main.id} currentId={null} />
        {theory.length > 0 && (
          <div className="th-backlinks">
            <p className="rd-sub">Повтори теорию к этому набору</p>
            <ul>
              {theory.map((p) => <li key={p.id}><Link to={`/app/theory/${p.id}`} navigate={navigate}>{p.title}</Link></li>)}
            </ul>
          </div>
        )}
        <div className="app-actions">
          <Link to="/app/reading" navigate={navigate} className="btn btn-lg btn-primary">К заданиям</Link>
        </div>
      </div>
    );
  }
  if (!current) return <p className="section-subtitle" role="status">Загрузка…</p>;

  const { set, item, group } = current;
  const locked = Boolean(result?.done);
  const position = allItems(main.content).findIndex((it) => it.id === item.id) + 1;
  const total = allItems(main.content).length;
  const pick = (id: string) => {
    const nextIds = toggleEvidence(evidence, id);
    if (!nextIds) return setNote(`Можно выбрать до ${EVIDENCE_MAX} предложений.`);
    setNote("");
    setEvidence(nextIds);
  };
  const words = set.content.passage.paragraphs.reduce((n, p) => n + p.sentences.reduce((m, s) => m + s.text.split(/\s+/).filter(Boolean).length, 0), 0);
  const steps = [
    { label: "Ответ", ok: Boolean(answer) || locked },
    { label: "Подтверждение", ok: evidence.length > 0 || locked },
    { label: "Проверка", ok: locked },
  ];
  const missing = !answer ? "Выбери ответ" : evidence.length === 0 ? "Выбери предложение в тексте" : "";
  const moreItems = pendingItems(main.content, rows, main.id).length > 0;
  const offer = result?.done && !current.transfer ? result.transfer : null;

  return (
    <div className="rd-run" style={textSize.style}>
      <div className="rd-hud">
        <div className="rd-top">
          <div className="rd-top-title">
            <span className="rd-tag">{current.transfer ? "Похожий вопрос" : LEVEL_NAME[1]}</span>
            <h1>{current.transfer ? set.title : main.title}</h1>
            <span className="rd-meta">
              {current.transfer ? "новый текст" : `вопрос ${position} из ${total}`} · {words} {plural(words, "слово", "слова", "слов")}
            </span>
          </div>
          <div className="rd-top-status">{textSize.control}</div>
        </div>
        <div className="rd-strip-wrap">
          <span className="rd-strip-label" aria-hidden="true">Вопросы</span>
          {current.transfer ? (
            <p className="rd-meta gd-transfer-note">Давай попробуем похожий вопрос на новом тексте.</p>
          ) : (
            <GuidedDots items={allItems(main.content)} rows={rows} testId={main.id} currentId={item.id} />
          )}
          {theory[0] && (
            <Link to={`/app/theory/${theory[0].id}`} navigate={navigate} className="app-bar-link">Как решать такие задания →</Link>
          )}
        </div>
      </div>

      <div className="rd-layout is-guided">
        <section className="app-card rd-group" aria-label="Вопрос">
          {current.transfer && !result && <p className="rd-callout">Давай попробуем похожий вопрос.</p>}
          <ol className="gd-steps" aria-label="Шаги">
            {steps.map((st, i) => (
              <li key={st.label} className={st.ok ? "is-ok" : undefined}>
                <span className="gd-step-n" aria-hidden="true">{st.ok ? "✓" : i + 1}</span>{st.label}
              </li>
            ))}
          </ol>
          <p className="rd-instr">{group.instructions}</p>
          {group.type === "headings" && (
            <ul className="rd-headings">{group.headings?.map((h) => <li key={h.id}><b>{h.id}</b> {h.text}</li>)}</ul>
          )}
          <p className="rd-q"><span className="rd-num">{item.id}</span>{group.type === "headings" ? `Абзац ${item.paragraph}` : item.stem}</p>
          <AnswerInput group={group} item={item} value={answer} onChange={setAnswer} disabled={locked || busy} explain />

          {!locked && (
            <div className="rd-proof">
              <p className="rd-sub">Найди подтверждение</p>
              <p className="rd-hint">
                Выбери в тексте предложение, которое подтверждает ответ. Можно до {EVIDENCE_MAX}.
                {item.paragraph && ` Только из абзаца ${item.paragraph}.`}
              </p>
              {note && <p className="field-error" role="alert">{note}</p>}
              {evidence.length > 0 && (
                <ul className="gd-chips" aria-label="Выбранные предложения">
                  {evidence.map((id) => (
                    <li key={id}>
                      <span>{sentenceText(set.content, id)}</span>
                      <button type="button" className="gd-chip-x" onClick={() => pick(id)} aria-label="Убрать предложение">×</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {current.tries === 1 && !result && (
            <p className="rd-callout gd-retry">Вторая попытка: прошлый ответ был неверным. Проверь ответ и предложение ещё раз.</p>
          )}
          {result && !result.done && (
            <div className="rd-callout gd-hint" role="status">
              <p><b>Почти. Вот подсказка.</b></p>
              <p>{result.hint}</p>
              <p className="app-muted">Попробуй ещё раз: можно изменить ответ и предложения.</p>
            </div>
          )}

          {!locked && (
            <div className="app-actions">
              <button className="btn btn-lg btn-primary" onClick={() => void check()} disabled={busy || !answer || evidence.length === 0}>
                {busy ? "Проверяем…" : current.tries === 1 ? "Проверить ещё раз" : "Проверить ответ"}
              </button>
            </div>
          )}
          {!locked && missing && <p className="app-muted rd-hint" role="status">{missing}, чтобы проверить.</p>}
          {error && <p className="field-error" role="alert">{error}</p>}

          {result?.done && (
            <div className={`rd-result gd-result ${result.correct ? "is-ok" : "is-miss"}`} role="status">
              <h2>{result.correct ? "Верно!" : "Неверно"}</h2>
              <ItemFeedback
                group={group} content={set.content} correct={result.correct} given={answer} accepted={result.accepted}
                errorCode={result.error_code} explain={result.explain}
                givenEvidence={result.given_evidence} keyEvidence={result.key_evidence} evidenceOk={result.evidence_ok} verdict={false}
              />
              {pageForError(PAGES, result.error_code) && (
                <p className="th-backlinks">
                  Разберись в теме:{" "}
                  <Link to={`/app/theory/${pageForError(PAGES, result.error_code)!.id}`} navigate={navigate}>
                    {pageForError(PAGES, result.error_code)!.title}
                  </Link>
                </p>
              )}
              <div className="app-actions">
                <button className="btn btn-lg btn-primary" onClick={() => void next()}>
                  {offer ? "Похожий вопрос →" : moreItems ? "Следующий вопрос →" : "Завершить набор"}
                </button>
              </div>
            </div>
          )}
        </section>

        <Passage content={set.content} citeFor={locked ? null : item} chosen={evidence} onPick={pick} />
      </div>
    </div>
  );
}

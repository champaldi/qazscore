// Step 7: the student's progress, computed in the browser from rows RLS already shows them
// (own item_responses and attempts, main-pool tests). No RPC of its own.
import { Fragment, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Link } from "./Link";
import { errorTitle, plural, type Nav } from "./ReadingScreens";
import { progressStats, rpcMessage, type Content, type StatRow } from "./reading";

type TestRow = { id: string; title: string; question_count: number; content: Content };
type AttemptRow = { id: string; test_id: string; raw: number | null; submitted_at: string | null };

const TYPE_NAME = { tfng: "TRUE / FALSE / NOT GIVEN", ynng: "YES / NO / NOT GIVEN", headings: "Заголовки к абзацам" } as const;
const pct = (correct: number, total: number) => `${correct} из ${total} (${Math.round((100 * correct) / total)}%)`;

function Bar({ label, correct, total }: { label: string; correct: number; total: number }) {
  return (
    <li className="pg-row">
      <span>{label}</span>
      <progress value={correct} max={total} aria-label={label} />
      <b>{pct(correct, total)}</b>
    </li>
  );
}

export function Progress({ db, uid, navigate }: { db: SupabaseClient; uid: string; navigate: Nav }) {
  const [data, setData] = useState<{ rows: StatRow[]; tests: TestRow[]; attempts: AttemptRow[] } | { error: string }>();

  useEffect(() => {
    Promise.all([
      db.from("item_responses").select("test_id, item_id, correct, evidence_ok, error_code, first_ever").eq("user_id", uid),
      db.from("tests").select("id, title, question_count, content").eq("pool", "main"),
      db.from("attempts").select("id, test_id, raw, submitted_at").eq("user_id", uid).in("status", ["submitted", "expired"])
        .order("submitted_at", { ascending: false }).limit(5),
    ]).then(([r, t, a]) => {
      const error = r.error ?? t.error ?? a.error;
      setData(error ? { error: rpcMessage(error) } : { rows: r.data as StatRow[], tests: t.data as TestRow[], attempts: a.data as AttemptRow[] });
    });
  }, [db, uid]);

  const head = (
    <>
      <p className="eyebrow">Reading</p>
      <h1 className="app-h1">Прогресс</h1>
    </>
  );
  if (!data) return <>{head}<p className="section-subtitle" role="status">Загрузка…</p></>;
  if ("error" in data) return <>{head}<p className="field-error" role="alert">{data.error}</p></>;

  const s = progressStats(data.rows, data.tests);
  if (s.total === 0) {
    return (
      <>
        {head}
        <div className="app-card">
          <p>Пока нет ответов. Реши первое задание, и здесь появится твой прогресс.</p>
          <Link to="/app/reading" navigate={navigate} className="btn btn-primary">К заданиям</Link>
        </div>
      </>
    );
  }
  const title = (id: string) => data.tests.find((t) => t.id === id);

  return (
    <>
      {head}
      <section className="app-card app-profile pg-card" aria-labelledby="pg-total">
        <h2 id="pg-total">Ответы</h2>
        <p className="app-muted">Считаем только первый ответ на каждый вопрос.</p>
        <p className="pg-big"><span>{Math.round((100 * s.correct) / s.total)}%</span> {s.correct} из {s.total} правильно</p>
        <ul className="pg-rows">
          {(Object.keys(TYPE_NAME) as (keyof typeof TYPE_NAME)[]).filter((k) => s.byType[k].total > 0).map((k) => (
            <Bar key={k} label={TYPE_NAME[k]} {...s.byType[k]} />
          ))}
          {s.evidence.total > 0 && <Bar label="Подтверждение в тексте" {...s.evidence} />}
        </ul>
      </section>

      {s.traps.length > 0 && (
        <section className="app-card app-profile pg-card" aria-labelledby="pg-traps">
          <h2 id="pg-traps">Где ты чаще ошибаешься</h2>
          <dl className="pg-traps">
            {s.traps.map((t) => (
              <Fragment key={t.code}>
                <dt>{errorTitle(t.code) ?? "Другая ошибка"}</dt>
                <dd>{t.count} {plural(t.count, "раз", "раза", "раз")}</dd>
              </Fragment>
            ))}
          </dl>
        </section>
      )}

      {data.attempts.length > 0 && (
        <section className="app-card app-profile pg-card" aria-labelledby="pg-attempts">
          <h2 id="pg-attempts">Последние задания</h2>
          <dl>
            {data.attempts.map((a) => (
              <Fragment key={a.id}>
                <dt>
                  <Link to={`/app/reading/review/${a.id}`} navigate={navigate}>{title(a.test_id)?.title ?? "Задание"}</Link>
                </dt>
                <dd>
                  {a.raw ?? 0} из {title(a.test_id)?.question_count ?? "?"}
                  {a.submitted_at && <span className="app-muted"> · {new Date(a.submitted_at).toLocaleDateString("ru-RU")}</span>}
                </dd>
              </Fragment>
            ))}
          </dl>
        </section>
      )}
    </>
  );
}

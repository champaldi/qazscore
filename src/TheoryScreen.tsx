// Theory: the TFNG method and its skill and trap pages, read from content/theory at build time, with links to the
// practice sets each page names and back. Pages are student text only (no answers), so shipping them in the bundle
// is fine; the screens are shown to signed-in, active students like every /app page.
import { Fragment, useEffect, useState, type ReactNode } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Link } from "./Link";
import type { Nav } from "./ReadingScreens";
import { inline, loadPages, type Block, type Page } from "./theory";

const FILES = import.meta.glob("../content/theory/*/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
export const PAGES: Page[] = loadPages(FILES);
const byId = (id: string) => PAGES.find((p) => p.id === id);

const KIND_HEADING = { type: "С чего начать", skill: "Навыки", trap: "Частые ловушки" } as const;

export function TheoryIndex({ navigate }: { navigate: Nav }) {
  return (
    <>
      <p className="eyebrow">Reading · теория</p>
      <h1 className="app-h1">TRUE / FALSE / NOT GIVEN</h1>
      <p className="section-subtitle">
        Как учиться: прочитай тему → разбери пример → потренируйся с подсказками → используй вторую попытку → реши
        похожий вопрос на новом тексте.
      </p>
      {(["type", "skill", "trap"] as const).map((kind) => {
        const pages = PAGES.filter((p) => p.kind === kind);
        return pages.length === 0 ? null : (
          <section key={kind} className="rd-level" aria-labelledby={`th-${kind}`}>
            <h2 id={`th-${kind}`}>{KIND_HEADING[kind]}</h2>
            <ul className="rd-sets">
              {pages.map((p) => (
                <li key={p.id} className="app-card rd-set">
                  <div>
                    <h3>{p.title}</h3>
                  </div>
                  <div className="rd-set-actions">
                    <Link to={`/app/theory/${p.id}`} navigate={navigate} className="btn btn-sm btn-primary">Читать</Link>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <div className="app-actions">
        <Link to="/app/" navigate={navigate} className="btn btn-lg btn-secondary">← В кабинет</Link>
      </div>
    </>
  );
}

type PracticeSet = { id: string; title: string };

export function TheoryPage({ db, id, navigate }: { db: SupabaseClient; id: string; navigate: Nav }) {
  const page = byId(id);
  const [practice, setPractice] = useState<PracticeSet[] | null>(null);

  useEffect(() => {
    if (!page || page.practice.length === 0) return setPractice([]);
    // Only sets the student can open: published Level 1 main-pool sets (RLS hides the rest from students anyway).
    db.from("tests").select("id, title").in("slug", page.practice).eq("published", true).eq("pool", "main").eq("level", 1)
      .then(({ data, error }) => setPractice(error ? [] : (data as PracticeSet[])));
  }, [db, page]);

  if (!page) {
    return (
      <div className="app-card">
        <h1 className="app-h1">Такой темы нет</h1>
        <div className="app-actions">
          <Link to="/app/theory" navigate={navigate} className="btn btn-lg btn-secondary">← К теории</Link>
        </div>
      </div>
    );
  }

  // Practice links go right after the "Потренируйся" section text.
  const practiceAt = page.blocks.findIndex((b) => b.t === "h2" && b.text === "Как понять, что получается");
  const related = page.related.map(byId).filter((p): p is Page => Boolean(p));

  return (
    <article className="th-page">
      <p className="eyebrow">Reading · теория</p>
      <h1 className="app-h1">{page.title}</h1>
      {page.blocks.map((b, i) => (
        <BlockView key={i} block={b} navigate={navigate} after={i === practiceAt - 1 ? <PracticeLinks sets={practice} navigate={navigate} /> : null} />
      ))}
      {practiceAt < 0 && <PracticeLinks sets={practice} navigate={navigate} />}
      {related.length > 0 && (
        <section className="app-card th-related" aria-labelledby="th-related">
          <h2 id="th-related">Связанные темы</h2>
          <ul>
            {related.map((p) => (
              <li key={p.id}><Link to={`/app/theory/${p.id}`} navigate={navigate}>{p.title}</Link></li>
            ))}
          </ul>
        </section>
      )}
      <div className="app-actions">
        <Link to="/app/theory" navigate={navigate} className="btn btn-lg btn-secondary">← Все темы</Link>
      </div>
    </article>
  );
}

function PracticeLinks({ sets, navigate }: { sets: PracticeSet[] | null; navigate: Nav }) {
  if (!sets) return <p className="app-muted" role="status">Загрузка заданий…</p>;
  if (sets.length === 0) return <p className="app-muted th-practice">Задания по этой теме скоро появятся.</p>;
  return (
    <ul className="th-practice">
      {sets.map((s) => (
        <li key={s.id}>
          <Link to={`/app/reading/guided/${s.id}`} navigate={navigate} className="btn btn-sm btn-primary">Потренироваться: {s.title}</Link>
        </li>
      ))}
    </ul>
  );
}

function Text({ text, navigate }: { text: string; navigate: Nav }) {
  return (
    <>
      {inline(text).map((x, i) =>
        x.t === "b" ? <b key={i}>{x.text}</b>
          : x.t === "link" ? (byId(x.to) ? <Link key={i} to={`/app/theory/${x.to}`} navigate={navigate}>{x.text}</Link> : <span key={i}>{x.text}</span>)
            : <Fragment key={i}>{x.text}</Fragment>)}
    </>
  );
}

function BlockView({ block: b, navigate, after }: { block: Block; navigate: Nav; after: ReactNode }) {
  const el =
    b.t === "h2" ? <h2 className="th-h2"><Text text={b.text} navigate={navigate} /></h2>
      : b.t === "h3" ? <h3 className="th-h3"><Text text={b.text} navigate={navigate} /></h3>
        : b.t === "quote" ? <blockquote className="th-quote" lang="en"><Text text={b.text} navigate={navigate} /></blockquote>
          : b.t === "p" ? <p className="th-p"><Text text={b.text} navigate={navigate} /></p>
            : b.t === "ul" ? <ul className="th-list">{b.items.map((t, i) => <li key={i}><Text text={t} navigate={navigate} /></li>)}</ul>
              : b.t === "ol" ? <ol className="th-list">{b.items.map((t, i) => <li key={i}><Text text={t} navigate={navigate} /></li>)}</ol> : null;
  return <>{el}{after}</>;
}

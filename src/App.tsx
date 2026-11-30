import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { loginErrorMessage, resolveRoute, type Auth } from "./guard";
import { GuidedSet } from "./GuidedScreen";
import { TheoryIndex, TheoryPage } from "./TheoryScreen";
import { Link } from "./Link";
import { Progress } from "./ProgressScreen";
import { ReadingList, ReadingReview, ReadingSet } from "./ReadingScreens";
import { configError, supabase } from "./supabase";

type Profile = { full_name: string; role: "student" | "admin"; status: "pending" | "active" | "suspended"; access_until: string | null };
type Access = { profile: Profile | null; active: boolean; failed: boolean };

export function App() {
  return supabase ? <Shell db={supabase} /> : <ConfigError kind={configError} />;
}

function Shell({ db }: { db: SupabaseClient }) {
  const [path, setPath] = useState(location.pathname);
  const [session, setSession] = useState<Session | null>();
  const [access, setAccess] = useState<Access>();
  const uid = session?.user.id;

  useEffect(() => {
    const onPop = () => setPath(location.pathname);
    addEventListener("popstate", onPop);
    // Fires INITIAL_SESSION first (restored from localStorage), then SIGNED_IN / SIGNED_OUT / TOKEN_REFRESHED.
    const { data } = db.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => {
      removeEventListener("popstate", onPop);
      data.subscription.unsubscribe();
    };
  }, [db]);

  useEffect(() => {
    setAccess(undefined);
    if (!uid) return;
    let live = true;
    // RLS returns only the caller's own profile; is_active() is the same check the RPCs use.
    Promise.all([
      db.from("profiles").select("full_name, role, status, access_until").eq("id", uid).maybeSingle<Profile>(),
      db.rpc("is_active"),
    ]).then(([p, a]) => {
      const failed = Boolean(p.error || a.error);
      if (live) setAccess({ profile: p.data, active: !failed && a.data === true && p.data !== null, failed });
    });
    return () => {
      live = false;
    };
  }, [db, uid]);

  const navigate = (to: string) => {
    history.pushState(null, "", to);
    setPath(to);
  };

  const auth: Auth =
    session === undefined || (session && !access)
      ? { kind: "loading" }
      : session
        ? { kind: "signed_in", active: Boolean(access?.active) }
        : { kind: "signed_out" };
  const route = resolveRoute(path, auth);
  const redirect = "redirect" in route ? route.redirect : null;

  useEffect(() => {
    if (!redirect) return;
    history.replaceState(null, "", redirect);
    setPath(redirect);
  }, [redirect]);

  if ("redirect" in route) return null;
  const signOut = () => void db.auth.signOut({ scope: "local" });

  switch (route.screen) {
    case "loading":
      return (
        <Centered>
          <p className="section-subtitle" role="status">Загрузка…</p>
        </Centered>
      );
    case "login":
      return <Login db={db} />;
    case "blocked":
      return <Blocked access={access!} onSignOut={signOut} />;
    default:
      return (
        <Layout email={session!.user.email ?? ""} profile={access!.profile} path={path} onSignOut={signOut} navigate={navigate}>
          {route.screen === "dashboard" ? (
            <Dashboard email={session!.user.email ?? ""} profile={access!.profile!} navigate={navigate} />
          ) : route.screen === "feedback" ? (
            <Feedback db={db} uid={uid!} navigate={navigate} />
          ) : route.screen === "progress" ? (
            <Progress db={db} uid={uid!} navigate={navigate} />
          ) : route.screen === "reading" ? (
            <ReadingList db={db} uid={uid!} navigate={navigate} />
          ) : route.screen === "reading_set" ? (
            <ReadingSet key={route.id} db={db} testId={route.id!} navigate={navigate} />
          ) : route.screen === "reading_guided" ? (
            <GuidedSet key={route.id} db={db} uid={uid!} testId={route.id!} navigate={navigate} />
          ) : route.screen === "theory" ? (
            <TheoryIndex navigate={navigate} />
          ) : route.screen === "theory_page" ? (
            <TheoryPage key={route.id} db={db} id={route.id!} navigate={navigate} />
          ) : route.screen === "reading_review" ? (
            <ReadingReview key={route.id} db={db} attemptId={route.id!} navigate={navigate} />
          ) : (
            <Placeholder navigate={navigate} />
          )}
        </Layout>
      );
  }
}

function Login({ db }: { db: SupabaseClient }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    const { error } = await db.auth.signInWithPassword({
      email: String(form.get("email")).trim(),
      password: String(form.get("password")),
    });
    // On success onAuthStateChange swaps this screen for the dashboard.
    if (error) {
      setError(loginErrorMessage(error));
      setBusy(false);
    }
  }

  return (
    <Centered>
      <form className="app-card app-login" onSubmit={submit} aria-busy={busy}>
        <p className="eyebrow">QazScore</p>
        <h1 className="app-h1">Вход в личный кабинет</h1>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="email" required />
        </div>
        <div className="field">
          <label htmlFor="password">Пароль</label>
          <input id="password" name="password" type="password" autoComplete="current-password" required />
        </div>
        <p className="field-error" role="alert">{error}</p>
        <button className="btn btn-lg btn-primary btn-block" type="submit" disabled={busy}>
          {busy ? "Входим…" : "Войти"}
        </button>
        <p className="app-note">Бета-тест закрытый: войти можно только по приглашению.</p>
      </form>
    </Centered>
  );
}

function Blocked({ access, onSignOut }: { access: Access; onSignOut: () => void }) {
  const p = access.profile;
  const [title, text] = access.failed
    ? ["Не удалось загрузить профиль", "Проверь интернет и обнови страницу."]
    : p?.status === "suspended"
      ? ["Доступ приостановлен", "Чтобы восстановить доступ, напиши организатору беты."]
      : p?.status === "active" && p.access_until
        ? ["Срок доступа истёк", `Доступ был открыт до ${formatDate(p.access_until)}. Чтобы продлить его, напиши организатору беты.`]
        : ["Доступ ещё не открыт", "Мы откроем доступ и сообщим тебе. Если ждёшь слишком долго, напиши организатору беты."];
  return (
    <Centered>
      <div className="app-card">
        <h1 className="app-h1">{title}</h1>
        <p className="section-subtitle">{text}</p>
        <div className="app-actions">
          {access.failed && (
            <button className="btn btn-lg btn-primary" onClick={() => location.reload()}>
              Обновить
            </button>
          )}
          <button className="btn btn-lg btn-secondary" onClick={onSignOut}>
            Выйти
          </button>
        </div>
      </div>
    </Centered>
  );
}

// Sidebar items; the first match by path prefix is active (Обзор only on the exact dashboard path).
const NAV = [
  { to: "/app/", label: "Обзор", exact: true },
  { to: "/app/reading", label: "Reading" },
  { to: "/app/theory", label: "Теория" },
  { to: "/app/progress", label: "Прогресс" },
  { to: "/app/listening", label: "Listening", soon: true },
];

function Layout(props: { email: string; profile: Profile | null; path: string; onSignOut: () => void; navigate: (to: string) => void; children: ReactNode }) {
  const here = props.path.replace(/\/+$/, "") || "/";
  const active = (n: (typeof NAV)[number]) => (n.exact ? here === "/app" : here === n.to || here.startsWith(`${n.to}/`));
  return (
    <div className="app-page">
      <header className="app-bar">
        <div className="container app-bar-inner">
          <Link to="/app/" navigate={props.navigate} className="app-brand">
            QazScore
          </Link>
          <div className="app-bar-user">
            <span className="app-muted">{props.profile?.full_name || props.email}</span>
            <Link to="/app/feedback" navigate={props.navigate} className="app-bar-link">
              Сообщить о проблеме
            </Link>
            <button className="btn btn-sm btn-secondary" onClick={props.onSignOut}>
              Выйти
            </button>
          </div>
        </div>
      </header>
      <div className="app-body">
        <nav className="app-side" aria-label="Разделы">
          <ul>
            {NAV.map((n) => (
              <li key={n.to}>
                <Link to={n.to} navigate={props.navigate} className={`app-side-link${active(n) ? " is-active" : ""}`}>
                  {n.label}
                  {n.soon && <span className="app-side-soon">позже</span>}
                </Link>
              </li>
            ))}
          </ul>
          <p className="app-side-user">
            <b>{props.profile?.full_name || "Студент"}</b>
            <span>{props.email}</span>
          </p>
        </nav>
        <main className="app-main app-content">{props.children}</main>
      </div>
    </div>
  );
}

function Dashboard({ email, profile, navigate }: { email: string; profile: Profile; navigate: (to: string) => void }) {
  return (
    <>
      <p className="eyebrow">Личный кабинет</p>
      <h1 className="app-h1">Привет{profile.full_name ? `, ${profile.full_name}` : ""}!</h1>

      <div className="app-grid">
        <Link to="/app/reading" navigate={navigate} className="app-card app-tile">
          <h2>Reading</h2>
          <p className="app-muted">TRUE / FALSE / NOT GIVEN, YES / NO / NOT GIVEN и заголовки к абзацам.</p>
          <span className="app-go" aria-hidden="true">Открыть →</span>
        </Link>
        <Link to="/app/theory" navigate={navigate} className="app-card app-tile">
          <h2>Теория</h2>
          <p className="app-muted">Как решать TRUE / FALSE / NOT GIVEN: алгоритм, навыки, примеры и ловушки.</p>
          <span className="app-go" aria-hidden="true">Открыть →</span>
        </Link>
        <Link to="/app/progress" navigate={navigate} className="app-card app-tile">
          <h2>Прогресс</h2>
          <p className="app-muted">Сколько ты решил правильно и на каких ловушках чаще ошибаешься.</p>
          <span className="app-go" aria-hidden="true">Открыть →</span>
        </Link>
        <Link to="/app/listening" navigate={navigate} className="app-card app-tile is-soon">
          <h2>Listening</h2>
          <p className="app-muted">Появится позже.</p>
          <span className="app-soon">Позже</span>
        </Link>
      </div>

      <section className="app-card app-profile" aria-labelledby="profile-title">
        <h2 id="profile-title">Профиль</h2>
        <dl>
          <dt>Имя</dt>
          <dd>{profile.full_name || "не указано"}</dd>
          <dt>Email</dt>
          <dd>{email}</dd>
          <dt>Доступ</dt>
          <dd>{profile.access_until ? `до ${formatDate(profile.access_until)}` : "без ограничения срока"}</dd>
          {profile.role === "admin" && (
            <>
              <dt>Роль</dt>
              <dd>администратор</dd>
            </>
          )}
        </dl>
      </section>
    </>
  );
}

function Placeholder({ navigate }: { navigate: (to: string) => void }) {
  return (
    <div className="app-card">
      <p className="eyebrow">Listening</p>
      <h1 className="app-h1">Listening появится позже</h1>
      <p className="section-subtitle">Мы добавим Listening, когда будут готовы аудиозаписи.</p>
      <div className="app-actions">
        <Link to="/app/" navigate={navigate} className="btn btn-lg btn-secondary">
          ← В кабинет
        </Link>
      </div>
    </div>
  );
}

function Feedback({ db, uid, navigate }: { db: SupabaseClient; uid: string; navigate: (to: string) => void }) {
  type Item = { id: string; message: string; created_at: string };
  const [items, setItems] = useState<Item[]>();
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);

  useEffect(() => {
    // Filter by own id: RLS would show an admin everyone's messages here.
    db.from("feedback").select("id, message, created_at").eq("user_id", uid).order("created_at", { ascending: false })
      .then(({ data }) => setItems((data as Item[] | null) ?? []));
  }, [db, uid, reload]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const message = String(new FormData(form).get("message")).trim();
    setSent(false);
    if (message.length < 1 || message.length > 2000) {
      setError("Напиши, что случилось (до 2000 символов).");
      return;
    }
    setBusy(true);
    setError("");
    const { error } = await db.from("feedback").insert({ message });
    setBusy(false);
    if (error) {
      setError("Не удалось отправить. Проверь интернет и попробуй ещё раз.");
      return;
    }
    form.reset();
    setSent(true);
    setReload((n) => n + 1);
  }

  return (
    <div className="app-card">
      <p className="eyebrow">Обратная связь</p>
      <h1 className="app-h1">Сообщить о проблеме</h1>
      <p className="section-subtitle">
        Что-то не работает, непонятно или есть идея? Напиши, что случилось и на какой странице. Это видит только организатор беты.
      </p>
      <form className="app-form" onSubmit={submit} aria-busy={busy}>
        <div className="field">
          <label htmlFor="message">Сообщение</label>
          <textarea id="message" name="message" rows={5} maxLength={2000} required />
        </div>
        <p className="field-error" role="alert">{error}</p>
        {sent && <p className="app-ok" role="status">Спасибо! Сообщение отправлено.</p>}
        <button className="btn btn-lg btn-primary" type="submit" disabled={busy}>
          {busy ? "Отправляем…" : "Отправить"}
        </button>
      </form>

      {items && items.length > 0 && (
        <section className="app-feedback-list" aria-labelledby="sent-title">
          <h2 id="sent-title">Твои сообщения</h2>
          <ul>
            {items.map((f) => (
              <li key={f.id}>
                <span className="app-muted">{new Date(f.created_at).toLocaleDateString("ru-RU")}</span>
                <p>{f.message}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="app-actions">
        <Link to="/app/" navigate={navigate} className="btn btn-lg btn-secondary">
          ← В кабинет
        </Link>
      </div>
    </div>
  );
}

function ConfigError({ kind }: { kind: "missing" | "privileged" | null }) {
  // Technical detail for whoever deploys; students only see the plain message below.
  console.error(kind === "privileged"
    ? "QazScore: VITE_SUPABASE_ANON_KEY is a secret/service_role key. Use the anon/publishable key and rebuild."
    : "QazScore: set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (see .env.example) and rebuild.");
  return (
    <Centered>
      <div className="app-card">
        <h1 className="app-h1">Сайт временно недоступен</h1>
        <p className="section-subtitle">Попробуй зайти позже.</p>
      </div>
    </Centered>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <main className="app-center">
      <div className="container">{children}</div>
    </main>
  );
}

const formatDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("ru-RU");

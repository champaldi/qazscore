import { useEffect, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { loginErrorMessage, resolveRoute, type Auth } from "./guard";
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
        <Layout email={session!.user.email ?? ""} profile={access!.profile} onSignOut={signOut} navigate={navigate}>
          {route.screen === "dashboard" ? (
            <Dashboard email={session!.user.email ?? ""} profile={access!.profile!} navigate={navigate} />
          ) : (
            <Placeholder skill={route.screen} navigate={navigate} />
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
        <p className="app-note">
          Регистрация закрыта: доступ выдаёт администратор. <a href="/#join">Оставить заявку на бета-тест</a>
        </p>
      </form>
    </Centered>
  );
}

function Blocked({ access, onSignOut }: { access: Access; onSignOut: () => void }) {
  const p = access.profile;
  const [title, text] = access.failed
    ? ["Не удалось загрузить профиль", "Проверьте интернет и обновите страницу."]
    : p?.status === "suspended"
      ? ["Доступ приостановлен", "Напишите администратору, чтобы восстановить доступ."]
      : p?.status === "active" && p.access_until
        ? ["Срок доступа истёк", `Доступ был открыт до ${formatDate(p.access_until)}. Напишите администратору, чтобы продлить его.`]
        : ["Аккаунт ещё не активирован", "Администратор откроет доступ к тестам после проверки. Обычно это занимает до суток."];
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

function Layout(props: { email: string; profile: Profile | null; onSignOut: () => void; navigate: (to: string) => void; children: ReactNode }) {
  return (
    <div className="app-page">
      <header className="app-bar">
        <div className="container app-bar-inner">
          <Link to="/app/" navigate={props.navigate} className="app-brand">
            QazScore
          </Link>
          <div className="app-bar-user">
            <span className="app-muted">{props.profile?.full_name || props.email}</span>
            <button className="btn btn-sm btn-secondary" onClick={props.onSignOut}>
              Выйти
            </button>
          </div>
        </div>
      </header>
      <main className="container app-main">{props.children}</main>
    </div>
  );
}

function Dashboard({ email, profile, navigate }: { email: string; profile: Profile; navigate: (to: string) => void }) {
  return (
    <>
      <p className="eyebrow">Личный кабинет</p>
      <h1 className="app-h1">Здравствуйте{profile.full_name ? `, ${profile.full_name}` : ""}!</h1>

      <div className="app-grid">
        <Link to="/app/reading" navigate={navigate} className="app-card app-tile">
          <h2>Reading</h2>
          <p className="app-muted">Academic, 60 минут, 40 вопросов. Полные тесты и отдельные части.</p>
          <span className="app-soon">Скоро</span>
        </Link>
        <Link to="/app/listening" navigate={navigate} className="app-card app-tile">
          <h2>Listening</h2>
          <p className="app-muted">4 части, 40 вопросов, аудио звучит один раз.</p>
          <span className="app-soon">Скоро</span>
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

function Placeholder({ skill, navigate }: { skill: "reading" | "listening"; navigate: (to: string) => void }) {
  return (
    <div className="app-card">
      <p className="eyebrow">{skill === "reading" ? "Reading" : "Listening"}</p>
      <h1 className="app-h1">Тренажёр скоро появится</h1>
      <p className="section-subtitle">
        Здесь будут тесты с таймером, автосохранением и разбором ошибок. Мы сообщим, когда он откроется.
      </p>
      <div className="app-actions">
        <Link to="/app/" navigate={navigate} className="btn btn-lg btn-secondary">
          ← В кабинет
        </Link>
      </div>
    </div>
  );
}

function ConfigError({ kind }: { kind: "missing" | "privileged" | null }) {
  return (
    <Centered>
      <div className="app-card">
        <h1 className="app-h1">Приложение не настроено</h1>
        <p className="section-subtitle">
          {kind === "privileged"
            ? "Указан секретный (service_role) ключ. В браузер можно отдавать только anon/publishable ключ: замените VITE_SUPABASE_ANON_KEY и пересоберите приложение."
            : "Задайте VITE_SUPABASE_URL и VITE_SUPABASE_ANON_KEY в .env.local (см. .env.example) и перезапустите сервер."}
        </p>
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

function Link({ to, navigate, className, children }: { to: string; navigate: (to: string) => void; className?: string; children: ReactNode }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // let the browser open new tabs
    e.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} className={className} onClick={onClick}>
      {children}
    </a>
  );
}

const formatDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("ru-RU");

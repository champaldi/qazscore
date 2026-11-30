// Pure decisions behind the app shell: no React, no Supabase, so node:test can run them directly.

export type Auth =
  | { kind: "loading" }
  | { kind: "signed_out" }
  | { kind: "signed_in"; active: boolean };

export type Screen = "loading" | "login" | "blocked" | "dashboard" | "reading" | "reading_set" | "reading_guided" | "reading_review" | "listening" | "feedback" | "progress" | "theory" | "theory_page";

const PRIVATE: Record<string, Screen> = {
  "/app/": "dashboard",
  "/app/reading": "reading",
  "/app/listening": "listening",
  "/app/feedback": "feedback",
  "/app/progress": "progress",
  "/app/theory": "theory",
};
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const WITH_ID: [RegExp, Screen][] = [
  [new RegExp(`^/app/reading/(${UUID})$`), "reading_set"],
  [new RegExp(`^/app/reading/review/(${UUID})$`), "reading_review"],
  [new RegExp(`^/app/reading/guided/(${UUID})$`), "reading_guided"],
  [/^\/app\/theory\/([a-z0-9-]{3,80})$/, "theory_page"],
];

/** Which screen a path shows for the current auth state, or where to redirect instead. */
export function resolveRoute(path: string, auth: Auth): { screen: Screen; id?: string } | { redirect: string } {
  const p = path.replace(/\/+$/, "") === "/app" ? "/app/" : path.replace(/\/+$/, "");
  if (auth.kind === "loading") return { screen: "loading" };
  if (p === "/app/login") return auth.kind === "signed_out" ? { screen: "login" } : { redirect: "/app/" };
  const match = WITH_ID.map(([re, s]) => [p.match(re), s] as const).find(([m]) => m);
  const screen = PRIVATE[p] ?? match?.[1];
  if (!screen) return { redirect: "/app/" };
  if (auth.kind === "signed_out") return { redirect: "/app/login" };
  if (!auth.active) return { screen: "blocked" };
  return match ? { screen, id: match[0]![1] } : { screen };
}

/** True for keys that bypass RLS: new secret keys and legacy service_role JWTs. */
export function isPrivilegedKey(key: string): boolean {
  if (key.startsWith("sb_secret_")) return true;
  try {
    const payload = JSON.parse(atob(key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return payload.role === "service_role";
  } catch {
    return false;
  }
}

/** Russian message for a failed signInWithPassword. */
export function loginErrorMessage(err: { code?: string; status?: number; name?: string }): string {
  if (err.code === "invalid_credentials") return "Неверный email или пароль.";
  if (err.code === "email_not_confirmed") return "Аккаунт ещё не готов. Напиши организатору беты.";
  if (err.code === "email_provider_disabled") return "Вход временно недоступен. Попробуй позже.";
  if (err.status === 429 || err.code === "over_request_rate_limit") return "Слишком много попыток. Подожди минуту и попробуй снова.";
  if (err.name === "AuthRetryableFetchError" || err.status === 0) return "Нет связи с сервером. Проверь интернет и попробуй снова.";
  return "Не удалось войти. Попробуй позже.";
}

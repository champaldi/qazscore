// MOCKED auth state only: these tests feed hand-made auth states into the route guard.
// They do not talk to Supabase and prove nothing about real sign-in on the hosted project.
//   npm run test:app
import test from "node:test";
import assert from "node:assert/strict";
import { isPrivilegedKey, loginErrorMessage, resolveRoute } from "./guard.ts";

const loading = { kind: "loading" };
const out = { kind: "signed_out" };
const active = { kind: "signed_in", active: true };
const inactive = { kind: "signed_in", active: false };

test("nothing is decided while the session or profile is loading", () => {
  for (const p of ["/app/", "/app/login", "/app/reading", "/app/nope"]) assert.deepEqual(resolveRoute(p, loading), { screen: "loading" });
});

test("signed-out visitors are sent to login from every private route", () => {
  for (const p of ["/app", "/app/", "/app/reading", "/app/listening/", "/app/feedback"]) assert.deepEqual(resolveRoute(p, out), { redirect: "/app/login" });
  assert.deepEqual(resolveRoute("/app/login", out), { screen: "login" });
});

test("active students reach the dashboard, both sections and feedback; login bounces them home", () => {
  assert.deepEqual(resolveRoute("/app/feedback", active), { screen: "feedback" });
  assert.deepEqual(resolveRoute("/app/progress/", active), { screen: "progress" });
  assert.deepEqual(resolveRoute("/app", active), { screen: "dashboard" });
  assert.deepEqual(resolveRoute("/app/", active), { screen: "dashboard" });
  assert.deepEqual(resolveRoute("/app/reading", active), { screen: "reading" });
  assert.deepEqual(resolveRoute("/app/listening/", active), { screen: "listening" });
  assert.deepEqual(resolveRoute("/app/login", active), { redirect: "/app/" });
});

test("pending, suspended or expired accounts see the blocked screen, never content", () => {
  for (const p of ["/app/", "/app/reading", "/app/listening", "/app/feedback"]) assert.deepEqual(resolveRoute(p, inactive), { screen: "blocked" });
  assert.deepEqual(resolveRoute("/app/login", inactive), { redirect: "/app/" });
});

test("Reading set and review routes carry their id and keep the guard", () => {
  const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
  assert.deepEqual(resolveRoute(`/app/reading/${id}`, active), { screen: "reading_set", id });
  assert.deepEqual(resolveRoute(`/app/reading/review/${id}/`, active), { screen: "reading_review", id });
  assert.deepEqual(resolveRoute(`/app/reading/guided/${id}`, active), { screen: "reading_guided", id });
  assert.deepEqual(resolveRoute(`/app/reading/${id}`, inactive), { screen: "blocked" });
  assert.deepEqual(resolveRoute(`/app/reading/guided/${id}`, inactive), { screen: "blocked" });
  assert.deepEqual(resolveRoute(`/app/reading/review/${id}`, out), { redirect: "/app/login" });
  for (const bad of ["/app/reading/123", "/app/reading/review/", `/app/reading/${id}/x`, `/app/reading/${id.toUpperCase()}`]) {
    assert.deepEqual(resolveRoute(bad, active), { redirect: "/app/" }, bad);
  }
});

test("unknown paths go to the dashboard route, which then applies the guard", () => {
  assert.deepEqual(resolveRoute("/app/admin", active), { redirect: "/app/" });
  assert.deepEqual(resolveRoute("/app/admin", out), { redirect: "/app/" });
});

test("privileged keys are recognised and refused; public keys are allowed", () => {
  const jwt = (role) => `x.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.sig`;
  assert.equal(isPrivilegedKey(jwt("service_role")), true);
  assert.equal(isPrivilegedKey("sb_secret_abc123"), true);
  assert.equal(isPrivilegedKey(jwt("anon")), false);
  assert.equal(isPrivilegedKey("sb_publishable_abc123"), false);
  assert.equal(isPrivilegedKey("not-a-jwt"), false);
});

test("login errors map to clear Russian messages in the informal form", () => {
  assert.equal(loginErrorMessage({ code: "invalid_credentials", status: 400 }), "Неверный email или пароль.");
  assert.match(loginErrorMessage({ status: 429 }), /Слишком много попыток/);
  assert.match(loginErrorMessage({ code: "email_provider_disabled", status: 422 }), /Вход временно недоступен/); // seen on the hosted project
  assert.match(loginErrorMessage({ name: "AuthRetryableFetchError", status: 0 }), /Нет связи/);
  assert.match(loginErrorMessage({ code: "unexpected_failure", status: 500 }), /Не удалось войти/);
});

test("student-facing messages use \"ты\" and no developer terms", () => {
  const msgs = [{ code: "invalid_credentials" }, { code: "email_not_confirmed" }, { code: "email_provider_disabled" }, { status: 429 }, { status: 0 }, { status: 500 }].map(loginErrorMessage);
  for (const m of msgs) {
    assert.doesNotMatch(m, /(?:^|\s)(Попробуйте|Подождите|Проверьте|Напишите|Вы)/u, m);
    assert.doesNotMatch(m, /администратор|provider|email_|service_role|VITE_/i, m);
  }
});

test("theory routes: the list and a page by id, behind the same guard", () => {
  assert.deepEqual(resolveRoute("/app/theory", active), { screen: "theory" });
  assert.deepEqual(resolveRoute("/app/theory/sk-scope/", active), { screen: "theory_page", id: "sk-scope" });
  assert.deepEqual(resolveRoute("/app/theory/false-vs-not-given", active), { screen: "theory_page", id: "false-vs-not-given" });
  assert.deepEqual(resolveRoute("/app/theory/tfng", inactive), { screen: "blocked" });
  assert.deepEqual(resolveRoute("/app/theory", out), { redirect: "/app/login" });
  for (const bad of ["/app/theory/SK-SCOPE", "/app/theory/a", "/app/theory/x/y", "/app/theory/../reading"]) {
    assert.deepEqual(resolveRoute(bad, active), { redirect: "/app/" }, bad);
  }
});

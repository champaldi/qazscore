// Dev-only stand-in for Supabase, so the Reading screens can be clicked through without a database:
// `VITE_MOCK=1 npx vite` (launch config "app-mock"). Never part of a production build (see supabase.ts).
// shortcut: re-implements only what the screens call, loosely. The real rules live in supabase/migrations
// and are tested by npm run test:db; check against the hosted project before trusting a behaviour.
import l2 from "../content/fixtures/qa-fixture-l2-ynng.json";
import l3 from "../content/fixtures/qa-fixture-l3-practice.json";
import l1 from "../content/fixtures/qa-fixture-l1-tfng.json";
import l1t from "../content/fixtures/qa-fixture-l1-transfer.json";

type Row = Record<string, any>;
type RawItem = {
  id: string; stem?: string; paragraph?: string; answer: string; evidence: string[]; option_errors: Record<string, string>;
  explain: object; hint?: string; transfer_to?: string | null;
};
type RawSet = { slug: string; title: string; level: number; pool: string; passage: object; domain: string; groups: { type: string; instructions: string; headings?: object[]; items: RawItem[] }[] };

const UID = "00000000-0000-4000-8000-00000000d001";
const STORE = "qazscore_mock";
const STORE_RESPONSES = "qazscore_mock_responses";
function query(rows: () => Row[]) {
  const filters: ((r: Row) => boolean)[] = [];
  let cols: string[] | null = null;
  let one = false;
  const b: Row = {
    select: (c: string) => ((cols = c.split(",").map((x) => x.trim())), b),
    eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
    in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), b),
    order: () => b,
    limit: () => b, // shortcut: no row cap, the mock has a handful of rows
    maybeSingle: () => ((one = true), b),
    insert: () => Promise.resolve({ data: null, error: null }),
    then: (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) => {
      const out = rows().filter((r) => filters.every((f) => f(r))).map((r) => (cols ? Object.fromEntries(cols.map((c) => [c, r[c]])) : r));
      return Promise.resolve({ data: one ? (out[0] ?? null) : out, error: null }).then(ok, fail);
    },
  };
  return b;
}

// Everything stateful lives inside: a top-level fixture build or localStorage read would keep this module in the production bundle.
export function createMockClient() {
  const tests = ([l2, l3, l1, l1t] as unknown as RawSet[]).map((s, i) => ({
    id: `00000000-0000-4000-8000-00000000000${i + 1}`,
    slug: s.slug,
    published: true, // every mock test counts as published (screens filter on it)
    title: s.title,
    level: s.level,
    pool: s.pool,
    duration_min: s.level === 3 ? 20 : 180,
    question_count: s.groups.reduce((n, g) => n + g.items.length, 0),
    content: {
      domain: s.domain,
      passage: s.passage,
      groups: s.groups.map((g) => ({ type: g.type, instructions: g.instructions, headings: g.headings, items: g.items.map(({ id, stem, paragraph }) => ({ id, stem, paragraph })) })),
    },
    items: s.groups.flatMap((g) => g.items.map((it) => ({ ...it, type: g.type }))),
  }));
  const attempts: Row[] = JSON.parse(localStorage.getItem(STORE) ?? "[]");
  const persist = () => localStorage.setItem(STORE, JSON.stringify(attempts));
  const responses: Row[] = JSON.parse(localStorage.getItem(STORE_RESPONSES) ?? "[]"); // check_item tries only
  const persistResponses = () => localStorage.setItem(STORE_RESPONSES, JSON.stringify(responses));
  const norm = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  const trapCode = (it: RawItem, answer: unknown) =>
    Object.entries(it.option_errors).find(([k]) => k !== "default" && norm(k) === norm(answer))?.[1] ?? it.option_errors.default ?? "ERR-UNCL";

  function close(a: Row, answers: Row, evidence: Row, status: string) {
    const t = tests.find((x) => x.id === a.test_id)!;
    a.results = t.items.map((it) => {
      const correct = norm(answers[it.id]) !== "" && norm(answers[it.id]) === norm(it.answer);
      const ev: string[] = evidence[it.id] ?? [];
      const code = correct || !norm(answers[it.id]) ? null : trapCode(it, answers[it.id]);
      return { id: it.id, correct, evidence_ok: t.level === 2 ? ev.some((x) => it.evidence.includes(x)) : null, error_code: code };
    });
    Object.assign(a, { answers, evidence, status, raw: a.results.filter((r: Row) => r.correct).length, version: a.version + 1, submitted_at: new Date().toISOString() });
    persist();
  }

  function review(a: Row) {
    const t = tests.find((x) => x.id === a.test_id)!;
    return {
      attempt_id: a.id, status: a.status, raw: a.raw, band: null, answers_shown: true, total: t.items.length,
      review: t.items.map((it, i) => ({
        id: it.id, given: a.answers[it.id] ?? null, given_evidence: a.evidence[it.id] ?? [], correct: a.results[i].correct,
        accepted: [it.answer], explanation: (it.explain as Row).logic, type: it.type, key_evidence: it.evidence, explain: it.explain,
        evidence_ok: a.results[i].evidence_ok, error_code: a.results[i].error_code,
      })),
    };
  }

  // Migration 07: a transfer item opens once a Level 1 main-pool item linking to it is finished.
  const finished = (testId: string, itemId: string) => {
    const mine = responses.filter((r) => r.test_id === testId && r.item_id === itemId);
    return mine.some((r) => r.correct) || mine.length >= 2;
  };
  const unlocked = (testId: string, itemId: string) => {
    const target = tests.find((x) => x.id === testId && x.pool === "transfer");
    if (!target) return false;
    return tests.some((src) => src.pool === "main" && src.level === 1 &&
      src.items.some((it) => it.transfer_to === `${target.slug}#${itemId}` && finished(src.id, it.id)));
  };

  const ok = (data: unknown) => ({ data, error: null });
  const fail = (message: string, code: string) => ({ data: null, error: { message, code } });
  const secondsLeft = (a: Row, t: Row) => Math.max(0, Math.min(t.duration_min * 60, Math.floor((Date.parse(a.deadline_at) - Date.now()) / 1000)));

  async function rpc(name: string, p: Row = {}) {
    await new Promise((r) => setTimeout(r, 200));
    const a = attempts.find((x) => x.id === p.p_attempt_id);
    switch (name) {
      case "is_active":
        return ok(true);
      case "start_attempt": {
        const t = tests.find((x) => x.id === p.p_test_id);
        if (!t) return fail("test_not_found", "P0002");
        if (t.level === 1 || t.pool !== "main") return fail("use_check_item", "22023");
        let open = attempts.find((x) => x.test_id === t.id && x.status === "in_progress");
        if (open && Date.parse(open.deadline_at) < Date.now()) (close(open, open.answers, open.evidence, "expired"), (open = undefined));
        if (!open) {
          open = { id: crypto.randomUUID(), user_id: UID, test_id: t.id, status: "in_progress", answers: {}, evidence: {}, version: 1, raw: null,
            deadline_at: new Date(Date.now() + t.duration_min * 60000 + 30000).toISOString() };
          attempts.unshift(open);
          persist();
        }
        return ok({ attempt_id: open.id, version: open.version, answers: open.answers, evidence: open.evidence, deadline_at: open.deadline_at, remaining_s: secondsLeft(open, t) });
      }
      case "save_draft": {
        if (!a) return fail("attempt_not_found", "P0002");
        if (a.status !== "in_progress") return fail("attempt_closed", "55000");
        if (Date.parse(a.deadline_at) < Date.now()) return fail("deadline_passed", "55000");
        if (a.version !== p.p_expected_version) return fail("version_conflict", "40001");
        Object.assign(a, { answers: p.p_answers, evidence: p.p_evidence, version: a.version + 1 });
        persist();
        return ok({ version: a.version, remaining_s: 0 });
      }
      case "submit_attempt":
        if (!a) return fail("attempt_not_found", "P0002");
        if (a.status === "in_progress") {
          if (Date.parse(a.deadline_at) >= Date.now()) close(a, p.p_answers, p.p_evidence, "submitted");
          else close(a, a.answers, a.evidence, "expired");
        }
        return ok(review(a));
      case "get_attempt_review":
        if (!a) return fail("attempt_not_found", "P0002");
        return a.status === "in_progress" ? fail("attempt_not_closed", "55000") : ok(review(a));
      case "check_item": {
        const t = tests.find((x) => x.id === p.p_test_id);
        if (!t) return fail("test_not_found", "P0002");
        if (t.level !== 1) return fail("not_guided", "22023");
        if (t.pool === "transfer" && !unlocked(t.id, p.p_item_id)) return fail("transfer_not_available", "P0002");
        const it = t.items.find((x) => x.id === p.p_item_id);
        if (!it) return fail("item_not_found", "P0002");
        const ev: string[] = p.p_evidence;
        if (!Array.isArray(ev) || ev.length < 1 || ev.length > 2) return fail("invalid_evidence", "22023");
        const mine = responses.filter((r) => r.test_id === t.id && r.item_id === it.id);
        if (mine.some((r) => r.correct) || mine.length >= 2) return fail("item_done", "55000");
        const correct = norm(p.p_answer) === norm(it.answer);
        responses.push({
          user_id: UID, test_id: t.id, item_id: it.id, correct, try_no: mine.length + 1, elapsed_ms: p.p_elapsed_ms,
          evidence_ok: ev.some((x) => it.evidence.includes(x)), error_code: correct ? null : trapCode(it, p.p_answer), first_ever: mine.length === 0,
        });
        persistResponses();
        if (mine.length === 0 && !correct) return ok({ try: 1, correct: false, done: false, hint: it.hint });
        let transfer = null;
        if (t.pool === "main" && it.transfer_to) {
          const [slug, item] = it.transfer_to.split("#");
          const target = tests.find((x) => x.slug === slug);
          if (target && !responses.some((r) => r.test_id === target.id && r.item_id === item)) transfer = { test_id: target.id, slug, item_id: item };
        }
        return ok({
          try: mine.length + 1, correct, done: true, accepted: [it.answer], given_evidence: ev, key_evidence: it.evidence,
          evidence_ok: ev.some((x) => it.evidence.includes(x)), error_code: correct ? null : trapCode(it, p.p_answer), explain: it.explain, transfer,
        });
      }
      case "get_transfer_item": {
        const t = tests.find((x) => x.id === p.p_test_id);
        const group = t?.content.groups.find((g) => g.items.some((it) => it.id === p.p_item_id));
        if (!t || !group || !unlocked(t.id, p.p_item_id)) return fail("transfer_not_available", "P0002");
        return ok({
          test_id: t.id, title: t.title,
          content: { passage: t.content.passage, groups: [{ ...group, items: group.items.filter((it) => it.id === p.p_item_id) }] },
        });
      }
      case "resume_transfer": {
        const src = tests.find((x) => x.id === p.p_test_id && x.pool === "main" && x.level === 1);
        for (const it of src?.items ?? []) {
          if (!it.transfer_to || !finished(src!.id, it.id)) continue;
          const [slug, item] = it.transfer_to.split("#");
          const target = tests.find((x) => x.slug === slug && x.pool === "transfer");
          if (target && !finished(target.id, item)) {
            return ok({ test_id: target.id, item_id: item, tries: responses.filter((r) => r.test_id === target.id && r.item_id === item).length });
          }
        }
        return ok(null);
      }
      default:
        return fail(`mock has no ${name}`, "42883");
    }
  }

  const listeners: ((event: string, session: unknown) => void)[] = [];
  const session = { user: { id: UID, email: "student@example.com" } };
  const tables: Record<string, () => Row[]> = {
    profiles: () => [{ id: UID, full_name: "Тестовый студент", role: "student", status: "active", access_until: null }],
    tests: () => tests.filter((t) => t.pool === "main"), // as the tests policy after migration 07
    attempts: () => attempts,
    // check_item tries plus one row per item of every closed attempt; the first answer to an item is first_ever
    item_responses: () => {
      const seen = new Set(responses.map((r) => `${r.test_id}#${r.item_id}`));
      const fromAttempts = [...attempts].reverse().filter((a) => a.status !== "in_progress").flatMap((a) =>
        a.results.map((r: Row) => {
          const key = `${a.test_id}#${r.id}`;
          const first_ever = !seen.has(key);
          seen.add(key);
          return { user_id: UID, test_id: a.test_id, item_id: r.id, attempt_id: a.id, correct: r.correct, evidence_ok: r.evidence_ok, error_code: r.error_code, first_ever };
        }));
      return [...responses, ...fromAttempts];
    },
    feedback: () => [],
  };
  return {
    auth: {
      onAuthStateChange(cb: (event: string, session: unknown) => void) {
        listeners.push(cb);
        setTimeout(() => cb("INITIAL_SESSION", session));
        return { data: { subscription: { unsubscribe() {} } } };
      },
      async signOut() {
        listeners.forEach((cb) => cb("SIGNED_OUT", null));
        return { error: null };
      },
      async signInWithPassword() {
        listeners.forEach((cb) => cb("SIGNED_IN", session));
        return { error: null };
      },
    },
    from: (table: string) => query(tables[table] ?? (() => [])),
    rpc,
  };
}

// Pure Reading helpers. No network, no React.
//   npm run test:app
import test from "node:test";
import assert from "node:assert/strict";
import { canCite, clockText, compactEvidence, itemProgress, pendingItems, progressStats, rpcMessage, sentenceText, toggleEvidence, unansweredCount } from "./reading.ts";

const content = {
  domain: "natural-sciences",
  passage: { id: "P1", title: "t", paragraphs: [{ id: "A", sentences: [{ id: "A1", text: "First." }, { id: "A2", text: "Second." }] }] },
  groups: [
    { type: "tfng", instructions: "", items: [{ id: "1", stem: "s1" }, { id: "2", stem: "s2" }] },
    { type: "headings", instructions: "", headings: [{ id: "i", text: "h" }], items: [{ id: "3", paragraph: "A" }] },
  ],
};

test("evidence: toggles, and refuses a third sentence", () => {
  assert.deepEqual(toggleEvidence([], "A1"), ["A1"]);
  assert.deepEqual(toggleEvidence(["A1"], "A2"), ["A1", "A2"]);
  assert.equal(toggleEvidence(["A1", "A2"], "A3"), null);
  assert.deepEqual(toggleEvidence(["A1", "A2"], "A1"), ["A2"]); // removing always works
});

test("evidence: Headings items cite only their paragraph; empty lists are not saved", () => {
  assert.equal(canCite({ id: "3", paragraph: "A" }, "A"), true);
  assert.equal(canCite({ id: "3", paragraph: "A" }, "B"), false);
  assert.equal(canCite({ id: "1", stem: "s" }, "B"), true);
  assert.deepEqual(compactEvidence({ 1: ["A1"], 2: [] }), { 1: ["A1"] });
});

test("clock text and unanswered count", () => {
  assert.equal(clockText(1200), "20:00");
  assert.equal(clockText(65.9), "1:05");
  assert.equal(clockText(-3), "0:00");
  assert.equal(unansweredCount(content, { 1: "TRUE", 2: "  " }), 2);
  assert.equal(sentenceText(content, "A2"), "Second.");
  assert.equal(sentenceText(content, "Z9"), "Z9");
});

test("Level 1 progress: done after a right answer or two tries; pending keeps set order", () => {
  const rows = [
    { test_id: "t", item_id: "1", correct: false },
    { test_id: "t", item_id: "1", correct: false },
    { test_id: "t", item_id: "2", correct: false },
    { test_id: "t", item_id: "3", correct: true },
    { test_id: "other", item_id: "2", correct: true },
  ];
  assert.deepEqual(itemProgress(rows, "t", "1"), { tries: 2, done: true });
  assert.deepEqual(itemProgress(rows, "t", "2"), { tries: 1, done: false });
  assert.deepEqual(itemProgress(rows, "t", "3"), { tries: 1, done: true });
  assert.deepEqual(itemProgress(rows, "t", "9"), { tries: 0, done: false });
  assert.deepEqual(pendingItems(content, rows, "t"), ["2"]);
  assert.deepEqual(pendingItems(content, [], "t"), ["1", "2", "3"]);
});

test("RPC errors become plain Russian in the informal form", () => {
  assert.match(rpcMessage({ code: "P0002", message: "test_not_found" }), /не найдено/);
  assert.match(rpcMessage({ code: "40001", message: "version_conflict" }), /другой вкладке/);
  assert.match(rpcMessage({ code: "P0002", message: "transfer_not_available" }), /недоступен/);
  assert.match(rpcMessage({ message: "TypeError: Failed to fetch" }), /Нет связи/);
  assert.match(rpcMessage({ code: "XX000", message: "boom" }), /Попробуй ещё раз/);
  for (const m of ["test_not_ready", "access_denied", "x"].map((message) => rpcMessage({ code: "1", message }))) {
    assert.doesNotMatch(m, /(?:^|\s)(Попробуйте|Обновите|Проверьте|Вы)\b|_/u, m);
  }
});

test("progress: first answers only, by type, transfer items in totals only, top traps", () => {
  const row = (test_id, item_id, correct, more = {}) => ({ test_id, item_id, correct, evidence_ok: null, error_code: null, first_ever: true, ...more });
  const rows = [
    row("T", "1", false, { error_code: "ERR-A", evidence_ok: false }),
    row("T", "1", true, { first_ever: false }), // second try: ignored
    row("T", "2", true, { evidence_ok: true }),
    row("T", "3", false, { error_code: "ERR-B" }),
    row("X", "9", false, { error_code: "ERR-A" }), // transfer test the student cannot read
  ];
  const s = progressStats(rows, [{ id: "T", content }]);
  assert.equal(s.total, 4);
  assert.equal(s.correct, 1);
  assert.deepEqual(s.byType, { tfng: { correct: 1, total: 2 }, ynng: { correct: 0, total: 0 }, headings: { correct: 0, total: 1 } });
  assert.deepEqual(s.evidence, { correct: 1, total: 2 });
  assert.deepEqual(s.traps, [{ code: "ERR-A", count: 2 }, { code: "ERR-B", count: 1 }]);
});

test("progress: empty input", () => {
  const s = progressStats([], []);
  assert.equal(s.total, 0);
  assert.deepEqual(s.traps, []);
});

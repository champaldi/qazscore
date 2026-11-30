// Pure pieces of the Reading screens: no React, no Supabase, so node:test can run them directly.

export type Sentence = { id: string; text: string };
export type Paragraph = { id: string; sentences: Sentence[] };
export type Item = { id: string; stem?: string; paragraph?: string };
export type Group = { type: "tfng" | "ynng" | "headings"; instructions: string; headings?: { id: string; text: string }[]; items: Item[] };
export type Content = { domain: string; passage: { id: string; title: string; paragraphs: Paragraph[] }; groups: Group[] };

export type Answers = Record<string, string>;
export type Evidence = Record<string, string[]>;

/** Student-facing names of the levels (Closed-Beta Spec, section 8). */
export const LEVEL_NAME: Record<number, string> = {
  1: "Учись с подсказками",
  2: "Практикуйся сам",
  3: "Тренировочный тест (20 минут)",
};

export const OPTIONS: Record<"tfng" | "ynng", string[]> = {
  tfng: ["TRUE", "FALSE", "NOT GIVEN"],
  ynng: ["YES", "NO", "NOT GIVEN"],
};

/** One-line meaning of each answer label (TFNG Methodology v3.4, section 1.1), shown at Levels 1-2 only. */
export const OPTION_MEANING: Record<"tfng" | "ynng", Record<string, string>> = {
  tfng: { TRUE: "текст подтверждает", FALSE: "текст противоречит", "NOT GIVEN": "в тексте нет информации" },
  ynng: { YES: "совпадает с мнением автора", NO: "противоречит мнению автора", "NOT GIVEN": "мнение автора неизвестно" },
};

/** Passage text sizes in px (A− / A+); index 1 is the default. */
export const TEXT_SIZES = [15, 17, 19, 21];
export const clampSize = (i: number) => Math.min(TEXT_SIZES.length - 1, Math.max(0, Number.isInteger(i) ? i : 1));

/** Students select at most this many sentences per item (enforced again by the database). */
export const EVIDENCE_MAX = 2;

/** Adds or removes a sentence. Returns null when adding would go over the limit. */
export function toggleEvidence(selected: string[], id: string, max = EVIDENCE_MAX): string[] | null {
  if (selected.includes(id)) return selected.filter((x) => x !== id);
  return selected.length >= max ? null : [...selected, id];
}

/** Sentences a student may cite for an item: Headings items only from their own paragraph. */
export function canCite(item: Item, paragraphId: string): boolean {
  return !item.paragraph || item.paragraph === paragraphId;
}

/** Drops empty evidence lists, so the saved object holds only items with a selection. */
export function compactEvidence(ev: Evidence): Evidence {
  return Object.fromEntries(Object.entries(ev).filter(([, ids]) => ids.length > 0));
}

/** "19:05" for 1145 seconds; never negative. */
export function clockText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export const allItems = (c: Content): Item[] => c.groups.flatMap((g) => g.items);

export function unansweredCount(c: Content, answers: Answers): number {
  return allItems(c).filter((it) => !answers[it.id]?.trim()).length;
}

export function sentenceText(c: Content, id: string): string {
  for (const p of c.passage.paragraphs) for (const s of p.sentences) if (s.id === id) return s.text;
  return id;
}

/** One row of the student's own item_responses, as the Level 1 screens read them. */
export type ResponseRow = { test_id: string; item_id: string; correct: boolean };

/** Level 1 progress of one item: check_item allows a second try only after a wrong first one. */
export function itemProgress(rows: ResponseRow[], testId: string, itemId: string): { tries: number; done: boolean } {
  const mine = rows.filter((r) => r.test_id === testId && r.item_id === itemId);
  return { tries: mine.length, done: mine.some((r) => r.correct) || mine.length >= 2 };
}

/** Item ids of a Level 1 set the student has not finished, in set order. */
export function pendingItems(c: Content, rows: ResponseRow[], testId: string): string[] {
  return allItems(c).map((it) => it.id).filter((id) => !itemProgress(rows, testId, id).done);
}

/** One row of item_responses as the progress screen reads it. */
export type StatRow = ResponseRow & { evidence_ok: boolean | null; error_code: string | null; first_ever: boolean };
type Tally = { correct: number; total: number };

/** Progress numbers from the student's own responses. Only first answers count (migration 06), so
 *  Level 1 second tries and retaken sets do not inflate the score. Items of tests the student cannot
 *  read (the transfer pool) count in the totals but not by type. */
export function progressStats(rows: StatRow[], tests: { id: string; content: Content }[]) {
  const typeOf = new Map<string, Group["type"]>();
  for (const t of tests) for (const g of t.content.groups) for (const it of g.items) typeOf.set(`${t.id}#${it.id}`, g.type);
  const first = rows.filter((r) => r.first_ever);
  const tally = (rs: { correct: boolean }[]): Tally => ({ correct: rs.filter((r) => r.correct).length, total: rs.length });
  const byType = Object.fromEntries(
    (["tfng", "ynng", "headings"] as const).map((type) => [type, tally(first.filter((r) => typeOf.get(`${r.test_id}#${r.item_id}`) === type))]),
  ) as Record<Group["type"], Tally>;
  const withEvidence = first.filter((r) => r.evidence_ok !== null);
  const counts = new Map<string, number>();
  for (const r of first) if (!r.correct && r.error_code) counts.set(r.error_code, (counts.get(r.error_code) ?? 0) + 1);
  const traps = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([code, count]) => ({ code, count }));
  return {
    ...tally(first),
    byType,
    evidence: { correct: withEvidence.filter((r) => r.evidence_ok).length, total: withEvidence.length },
    traps,
  };
}

/** Russian message for a failed RPC (Supabase returns the Postgres exception text as `message`). */
export function rpcMessage(err: { code?: string; message?: string } | null | undefined): string {
  const m = err?.message ?? "";
  if (/test_not_found|attempt_not_found/.test(m)) return "Задание не найдено или ещё не открыто.";
  if (/test_not_ready/.test(m)) return "Задание ещё готовится. Попробуй позже.";
  if (/access_denied|not_authenticated/.test(m)) return "Доступ закрыт. Обнови страницу или войди снова.";
  if (/transfer_not_available/.test(m)) return "Этот вопрос сейчас недоступен. Переходи к следующему.";
  if (/item_done/.test(m)) return "На этот вопрос ты уже ответил. Переходи к следующему.";
  if (/use_check_item|not_guided/.test(m)) return "Это задание откроется в разделе «Учись с подсказками».";
  if (/version_conflict/.test(m)) return "Ответы изменились в другой вкладке. Обнови страницу, чтобы продолжить.";
  if (!err?.code || /fetch|network/i.test(m)) return "Нет связи с сервером. Проверь интернет.";
  return "Что-то пошло не так. Попробуй ещё раз.";
}

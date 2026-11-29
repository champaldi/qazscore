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

/** Russian message for a failed RPC (Supabase returns the Postgres exception text as `message`). */
export function rpcMessage(err: { code?: string; message?: string } | null | undefined): string {
  const m = err?.message ?? "";
  if (/test_not_found|attempt_not_found/.test(m)) return "Задание не найдено или ещё не открыто.";
  if (/test_not_ready/.test(m)) return "Задание ещё готовится. Попробуй позже.";
  if (/access_denied|not_authenticated/.test(m)) return "Доступ закрыт. Обнови страницу или войди снова.";
  if (/use_check_item|not_guided/.test(m)) return "Это задание откроется в разделе «Учись с подсказками».";
  if (/version_conflict/.test(m)) return "Ответы изменились в другой вкладке. Обнови страницу, чтобы продолжить.";
  if (!err?.code || /fetch|network/i.test(m)) return "Нет связи с сервером. Проверь интернет.";
  return "Что-то пошло не так. Попробуй ещё раз.";
}

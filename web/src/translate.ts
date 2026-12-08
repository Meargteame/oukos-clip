/**
 * Translate a clip's captions into another language while keeping them in sync.
 *
 * The source words carry timings; a translation changes word count and order, so we translate line by
 * line and spread each translated line's words across that line's original time span. Sync stays tight
 * at the line level, which is all burned-in captions need.
 */
import type { Word } from "./captions.ts";
import { isSoundTag } from "./captions.ts";

export interface Line {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

const MIN_WORD_SECONDS = 0.05;

/** Group words into caption-sized lines (break on a real pause or after ~`maxSeconds`). */
export function toLines(words: readonly Word[], maxSeconds = 4, maxGap = 0.6): Line[] {
  const lines: Line[] = [];
  let current: Word[] = [];
  const flush = () => {
    if (!current.length) return;
    lines.push({
      text: current.map((w) => w.text).join(" "),
      start: current[0].start,
      end: current.at(-1)!.end,
    });
    current = [];
  };
  for (const word of words) {
    if (isSoundTag(word.text)) continue;
    const prev = current.at(-1);
    const gap = prev ? word.start - prev.end > maxGap : false;
    const long = current.length ? word.start - current[0].start >= maxSeconds : false;
    if (current.length && (gap || long)) flush();
    current.push(word);
    if (/[.!?]$/.test(word.text)) flush();
  }
  flush();
  return lines;
}

/** Spread one translated line's words evenly (by length) across [start, end]. */
export function spreadLine(text: string, start: number, end: number): Word[] {
  const parts = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (!parts.length) return [];
  const total = parts.reduce((sum, p) => sum + p.length + 1, 0);
  const span = Math.max(end - start, MIN_WORD_SECONDS * parts.length);
  const out: Word[] = [];
  let cursor = start;
  for (const part of parts) {
    const width = (span * (part.length + 1)) / total;
    out.push({ text: part, start: round(cursor), end: round(Math.min(end, cursor + width)) });
    cursor += width;
  }
  return out;
}

/** Re-time a set of translated lines back onto the original lines' spans. */
export function respread(lines: readonly Line[], translations: readonly string[]): Word[] {
  const out: Word[] = [];
  lines.forEach((line, i) => {
    out.push(...spreadLine(translations[i] ?? line.text, line.start, line.end));
  });
  return out;
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export const TRANSLATION_SCHEMA = {
  type: "OBJECT",
  properties: { lines: { type: "ARRAY", items: { type: "STRING" } } },
  required: ["lines"],
} as const;

/**
 * Translate the words into `targetLang` using the given generator (so this stays testable and the
 * Gemini details live in one place). Returns re-timed words; on any shape mismatch, returns the
 * originals unchanged rather than risking garbled captions.
 */
export async function translateWords(
  words: readonly Word[],
  targetLang: string,
  generate: (prompt: string, schema: unknown) => Promise<unknown>,
): Promise<Word[]> {
  const lines = toLines(words);
  if (!lines.length) return [...words];
  const numbered = lines.map((l, i) => `${i + 1}. ${l.text}`).join("\n");
  const prompt = [
    `Translate each numbered line into ${targetLang}.`,
    "Keep the same number of lines and the same order. Translate meaning, not word-for-word.",
    "Return JSON: { \"lines\": [ ...translated lines... ] } with exactly one entry per input line.",
    "",
    numbered,
  ].join("\n");
  const result = (await generate(prompt, TRANSLATION_SCHEMA)) as { lines?: unknown };
  const translations = Array.isArray(result?.lines) ? result.lines.map((t) => String(t)) : [];
  if (translations.length !== lines.length) return [...words];
  return respread(lines, translations);
}

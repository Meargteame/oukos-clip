import assert from "node:assert/strict";
import { test } from "node:test";
import { respread, spreadLine, toLines, translateWords } from "../src/translate.ts";

const words = [
  { text: "Hello", start: 0, end: 0.5 },
  { text: "world.", start: 0.5, end: 1 },
  { text: "This", start: 2, end: 2.3 },
  { text: "is", start: 2.3, end: 2.5 },
  { text: "great.", start: 2.5, end: 3 },
];

test("toLines breaks on sentence ends and pauses", () => {
  const lines = toLines(words);
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], { text: "Hello world.", start: 0, end: 1 });
  assert.equal(lines[1].start, 2);
});

test("spreadLine lays words across the span in order and in bounds", () => {
  const out = spreadLine("hola mundo amigo", 0, 3);
  assert.equal(out.length, 3);
  assert.equal(out[0].start, 0);
  assert.ok(out[2].end <= 3 && out[0].start < out[1].start && out[1].start < out[2].start);
});

test("respread keeps each translated line inside its original span", () => {
  const lines = toLines(words);
  const out = respread(lines, ["Hola mundo.", "Esto es genial."]);
  assert.ok(out.every((w) => w.start >= 0 && w.end <= 3.001));
  assert.ok(out.some((w) => w.text === "Hola") && out.some((w) => w.text === "genial."));
});

test("translateWords falls back to originals when the line count mismatches", async () => {
  const out = await translateWords(words, "Spanish", async () => ({ lines: ["only one line"] }));
  assert.deepEqual(out, words); // mismatch -> unchanged
});

test("translateWords re-times a correct translation", async () => {
  const out = await translateWords(words, "Spanish", async () => ({ lines: ["Hola mundo.", "Esto es genial."] }));
  assert.ok(out.length >= 4 && out.every((w) => w.end <= 3.001));
});

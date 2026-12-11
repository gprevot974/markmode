// Text objects (`mi`, `ma`), bracket matching (`mm`) and surround (`ms`,
// `mr`, `md`). Plain-text versions of Helix's: no tree-sitter, which suits
// prose fine.

import type { Text } from "@codemirror/state";
import { type Range, range, cursor } from "./range.ts";

const WORD = /[\p{L}\p{N}\p{M}_]/u;
const isWordChar = (ch: string | undefined) => ch !== undefined && WORD.test(ch);
const isLongWordChar = (ch: string | undefined) => ch !== undefined && !/\s/.test(ch);
const isBlankSpace = (ch: string | undefined) => ch === " " || ch === "\t";

const OPEN_TO_CLOSE: Record<string, string> = { "(": ")", "[": "]", "{": "}", "<": ">" };
const CLOSE_TO_OPEN: Record<string, string> = { ")": "(", "]": "[", "}": "{", ">": "<" };

/** Normalizes either side of a pair to its (open, close) characters. */
export function pairFor(ch: string): [string, string] {
  if (OPEN_TO_CLOSE[ch]) return [ch, OPEN_TO_CLOSE[ch]];
  if (CLOSE_TO_OPEN[ch]) return [CLOSE_TO_OPEN[ch], ch];
  return [ch, ch];
}

// ── Words ────────────────────────────────────────────────────────────────────

export function wordObject(text: string, r: Range, around: boolean, long: boolean): Range {
  const isW = long ? isLongWordChar : isWordChar;
  const pos = cursor(text, r);
  const ch = text[pos];
  // On whitespace: select the run of blanks.
  if (!isW(ch)) {
    if (!isBlankSpace(ch)) return r;
    let s = pos;
    let e = pos;
    while (isBlankSpace(text[s - 1])) s--;
    while (isBlankSpace(text[e])) e++;
    return range(s, e);
  }
  let start = pos;
  let end = pos;
  while (start > 0 && isW(text[start - 1])) start--;
  while (end < text.length && isW(text[end])) end++;
  if (around) {
    // Prefer trailing whitespace; fall back to leading, like Helix.
    if (isBlankSpace(text[end])) while (isBlankSpace(text[end])) end++;
    else while (isBlankSpace(text[start - 1])) start--;
  }
  return range(start, end);
}

// ── Paragraphs ───────────────────────────────────────────────────────────────

export function paragraphObject(doc: Text, r: Range, around: boolean): Range {
  const text = doc.toString();
  const pos = cursor(text, r);
  const blank = (n: number) => doc.line(n).text.trim() === "";
  let first = doc.lineAt(pos).number;
  const kind = blank(first);
  let last = first;
  while (first > 1 && blank(first - 1) === kind) first--;
  while (last < doc.lines && blank(last + 1) === kind) last++;
  if (around && !kind) while (last < doc.lines && blank(last + 1)) last++;
  const end = last < doc.lines ? doc.line(last + 1).from : doc.length;
  return range(doc.line(first).from, end);
}

// ── Pairs ────────────────────────────────────────────────────────────────────

/**
 * The pair enclosing a position: where its opening and closing delimiters
 * start, and how long each is (2 for `**bold**`, 1 for brackets).
 */
export type Pair = [open: number, close: number, size: number];

/** The pair of `ch` enclosing `pos`. */
export function findEnclosingPair(text: string, pos: number, ch: string): Pair | null {
  const [open, close] = pairFor(ch);
  if (open === close) return findSymmetricPair(text, pos, open);

  // Standing on the open or close character counts as inside that pair.
  let start: number | null = null;
  if (text[pos] === open) start = pos;
  else {
    let depth = 0;
    const from = text[pos] === close ? pos - 1 : pos;
    for (let i = from; i >= 0; i--) {
      if (text[i] === close && i !== pos) depth++;
      else if (text[i] === open) {
        if (depth === 0) {
          start = i;
          break;
        }
        depth--;
      }
    }
  }
  if (start === null) return null;
  const end = matchForward(text, start, open, close);
  return end === null || end < pos ? null : [start, end, 1];
}

function matchForward(text: string, start: number, open: string, close: string): number | null {
  let depth = 0;
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close) {
      if (depth === 0) return i;
      depth--;
    }
  }
  return null;
}

function matchBackward(text: string, end: number, open: string, close: string): number | null {
  let depth = 0;
  for (let i = end - 1; i >= 0; i--) {
    if (text[i] === close) depth++;
    else if (text[i] === open) {
      if (depth === 0) return i;
      depth--;
    }
  }
  return null;
}

// Quotes, emphasis and any other symmetric character pair up within a line,
// as runs of it: `**` pairs with the next `**` and `*` with the next `*`, so
// `mi*` in `**bold *and* more**` selects `and` on "and", and the whole inside
// of the bold elsewhere. A `*` or `_` run followed by a blank opens no pair and
// one after a blank closes none, as in Markdown, so a list bullet pairs with
// nothing.
function findSymmetricPair(text: string, pos: number, q: string): Pair | null {
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
  let lineEnd = text.indexOf("\n", pos);
  if (lineEnd === -1) lineEnd = text.length;
  const flanking = q === "*" || q === "_";
  const blank = (i: number) => i < lineStart || i >= lineEnd || /\s/.test(text[i]);
  // Runs that may still be closed.
  const opens: { at: number; size: number }[] = [];
  for (let i = lineStart; i < lineEnd; ) {
    if (text[i] !== q) {
      i++;
      continue;
    }
    let j = i;
    while (j < lineEnd && text[j] === q) j++;
    const size = j - i;
    const k = !flanking || !blank(i - 1) ? opens.findLastIndex((o) => o.size === size) : -1;
    if (k >= 0) {
      const { at } = opens[k];
      // Runs left open inside this pair never close.
      opens.length = k;
      // Pairs close inner first, so the first one around the position is the closest.
      if (at <= pos && pos < j) return [at, i, size];
    } else if (!flanking || !blank(j)) opens.push({ at: i, size });
    i = j;
  }
  return null;
}

const ANY_PAIR = ["(", "[", "{", '"', "'", "`"];

/** The smallest pair of any kind around the cursor, for `mim` / `mam`. */
export function findClosestPair(text: string, pos: number): Pair | null {
  let best: Pair | null = null;
  for (const ch of ANY_PAIR) {
    const p = findEnclosingPair(text, pos, ch);
    if (p && (!best || p[1] - p[0] < best[1] - best[0])) best = p;
  }
  return best;
}

export function pairObject(text: string, r: Range, ch: string, around: boolean): Range {
  const pos = cursor(text, r);
  const pair = ch === "m" ? findClosestPair(text, pos) : findEnclosingPair(text, pos, ch);
  if (!pair) return r;
  const [open, close, size] = pair;
  return around ? range(open, close + size) : range(open + size, close);
}

/** `mm`: the matching bracket of the one under the cursor, or of the enclosing pair. */
export function matchBracket(text: string, pos: number): number | null {
  const ch = text[pos];
  if (OPEN_TO_CLOSE[ch]) return matchForward(text, pos, ch, OPEN_TO_CLOSE[ch]);
  if (CLOSE_TO_OPEN[ch]) return matchBackward(text, pos, CLOSE_TO_OPEN[ch], ch);
  const pair = findClosestPair(text, pos);
  return pair ? pair[1] : null;
}

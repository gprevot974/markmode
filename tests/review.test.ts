import { describe, expect, it } from "vitest";
import { EditorSelection, EditorState, Text, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Chunk } from "@codemirror/merge";
import { lineMatches, pairSimilarLines, proseDiff } from "../src/diff.ts";
import { findMarkup, noteMarkup, stripComments } from "../src/criticmarkup.ts";
import { diffPreview } from "../src/history.ts";
import { acceptEdits, changeEntries, changePreview, changesOf, editsAtSelection, originalOf, rejectEdits, reviewSlot } from "../src/review.ts";

/** Applies a diff to `a`, checking that the text between changes is equal on both sides. */
function apply(a: string, b: string): string {
  let out = "";
  let posA = 0;
  let posB = 0;
  for (const c of proseDiff(a, b)) {
    expect(a.slice(posA, c.fromA)).toBe(b.slice(posB, c.fromB));
    out += a.slice(posA, c.fromA) + b.slice(c.fromB, c.toB);
    posA = c.toA;
    posB = c.toB;
  }
  expect(a.slice(posA)).toBe(b.slice(posB));
  return out + a.slice(posA);
}

describe("proseDiff", () => {
  it("turns one text into the other", () => {
    const words = ["alpha", "beta", "gamma", "", "delta\n", "x"];
    let seed = 7;
    const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const text = () => Array.from({ length: Math.floor(rand() * 12) }, () => words[Math.floor(rand() * words.length)]).join("\n");
    for (let i = 0; i < 300; i++) {
      const a = text();
      const b = text();
      expect(apply(a, b)).toBe(b);
    }
    expect(apply("x", "x\ny")).toBe("x\ny");
    expect(apply("x\ny\n", "")).toBe("");
  });

  it("keeps changes to the paragraphs they are in", () => {
    const a = "# T\n\nOne stays.\n\nTwo changes here.\n\nThree stays.\n\nFour goes.\n\nFive stays.\n\nLast.\n";
    const b = "# T\n\nOne stays.\n\nTwo has changed here.\n\nThree stays.\n\nFive stays.\n\nLast.\n\nA new end.\n";
    const chunks = Chunk.build(Text.of(a.split("\n")), Text.of(b.split("\n")), { override: proseDiff });
    expect(chunks.length).toBe(3);
  });

  it("keeps an edited last line apart from a section added after it", () => {
    const a = "- One stays.\n- A searchable palette, so features can be found.\n";
    const b = "- One stays.\n- A searchable palette, so features can be found easily.\n\n## New section\n\nLots of new text.\n";
    const cs = proseDiff(a, b);
    expect(cs.length).toBe(2);
    expect(b.slice(cs[0].fromB, cs[0].toB)).toBe(" easily");
    expect(a.slice(cs[1].fromA, cs[1].toA)).toBe("");
    expect(b.slice(cs[1].fromB, cs[1].toB)).toBe("\n## New section\n\nLots of new text.\n");
    expect(apply(a, b)).toBe(b);
  });

  it("pairs only lines that share most of their words", () => {
    expect(pairSimilarLines(["the quick brown fox\n", "gone\n"], ["", "a quick brown fox\n", "new\n"])).toEqual([[0, 1]]);
    expect(pairSimilarLines(["a\n"], ["b\n"])).toEqual([]);
  });

  it("finds a shortest edit script of lines", () => {
    expect(lineMatches([1, 2, 3, 4], [1, 3, 4, 5], 10)).toEqual([[0, 0], [2, 1], [3, 2]]);
    expect(lineMatches([1, 2], [3, 4], 1)).toBeNull();
  });
});

describe("CriticMarkup", () => {
  it("finds notes and highlights", () => {
    const text = "A {==word==}{>>why?<<} and {>>a note<<} and {==just this==}.";
    expect(findMarkup(text).map((m) => text.slice(m.from, m.to))).toEqual(["{==word==}{>>why?<<}", "{>>a note<<}", "{==just this==}"]);
    expect(findMarkup("no {>>note\n\nacross paragraphs<<}")).toEqual([]);
    expect(noteMarkup(" a <<} b ")).toBe("{>>a << } b<<}");
  });

  it("leaves comments out of exports, but not code", () => {
    const src = "Text {==kept==}{>>note<<} here. {>>end note<<}\n{>>alone<<}\nNext line.\n\n```\n{>>code<<}\n```\n";
    expect(stripComments(src)).toBe("Text kept here.\nNext line.\n\n```\n{>>code<<}\n```\n");
  });
});

describe("history preview", () => {
  it("shows removed and added lines with context", () => {
    const p = diffPreview("a\nb\nc\nd\ne\nf\ng\n", "a\nb\nc\nD\ne\nf\ng\n");
    expect(p.text.split("\n").slice(1)).toEqual(["⋯", "b", "c", "d", "D", "e", "f", "⋯"]);
    expect(p.classes!.slice(1)).toEqual(["pk-skip", "", "", "pk-del", "pk-add", "", "", "pk-skip"]);
    expect(diffPreview("same", "same").text).toBe("same as the current text");
  });
});

describe("reflow", async () => {
  const { reflow } = await import("../src/reflow.ts");
  it("wraps paragraphs, keeping list and quote markers", () => {
    expect(reflow("one two three four five six", 13)).toBe("one two three\nfour five six");
    expect(reflow("- one two three four", 12)).toBe("- one two\n  three four");
    expect(reflow("> one two three four", 12)).toBe("> one two\n> three four");
    expect(reflow("1. one\n   two three four five", 14)).toBe("1. one two\n   three four\n   five");
  });

  it("leaves headings, code and tables alone", () => {
    const src = "# A long heading here\n\n```\na long code line here\n```\n\n| a | b |\n\n    indented code line";
    expect(reflow(src, 8)).toBe(src);
  });

  it("joins short lines and keeps paragraphs and hard breaks apart", () => {
    expect(reflow("a\nb\n\nc  \nd", 80)).toBe("a b\n\nc  \nd");
  });
});

describe("changes picker", () => {
  const original = "# T\n\none\ntwo\nthree\nfour\nfive\nsix\n\n- last item\n";
  const now = "# T\n\none\ntwo\nthree\nfive\nsix\n\n- last item here\n\n## New\n\nText.\n";
  const state = EditorState.create({ doc: now, extensions: reviewSlot(Text.of(original.split("\n"))) });

  it("lists each change with where it is and what it did", () => {
    const entries = changeEntries(state);
    expect(entries.map((e) => [e.line, e.kind, e.text])).toEqual([
      [6, "removed", "four"],
      // The library groups changes on adjacent lines into one.
      [9, "changed", "- last item here"],
    ]);
  });

  it("previews a change with the lines around it", () => {
    const [removed, changed] = changeEntries(state);
    const p = changePreview(state, removed);
    expect(p.text.split("\n")).toEqual(["⋯", "one", "two", "three", "four", "five", "six", "", "⋯"]);
    expect(p.classes).toEqual(["pk-skip", "", "", "", "pk-del", "", "", "", "pk-skip"]);
    expect(p.line).toBe(5);
    expect(changePreview(state, changed).classes).toContain("pk-add");
  });
});

describe("single edits", () => {
  // Edits in consecutive paragraphs: the library groups them into one change.
  const original = "One red fish.\n\nTwo blue fish.\n\nThree fish.\n";
  const now = "One green fish.\n\nTwo blue whales.\n\nThree fish.\n";
  const at = (pos: number) => {
    let state = EditorState.create({ doc: now, extensions: reviewSlot(Text.of(original.split("\n"))), selection: EditorSelection.single(pos, pos + 1) });
    const view = {
      get state() {
        return state;
      },
      dispatch: (spec: TransactionSpec) => (state = state.update(spec).state),
    } as unknown as EditorView;
    return view;
  };
  const left = (view: EditorView) => changesOf(view.state).length;

  it("are one change of several edits", () => {
    expect(left(at(0))).toBe(1);
    expect(changesOf(at(0).state)[0].changes.length).toBe(2);
  });

  it("finds only the edit under the cursor", () => {
    const view = at(now.indexOf("green") + 2);
    const edits = editsAtSelection(view.state);
    expect(edits.map((e) => view.state.sliceDoc(e.fromB, e.toB))).toEqual(["green"]);
    expect(editsAtSelection(at(now.indexOf("Three")).state)).toEqual([]);
  });

  it("accepts one edit, leaving the other under review", () => {
    const view = at(now.indexOf("green"));
    acceptEdits(view, editsAtSelection(view.state));
    expect(view.state.doc.toString()).toBe(now);
    expect(originalOf(view.state).toString()).toBe("One green fish.\n\nTwo blue fish.\n\nThree fish.\n");
    expect(left(view)).toBe(1);
    expect(changesOf(view.state)[0].changes.length).toBe(1);
  });

  it("rejects one edit, leaving the other under review", () => {
    const view = at(now.indexOf("whales"));
    rejectEdits(view, editsAtSelection(view.state));
    expect(view.state.doc.toString()).toBe("One green fish.\n\nTwo blue fish.\n\nThree fish.\n");
    expect(originalOf(view.state).toString()).toBe(original);
    expect(left(view)).toBe(1);
  });

  it("takes every edit a selection covers", () => {
    const view = at(0);
    view.dispatch({ selection: EditorSelection.single(0, now.length) });
    expect(editsAtSelection(view.state).length).toBe(2);
    acceptEdits(view, editsAtSelection(view.state));
    expect(left(view)).toBe(0);
  });
});

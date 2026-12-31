// The code check screen's parts that need no browser: what an answer sends, the map's order, and the try-it page's memory.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Card } from "../src/card.ts";
import type { RunCheckProps } from "../src/code/types.ts";
import { mapHeadline, mapOrder, shortPath, splitAsk, undent } from "../app/code-text.ts";
import { answersJson, demoMap, demoServer } from "../app/demo-log.ts";
import { FOLD, fold, opening, parseDiff } from "../app/demo-diff.ts";
import { postJson, postMark, postWords, type CodeAnswer } from "../app/reviews.ts";

const check = (n: number, file = "src/a.ts"): Card => {
  const props: RunCheckProps = {
    title: `Change ${n}`, file, ask: "A caller passes 1. What comes back, and why?", answer: "It returns 2.", why: "It adds one.", code: "f(1)", printed: "2",
    line: { file, start: 3, text: "return x + 1" }, unsandboxed: false, again: false,
  };
  return { id: `code--demo-${n}`, concept: `Change ${n}`, spec: { root: "card", elements: { card: { type: "Beats", props: {}, children: ["check"] }, check: { type: "RunCheck", props } } } } as unknown as Card;
};
const said = (id: string, review: string, words: string | null = "It adds one.", ms = 12_400): CodeAnswer => ({ id, variant: 0, review, words, ms });
/** A server that answers each request in turn; a number is a status with no body, "gone" a dropped connection. */
function replies(...queue: (object | number | "gone")[]) {
  const sent: { path: string; body: any }[] = [], events: string[] = [];
  vi.stubGlobal("dispatchEvent", (e: Event) => events.push(e.type));
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    sent.push({ path, body: JSON.parse(String(init.body)) });
    const r = queue.shift()!;
    if (r === "gone") throw new TypeError("Failed to fetch");
    return typeof r === "number" ? new Response("{}", { status: r }) : new Response(JSON.stringify(r));
  });
  return { sent, events };
}

function demo(cards: Card[]) {
  const server = demoServer(cards);
  vi.stubGlobal("fetch", server.fetch);
  vi.stubGlobal("dispatchEvent", () => true);
  return server;
}
afterEach(() => vi.unstubAllGlobals());

describe("an answer to a code check", () => {
  const grade = { verdict: "partly", got: "The outcome.", missed: "The reason." };
  it("sends the words once and gives back the grade, also to a screen that opens again meanwhile", async () => {
    const { sent, events } = replies({ ok: true, saved: true, grade });
    const a = said("code--x", "once");
    const [first, second] = await Promise.all([postWords(a), postWords(a)]);
    expect(sent).toEqual([{ path: "/api/code-answer", body: a }]);
    expect(first).toEqual({ grade, saved: true });
    expect(second).toBe(first);
    expect(events).toEqual(["review-settled"]);
  });

  it("tries again with the same review id when the connection drops, and gives up when the server refuses", async () => {
    const dropped = replies("gone", { ok: true, saved: true, grade });
    expect(await postWords(said("code--x", "dropped"))).toMatchObject({ saved: true });
    expect(dropped.sent.map((s) => s.body.review)).toEqual(["dropped", "dropped"]);
    const refused = replies(400);
    expect(await postWords(said("code--x", "refused"))).toBeNull();
    expect(refused.sent).toHaveLength(1);
  });

  it("can send a failed answer again", async () => {
    replies(400);
    await postWords(said("code--x", "later"));
    replies({ ok: true, saved: true, grade });
    expect(await postWords(said("code--x", "later"))).toMatchObject({ saved: true });
  });

  it("asks for the person's own mark only when nothing graded it, and says when an answer can't count", async () => {
    replies({ ok: true, saved: false, grade: null });
    expect(await postWords(said("code--x", "ungraded"))).toEqual({ grade: null, saved: false });
    replies({ ok: true, saved: false, grade });
    expect(await postWords(said("code--x", "early"))).toEqual({ grade, saved: false, closed: "early" });
    replies(429);
    expect(await postWords(said("code--x", "capped"))).toEqual({ grade: null, saved: false, closed: "capped" });
  });

  it("sends a mark without the words, and calls it saved only when the server saved it", async () => {
    const { sent } = replies({ ok: true, saved: true }, { ok: true, saved: false }, 429, 409, "gone");
    const a = said("code--x", "marked"), outcomes = [];
    for (let i = 0; i < 5; i++) outcomes.push(await postMark(a, "right"));
    expect(outcomes).toEqual(["saved", "early", "capped", "late", "failed"]);
    expect(sent[0]).toEqual({ path: "/api/code-mark", body: { review: "marked", id: "code--x", variant: 0, ms: 12_400, verdict: "right" } });
  });
});

describe("the question on screen", () => {
  it("sets the situation apart from what is asked, and loses no word", () => {
    expect(splitAsk('A user ranks "a b." twice. They run `f()`. What comes back, and why?')).toEqual(['A user ranks "a b." twice. They run `f()`.', "What comes back, and why?"]);
    expect(splitAsk("You click Save. Does it reach the button? Why?")).toEqual(["You click Save.", "Does it reach the button? Why?"]);
    expect(splitAsk('A user asks "Where is it?", then "Thanks". Which part stays?')).toEqual(['A user asks "Where is it?", then "Thanks".', "Which part stays?"]);
  });
  it("shows a question with no situation, or no question mark, whole", () => {
    expect(splitAsk("What does this return?")).toEqual(["", "What does this return?"]);
    expect(splitAsk("A user saves. Say what happens.")).toEqual(["", "A user saves. Say what happens."]);
  });
});

describe("the map", () => {
  it("puts files no one has explained first, then the least explained", () => {
    const rows = [{ file: "done", checks: 2, explained: 2 }, { file: "half", checks: 2, explained: 1 }, { file: "none-1", checks: 1, explained: 0 }, { file: "none-3", checks: 3, explained: 0 }];
    expect(mapOrder(rows).map((r) => r.file)).toEqual(["none-3", "none-1", "half", "done"]);
    expect(mapHeadline(rows)).toEqual(["Two files no one has explained.", "Someone has explained two others."]);
    expect(mapHeadline([])[0]).toBe("No checks yet.");
  });
});

describe("code on a narrow pane", () => {
  it("cuts a long path from the front, so the file name stays", () => {
    expect(shortPath("src/a.ts")).toBe("src/a.ts");
    expect(shortPath("packages/core/src/internal/path/normalize/join.py", 30)).toBe("…/path/normalize/join.py");
    expect(shortPath("x".repeat(90))).toBe("x".repeat(90));
  });
  it("drops only the indentation every line shares, and keeps blank lines", () => {
    expect(undent("    if (a)\n\n      b();")).toBe("if (a)\n\n  b();");
    expect(undent("\tx\n\t\ty")).toBe("x\n\ty");
    expect(undent("a\n  b")).toBe("a\n  b");
  });
});

describe("the try-it page", () => {
  it("leaves the mark to the person, and takes their last one", async () => {
    const cards = [check(1)], server = demo(cards), a = said(cards[0]!.id, "t1");
    expect(await postWords(a)).toEqual({ grade: null, saved: false });
    expect(server.played().map((p) => p.mark)).toEqual([null]);
    expect(await postMark(a, "wrong")).toBe("saved");
    expect(await postMark(a, "right")).toBe("saved");
    expect(server.played().map((p) => p.mark)).toEqual(["right"]);
  });

  it("counts I don't know as missed without asking for a mark", async () => {
    const cards = [check(1)], server = demo(cards);
    expect(await postWords(said(cards[0]!.id, "t2", null))).toMatchObject({ saved: true, grade: { verdict: "wrong" } });
    expect(server.played()).toMatchObject([{ words: null, mark: "wrong" }]);
  });

  it("shows each file's own count on the map, and a miss only as not explained", async () => {
    const cards = [check(1), check(2), check(3, "src/b.ts")], server = demo(cards);
    for (const [i, mark] of (["right", "wrong", "wrong"] as const).entries()) { const a = said(cards[i]!.id, `t3-${i}`); await postWords(a); await postMark(a, mark); }
    expect(demoMap(server.played())).toEqual([{ file: "src/a.ts", checks: 2, explained: 1 }, { file: "src/b.ts", checks: 1, explained: 0 }]);
  });

  it("copies only what the person typed and pressed; an undone flag leaves no trace", async () => {
    const cards = [check(1), check(2)], server = demo(cards), a = said(cards[0]!.id, "t4", 'It "adds" one.');
    await postWords(a);
    await postMark(a, "right");
    await postWords(said(cards[1]!.id, "t5", null, 31_000));
    await postJson("/api/code-flag", { id: cards[0]!.id, variant: 0, reason: "trivial" });
    await postJson("/api/code-flag", { id: cards[0]!.id, variant: 0, reason: null });
    await postJson("/api/code-flag", { id: cards[1]!.id, variant: 0, reason: "unfair" });
    expect(JSON.parse(answersJson(server.played()))).toEqual({ had: 1, of: 2, answers: [
      { id: "code--demo-1", words: 'It "adds" one.', mark: "right", ms: 12_400, flag: null },
      { id: "code--demo-2", words: null, mark: "wrong", ms: 31_000, flag: "unfair" },
    ] });
  });
});

describe("a stranger's change on the try-it page", () => {
  const lines = (n: number, name = "x") => Array.from({ length: n }, (_, i) => `+${name}${i}`).join("\n");
  const area = { file: "src/a.ts", symbol: "f", line: { file: "src/a.ts", start: 150 } };

  it("reads files and hunks, and never takes a removed line for a file header", () => {
    const files = parseDiff("commit abc\n\ndiff --git a/q.sql b/q.sql\n--- a/q.sql\n+++ b/q.sql\n@@ -3,3 +3,2 @@ top\n--- old note\n keep\n-x\n+y\n\\ No newline at end of file\ndiff --git a/gone b/gone\n--- a/gone\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n");
    expect(files.map((f) => f.path)).toEqual(["q.sql", "gone"]);
    expect(files[0]!.hunks[0]).toEqual({ context: "top", lines: [{ sign: "-", text: "-- old note" }, { sign: " ", text: "keep", line: 3 }, { sign: "-", text: "x" }, { sign: "+", text: "y", line: 4 }] });
  });

  it("shows a short diff whole, and folds a long one to the part that decides the answer", () => {
    expect(fold(parseDiff(`--- a/src/a.ts\n+++ b/src/a.ts\n@@ -0,0 +1,3 @@\n${lines(3)}`), area)).toBeNull();
    const long = parseDiff(`--- a/other.ts\n+++ b/other.ts\n@@ -0,0 +1,50 @@\n${lines(50, "o")}\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -0,0 +1,2 @@\n${lines(2)}\n@@ -0,0 +100,90 @@\n${lines(90, "far")}`);
    const [file, ...rest] = fold(long, area)!;
    expect(rest).toEqual([]);
    expect(file!.path).toBe("src/a.ts");
    expect(file!.hunks[0]!.lines).toHaveLength(FOLD);
    expect(file!.hunks[0]!.lines.some((l) => l.line === 150)).toBe(true);
  });

  it("opens with plain paragraphs, without headings, code, or the names in sign-off lines", () => {
    expect(opening("Title\n\n## Why\nIt was\nslow for `List<T>`, see [this](http://x).\n\n- one\n- two\n\n```\ncode\n```\n<!-- hi -->\nCo-authored-by: A <a@b.c>\n", "Title")).toBe("It was slow for `List<T>`, see this.\n\n- one\n- two");
    const cut = opening("word ".repeat(400), "T");
    expect(cut.length).toBeLessThanOrEqual(601);
    expect(cut.endsWith("word…")).toBe(true);
  });
});

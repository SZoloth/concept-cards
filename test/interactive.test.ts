import { beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beatErrors, parseCard } from "../src/card.ts";
import { frameIssues, frameText } from "../src/frame.ts";
import { append, loadEvents, slug, state } from "../src/session.ts";
import { frameDoc, POLICY } from "../app/frame.tsx";
import { Payoffs } from "../app/payoffs.tsx";
import { serve } from "../src/server.ts";

const example = () => JSON.parse(readFileSync(join(__dirname, "../examples/delays-make-stocks-swing.json"), "utf8"));
/** The example's drawing as a question may show it: without the steps that explain it. */
const drawing = () => { const { steps: _, ...props } = example().spec.elements.sim.props; return props; };
const errorsOf = (c: unknown) => { const r = parseCard(c); return r.ok ? [] : r.errors; };
const SLOW = 60_000;
const slider = '<label>Delay<input type="range" id="d"></label>';
const issues = (html: string) => frameIssues(html).map((i) => `${i.level}: ${i.message}`).join("\n");

beforeEach(() => { process.env.CONCEPT_CARDS_DIR = mkdtempSync(join(tmpdir(), "cc-")); });

describe("an Interactive's code", () => {
  it("passes when it is self-contained and has something to work", () => {
    expect(issues(`<svg xmlns="http://www.w3.org/2000/svg"></svg>${slider}<script>document.getElementById("d").addEventListener("input", () => {})</script>`)).toBe("");
  });

  it.each([
    ["a still picture", "<svg></svg>", /only look/],
    ["a remote script", `${slider}<script src="//cdn.example.com/d3.js"></script>`, /network.*[\s\S]*src can't load/],
    ["a fetch", `${slider}<script>fetch("/api/state")</script>`, /fetch\(\) needs the network/],
    ["a nested frame", `${slider}<iframe></iframe>`, /<iframe> does nothing/],
    ["a policy of its own", `${slider}<meta http-equiv="refresh" content="0;url=x">`, /<meta> does nothing/],
    ["storage", `${slider}<script>localStorage.x = 1</script>`, /localStorage is blocked/],
    ["leaving", `${slider}<script>location.href = "x"</script>`, /must not navigate/],
    ["posing as the frame", `${slider}<script>parent.postMessage({}, "*")</script>`, /must not navigate or post/],
    ["a syntax error", `${slider}<script>const a = ;</script>`, /doesn't parse/],
    ["a syntax error in a module", `${slider}<script type="module">const a = ;</script>`, /doesn't parse/],
    ["an open script", `${slider}<script>let a = 1`, /not closed/],
    ["a height that feeds itself", `<style>body{min-height:100vh}</style>${slider}`, /vh units/],
  ])("refuses %s", (_, html, why) => expect(issues(html)).toMatch(why));

  it("only hints at colors and motion, which are the author's call", () => {
    const out = issues(`<style>p{color:#fff}</style>${slider}<script>requestAnimationFrame(() => {})</script>`);
    expect(out).toMatch(/warn: a fixed color/);
    expect(out).toMatch(/warn: it moves by itself/);
    expect(out).not.toMatch(/error/);
    expect(issues(`<style>#bed{gap:1px}</style>${slider}<svg><path fill="url(#abc)"/></svg><script>document.querySelector("#bed")</script>`)).toBe("");
  });

  it("reads the words the markup shows and leaves the code out", () => {
    expect(frameText('<style>.a{}</style><p>Ship <b>more</b> boxes</p><label>Delay<input></label><script>const API_KEY = "x"</script>')).toBe("Ship more boxes\nDelay");
    const c = example();
    c.spec.elements.sim.props.html += "<p>The WMS counts boxes.</p>";
    expect(errorsOf(c).join()).toMatch(/"WMS" looks like a domain term/);
  });
});

describe("the frame", () => {
  it("puts the policy ahead of the author's code and lets nothing load", () => {
    const doc = frameDoc("<p>mine</p>", { "--fg": "#fff" });
    expect(doc.indexOf(POLICY)).toBeLessThan(doc.indexOf("mine"));
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("<script>"));
    expect(POLICY).toMatch(/^default-src 'none'/);
    expect(POLICY).not.toMatch(/https?:|\*|connect-src|unsafe-eval/);
  });

  it("is kept from other sites by the page's own policy", async () => {
    const server = serve(0);
    await new Promise((ok) => server.once("listening", ok));
    try {
      const r = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
      if (r.status === 200) expect(r.headers.get("content-security-policy")).toMatch(/frame-src 'none'/);
    } finally { server.close(); }
  });
});

describe("a card with an Interactive and a Go deeper", () => {
  it("is valid, and counts its Interactive as the drawing to work", () => {
    const c = example();
    expect(errorsOf(c)).toEqual([]);
    delete c.spec.elements.loop;
    c.spec.elements.card.children = c.spec.elements.card.children.filter((k: string) => k !== "loop");
    expect(errorsOf(c)).toEqual([]);
  });

  it("names each slider for a screen reader and the tutor, not its output", () => {
    const html: string = example().spec.elements.sim.props.html;
    const inputs = [...html.matchAll(/<input id="(\w+)"/g)].map((m) => m[1]);
    expect(inputs).toHaveLength(3);
    for (const id of inputs) expect(html).toContain(`<label class="lever tnum" for="${id}">`);
  });

  it("holds one Interactive at most, and still reads a stored one that breaks a newer rule", () => {
    const c = example();
    c.spec.elements.again = c.spec.elements.sim;
    c.spec.elements.card.children.splice(3, 0, "again");
    expect(errorsOf(c).join()).toMatch(/Interactive at most once/);
    const old = example();
    old.spec.elements.sim.props.html = "<svg></svg>";
    expect(errorsOf(old).join()).toMatch(/sim \(Interactive\)\.html: the learner can only look/);
    expect(parseCard(old, { strict: false }).ok).toBe(true);
  });

  it("lets Go deeper run to 35 words a sentence, and no further than half past that", () => {
    const say = (n: number) => { const c = example(); c.deeper.sections[0].body = `${"word ".repeat(n - 1)}word.`; return parseCard(c); };
    expect(say(34)).toMatchObject({ ok: true, warnings: [] });
    expect(say(40)).toMatchObject({ ok: true, warnings: [expect.stringMatching(/deeper\.sections\.0\.body: 40 words/)] });
    expect(say(60)).toMatchObject({ ok: false });
  });

  it("wants one cell per column in a worked table", () => {
    const c = example();
    c.deeper.sections[1].table.rows[0].pop();
    expect(errorsOf(c).join()).toMatch(/one cell per column in head \(4\)/);
  });

  // The numbers in the text come from the drawing's own rule, so the two can't drift apart.
  it("states the numbers its simulator computes", () => {
    const c = example();
    const code = c.spec.elements.sim.props.html.match(/function run[\s\S]*?\n}\n/)[0];
    const run = new Function("WEEKS", `${code}return run`)(40) as (delay: number, target: number, count: boolean) => { shelf: number; order: number; trucks: number[] }[];
    const range = (...a: Parameters<typeof run>) => { const s = run(...a).slice(4).map((w) => w.shelf); return `${Math.min(...s)} to ${Math.max(...s)}`; };
    expect(c.spec.elements.reframe.props.stats.map((s: { value: string }) => s.value)).toEqual([range(5, 60, false), range(5, 100, false), range(5, 60, true)]);
    const weeks = run(5, 60, false);
    for (const [week, ...cells] of c.deeper.sections[1].table.rows) {
      const w = weeks[Number(week) - 1]!;
      expect([week, ...cells]).toEqual([week, w.shelf, w.trucks.reduce((a, b) => a + b, 0), w.order].map(String));
    }
  });
});

describe("in a tutoring session", () => {
  const T = "Games", s = slug(T);
  const game = { kind: "matrix-pick" as const, question: "Where do they end up?", rows: ["Hold", "Cut"], cols: ["Hold", "Cut"], cells: [[["3", "3"], ["0", "5"]], [["5", "0"], ["1", "1"]]], explain: true };
  const ask = (prompt: any, turn = "turn-0001") => append(s, { type: "ask", turn, prompt });
  const answer = (a: any) => append(s, { type: "answer", turn: "turn-0001", answer: a, via: "pane" });
  beforeEach(() => { append(s, { type: "start", topic: T, target: 4, skills: [{ id: "nash", label: "Stable outcomes" }] }); });

  it("takes a payoff cell only with its reason", () => {
    ask(game);
    expect(() => answer({ cell: [1, 1] })).toThrow(/asks why/);
    expect(() => answer({ text: "both cut" })).toThrow(/needs a cell/);
    expect(() => answer({ cell: [2, 0], text: "x" })).toThrow(/out of range/);
    answer({ cell: [1, 1], text: "Cutting pays more whatever the rival does." });
    expect(state(loadEvents(s)).turns[0]!.answer).toEqual({ cell: [1, 1], text: "Cutting pays more whatever the rival does." });
  });

  it("refuses a grid that doesn't fit its moves, or one without a why", () => {
    expect(() => ask({ ...game, explain: undefined })).toThrow(/explain/);
    expect(() => ask({ ...game, cells: [game.cells[0]] })).toThrow(/2 rows of 2/);
    expect(() => ask({ ...game, rows: ["Cut", "cut"] })).toThrow(/once/);
  });

  it("names every outcome in full for a screen reader, one Tab stop for the grid", () => {
    const html = renderToStaticMarkup(createElement(Payoffs, { game: { ...game, players: { row: "You", col: "Rival" } } as never, cell: [1, 0], pick: () => {}, set: () => {} }));
    expect(html).toContain('aria-label="You: Cut. Rival: Hold. Payoffs: You 5, Rival 0"');
    expect(html.match(/role="radio"/g)).toHaveLength(4);
    expect(html.match(/tabindex="0"/gi)).toHaveLength(1);
  });

  it("speaks in the moves' names at the command line, and never prints a drawing's code back", () => {
    const cards = (...a: string[]) => spawnSync(join(__dirname, "../bin/cards"), a, { env: process.env, encoding: "utf8" });
    const props = drawing();
    expect(cards("tutor", "ask", "--topic", T, "--wait", "0", JSON.stringify({ ...game, show: { type: "Interactive", props } })).status).toBe(75);
    expect(cards("tutor", "answer", "--topic", T, "--cell", "Cut/Nope", "why").status).toBe(2);
    expect(cards("tutor", "answer", "--topic", T, "--cell", "cut/hold", "why").status).toBe(0);
    const out = JSON.parse(cards("tutor", "wait", "--topic", T).stdout);
    expect(out).toMatchObject({ cell: [1, 0], row: "Cut", col: "Hold", text: "why" });
    expect(out.show.props.html).toMatch(/^\(\d+ characters\)$/);
  }, SLOW);

  it("draws an Interactive in a turn under the card's rules, and ties Go deeper to feedback", () => {
    expect(beatErrors("Interactive", { title: "t", alt: "a", html: "<p>still</p>" }).join()).toMatch(/only look/);
    const deeper = example().deeper;
    expect(() => ask({ kind: "text", question: "q", deeper })).toThrow(/add a lead/);
    ask({ kind: "text", question: "q", lead: "Close.", deeper, show: { type: "Interactive", props: drawing() } });
    expect(state(loadEvents(s)).open?.prompt.deeper?.sections).toHaveLength(4);
  });
});

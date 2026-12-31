import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { parseCard } from "../src/card.ts";
import { styleIssues } from "../src/style.ts";
import { writeCard, loadReviews, appendReview } from "../src/store.ts";
import { appendSignal } from "../src/signals.ts";
import { runExplainer } from "../src/explain.ts";
import { queue, statusOf } from "../src/schedule.ts";
import { serve } from "../src/server.ts";
import { loadDeck } from "../src/deck.ts";
import { termId } from "../src/termcards.ts";

const bin = join(__dirname, "../bin/cards");
const exampleFile = (n: string) => JSON.parse(readFileSync(join(__dirname, `../examples/${n}.json`), "utf8"));
const example = () => exampleFile("compound-growth-multiplies");
const T = "Personal finance basics";

beforeEach(() => { process.env.CONCEPT_CARDS_DIR = mkdtempSync(join(tmpdir(), "cc-core-")); });

const up = async () => {
  const server = serve(0);
  await new Promise((ok) => server.once("listening", ok));
  const port = (server.address() as { port: number }).port;
  const post = (path: string, body: unknown) => fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { server, port, post };
};

const glossed = () => {
  const c = example();
  c.terms = [
    { term: "Rule of 72", plain: "A shortcut: divide 72 by the yearly rate to get the years it takes to double.", example: "At 6% a year, 72 ÷ 6 = 12 years to double." },
    { term: "balance", plain: "How much money is in the account right now.", example: "You open the app on Tuesday and it shows $10,700." },
    { term: "compound", plain: "Earn growth on past growth, not only on the money you put in.", example: "Year two's 7% is paid on $10,700, not on $10,000." },
  ];
  const r = parseCard(c); if (!r.ok) throw new Error(r.errors.join()); return r.card;
};

describe("cards tutor ask", () => {
  it("defaults the prompt kind to text, and the help names start's target and ask's kinds", { timeout: 60_000 }, () => {
    execFileSync(bin, ["tutor", "start", JSON.stringify({ topic: T, skills: [{ id: "a", label: "A" }] })], { env: process.env });
    const r = spawnSync(bin, ["tutor", "ask", "--topic", T, "--wait", "0", JSON.stringify({ question: "Why?" })], { env: process.env, encoding: "utf8" });
    expect(r.stderr).not.toMatch(/discriminator/i);
    expect(r.status).toBe(75);
    const help = spawnSync(bin, ["tutor"], { env: process.env, encoding: "utf8" });
    const text = help.stdout + help.stderr;
    expect(text).toMatch(/target.*number/is);
    expect(text).toMatch(/text, choice(,| or) number/);
  });
});

describe("cards serve", () => {
  it("says the port is in use instead of printing a ready line and crashing", { timeout: 60_000 }, async () => {
    const hold = createServer();
    await new Promise<void>((ok) => hold.listen(0, "127.0.0.1", ok));
    const port = (hold.address() as { port: number }).port;
    try {
      const r = await new Promise<{ status: number | null; out: string; err: string }>((ok) => {
        const p = spawnSync(bin, ["serve", "--port", String(port)], { env: process.env, encoding: "utf8", timeout: 20_000 });
        ok({ status: p.status, out: p.stdout, err: p.stderr });
      });
      expect(r.status).toBe(3); // a server failure, not a finding
      expect(r.out).not.toMatch(/concept-cards on/);
      expect(r.err).toMatch(/in use/);
      expect(r.err).toMatch(/CONCEPT_CARDS_PORT/);
      expect(r.err).not.toMatch(/at .*node:/); // no stack trace
    } finally { hold.close(); }
  });
});

describe("api errors", () => {
  it("names the accepted shapes when /api/signal gets a wrong body", async () => {
    const { server, post } = await up();
    try {
      const res = await post("/api/signal", { type: "nope" });
      expect(res.status).toBe(400);
      const { error } = await res.json();
      expect(error).toMatch(/calibrate/);
      expect(error).toMatch(/unclear/);
      expect(error).toMatch(/known/);
      expect(error).toMatch(/ask/);
      expect(error).toMatch(/phrase/);
      expect(error).toMatch(/intent/);
    } finally { server.close(); }
  });

  it("/api/explain answers 400 with no card and no topic, and 500 when the ask can't be logged", async () => {
    const { server, post } = await up();
    try {
      expect((await post("/api/explain", { phrase: "a thing", intent: "simple" })).status).toBe(400);
      mkdirSync(join(process.env.CONCEPT_CARDS_DIR!, "signals.jsonl")); // a log that can't be appended to
      const res = await post("/api/explain", { phrase: "a thing", intent: "simple", topic: T });
      expect(res.status).toBe(500);
    } finally { server.close(); }
  });

  it("/api/review checks duplicates against stored reviews, not the synthetic nudges", async () => {
    writeCard(glossed(), false);
    const other = exampleFile("seasons-tilt-not-distance"); const o = parseCard(other); if (!o.ok) throw new Error(o.errors.join()); writeCard(o.card, false);
    appendSignal({ type: "calibrate", topic: T, unclear: ["Rule of 72"], known: [] }, new Date(Date.now() - 7_200_000));
    const at = new Date(Date.now() - 3_600_000).toISOString();
    appendReview({ id: "card-miss", cardId: "compound-growth-multiplies", at, rating: 1, mode: "learn", misconception: "triples-in-30" });
    const nudge = loadDeck().reviews.find((r) => r.id.startsWith("nudge-"))!;
    expect(nudge).toBeTruthy();
    const { server, post } = await up();
    try {
      const res = await post("/api/review", { id: nudge.id, cardId: "seasons-tilt-not-distance", mode: "learn", rating: 3, misconception: null });
      const body = await res.json();
      expect(body).toEqual({ ok: true });
      expect(loadReviews().some((r) => r.id === nudge.id)).toBe(true);
      expect(await (await post("/api/review", { id: nudge.id, cardId: "seasons-tilt-not-distance", mode: "learn", rating: 3, misconception: null })).json()).toEqual({ ok: true, duplicate: true });
    } finally { server.close(); }
  });
});

describe("writing linter", () => {
  it("flags an unglossed acronym in the title, a label or a stat, and says where", () => {
    const c = example();
    c.concept = "Why PEO payroll stays steady";
    c.terms = undefined;
    const issues = styleIssues({ ...c, terms: [] });
    const hit = issues.find((i) => i.level === "error" && /"PEO"/.test(i.message));
    expect(hit?.at).toBe("concept");

    const f = exampleFile("https-hides-page-not-site");
    f.terms = [];
    const bare = styleIssues(f).filter((i) => i.level === "error");
    expect(bare.length).toBeGreaterThan(0);
    const label = JSON.parse(JSON.stringify(f));
    label.spec.elements.flow.props.nodes[0].label = "Your NAS box";
    const code = JSON.parse(JSON.stringify(f));
    code.spec.elements.flow.props.caption = "Run SELECT price FROM orders";
    expect(styleIssues({ ...code, terms: f.terms }).some((i) => /"SELECT"/.test(i.message))).toBe(true);
    code.spec.elements.flow.props = { code: "SELECT price FROM orders;", caption: "A query." };
    expect(styleIssues({ ...code, terms: f.terms }).some((i) => /"SELECT"|"FROM"/.test(i.message))).toBe(false);
    const where = styleIssues({ ...label, terms: f.terms }).find((i) => /"NAS"/.test(i.message));
    expect(where?.at).toMatch(/flow \(Flow\)\.nodes\.0\.label/);
  });
});

describe("explainer robustness", () => {
  const run = (script: string, prompt = "hi", max = 600) => runExplainer(["node", "-e", script], prompt, 10_000, max);

  it("returns what it captured when the output runs past the cap", async () => {
    const text = await run("process.stdout.write('a'.repeat(50000)); setInterval(()=>{}, 1000)", "hi", 200);
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text.startsWith("aaaa")).toBe(true);
  });

  it("decodes once, so a character split across chunks survives", async () => {
    const text = await run("const b=Buffer.from('say “hi”'); process.stdout.write(b.subarray(0,6)); setTimeout(()=>process.stdout.write(b.subarray(6)), 80)");
    expect(text).toBe("say “hi”");
  });

  it("survives a command that exits without reading its input", async () => {
    const big = "x".repeat(8_000_000);
    await expect(run("process.stdout.write('ok'); process.exit(0)", big)).resolves.toBe("ok");
  });
});

describe("term cards, replayed in log order", () => {
  const id = termId(T, "Rule of 72");

  it("makes a nudged, never-reviewed term due at the nudge, whatever today's new-term cap says", () => {
    writeCard(glossed(), false);
    const now = new Date(); now.setHours(12, 0, 0, 0);
    const missAt = new Date(now.getTime() - 3_600_000);
    appendSignal({ type: "calibrate", topic: T, unclear: ["Rule of 72"], known: [] }, new Date(missAt.getTime() - 3_600_000));
    appendReview({ id: "card-miss", cardId: "compound-growth-multiplies", at: missAt.toISOString(), rating: 1, mode: "learn", misconception: "triples-in-30" });
    const d = loadDeck();
    const st = statusOf(id, d.reviews);
    expect(st.kind).toBe("scheduled");
    expect((st as { due: Date }).due.toISOString()).toBe(missAt.toISOString());
    const q = queue(d.cards, d.reviews, now);
    expect(q.due.map((c) => c.id)).toContain(id);
    expect(q.fresh.map((c) => c.id)).not.toContain(id);
  });

  it("ignores a miss from before a never-reviewed term became a card", () => {
    writeCard(glossed(), false);
    appendReview({ id: "old-miss", cardId: "compound-growth-multiplies", at: new Date(Date.now() - 5 * 86_400_000).toISOString(), rating: 1, mode: "learn", misconception: "triples-in-30" });
    appendSignal({ type: "calibrate", topic: T, unclear: ["Rule of 72"], known: [] });
    expect(statusOf(id, loadDeck().reviews).kind).toBe("new");
    appendReview({ id: "new-miss", cardId: "compound-growth-multiplies", at: new Date(Date.now() + 1000).toISOString(), rating: 1, mode: "review", misconception: "triples-in-30" });
    expect(statusOf(id, loadDeck().reviews).kind).toBe("scheduled");
  });

  it("still takes the first answer a pane loaded as new after a miss made the term due", async () => {
    writeCard(glossed(), false);
    appendSignal({ type: "calibrate", topic: T, unclear: ["Rule of 72", "compound", "balance"], known: [] }, new Date(Date.now() - 7_200_000));
    appendReview({ id: "card-miss", cardId: "compound-growth-multiplies", at: new Date(Date.now() - 3_600_000).toISOString(), rating: 1, mode: "learn", misconception: "triples-in-30" });
    const { server, post } = await up();
    try {
      const res = await post("/api/review", { id: "term-first", cardId: id, mode: "learn", rating: 3, misconception: null });
      expect(res.status).toBe(200);
      expect(loadReviews().find((r) => r.id === "term-first")?.mode).toBe("review");
      // With the day's term reviews used up, the same late answer is refused and not saved.
      for (let n = 0; n < 5; n++) appendReview({ id: `term-today-${n}`, cardId: termId(T, "balance"), at: new Date().toISOString(), rating: 3, mode: "review", misconception: null });
      const full = await post("/api/review", { id: "term-late", cardId: termId(T, "compound"), mode: "learn", rating: 3, misconception: null });
      expect(full.status).toBe(429);
      expect(loadReviews().some((r) => r.id === "term-late")).toBe(false);
    } finally { server.close(); }
  });

  it("drops a term card when a later calibration says he knows it, unless it already has reviews", () => {
    writeCard(glossed(), false);
    appendSignal({ type: "calibrate", topic: T, unclear: ["Rule of 72"], known: [] });
    expect(loadDeck().cards.some((c) => c.id === id)).toBe(true);
    appendSignal({ type: "calibrate", topic: T, unclear: [], known: ["Rule of 72"] });
    expect(loadDeck().cards.some((c) => c.id === id)).toBe(false);
    appendSignal({ type: "calibrate", topic: T, unclear: ["Rule of 72"], known: [] });
    expect(loadDeck().cards.some((c) => c.id === id)).toBe(true);
    appendReview({ id: "term-review-1", cardId: id, at: new Date().toISOString(), rating: 3, mode: "learn", misconception: null });
    appendSignal({ type: "calibrate", topic: T, unclear: [], known: ["Rule of 72"] });
    expect(loadDeck().cards.some((c) => c.id === id)).toBe(true);
  });
});

describe("linter plurals", () => {
  it("treats the plural of a common word as common, and still flags real jargon", async () => {
    const { styleIssues } = await import("../src/style.ts");
    const card = JSON.parse(readFileSync("examples/https-hides-page-not-site.json", "utf8"));
    card.concept = "Two AIs and three CEOs";
    const at = (w: string) => styleIssues(card).filter((x) => x.level === "error" && x.message.includes(`"${w}"`));
    expect(at("AIs")).toEqual([]);
    expect(at("CEOs")).toEqual([]);
    card.concept = "Two PEOs";
    expect(at("PEOs").length).toBe(1);
  });
});

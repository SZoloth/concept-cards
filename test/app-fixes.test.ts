// Fixes from the 2026-12-11 picky review of v0.5: guesses the schedule hears, terms that can't give the answer
// away, honest term-card distractors, and the deck's order. Each test failed before its fix.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCard, type Card } from "../src/card.ts";
import { writeCard, loadReviews, appendReview, appendGuess, type Review } from "../src/store.ts";
import { appendSignal, loadSignals } from "../src/signals.ts";
import { queue, statusOf } from "../src/schedule.ts";
import { serve } from "../src/server.ts";
import { loadDeck } from "../src/deck.ts";
import { termId, type TermCheckProps } from "../src/termcards.ts";
import { revealed } from "../src/scenario.ts";
import { cardGlossary, matcher } from "../src/glossary.ts";
import { postReview, postGuessed, reviewCard } from "../app/reviews.ts";

const examplePath = (f: string) => join(__dirname, `../examples/${f}.json`);
const raw = (f = "compound-growth-multiplies") => JSON.parse(readFileSync(examplePath(f), "utf8"));
const parsed = (c: unknown): Card => { const r = parseCard(c); if (!r.ok) throw new Error(r.errors.join()); return r.card; };
const ID = "compound-growth-multiplies";

beforeEach(() => { process.env.CONCEPT_CARDS_DIR = mkdtempSync(join(tmpdir(), "cc-fix-")); });

async function up() {
  const server = serve(0);
  await new Promise((ok) => server.once("listening", ok));
  const port = (server.address() as { port: number }).port;
  const post = (path: string, body: unknown) => fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { server, post };
}
const guessedSignals = () => loadSignals().filter((s) => s.type === "guessed");

describe("I guessed, when the server didn't save the answer", () => {
  it("logs the guess for the tutor and says it didn't move the schedule, for an unknown or old review", async () => {
    writeCard(parsed(raw()), false);
    appendReview({ id: "old-answer-1", cardId: ID, at: new Date(Date.now() - 2 * 3_600_000).toISOString(), rating: 3, mode: "learn", misconception: null });
    const { server, post } = await up();
    try {
      const unknown = await post("/api/guessed", { cardId: ID, of: "never-saved-1", question: "Q?" });
      expect(unknown.status).toBe(200);
      expect(await unknown.json()).toMatchObject({ ok: true, scheduled: false });
      const old = await post("/api/guessed", { cardId: ID, of: "old-answer-1", question: "Q?" });
      expect(old.status).toBe(200);
      expect(await old.json()).toMatchObject({ ok: true, scheduled: false });
      expect(guessedSignals()).toHaveLength(2);
      expect(loadReviews()[0]!.guessed).toBeUndefined();
    } finally { server.close(); }
  });

  it("writes one guessed signal when the same review is marked twice", async () => {
    writeCard(parsed(raw()), false);
    const { server, post } = await up();
    try {
      await post("/api/review", { id: "answer-0001", cardId: ID, mode: "learn", rating: 3, optionIndex: 0, misconception: null });
      for (let n = 0; n < 2; n++) expect(await (await post("/api/guessed", { cardId: ID, of: "answer-0001", question: "Q?" })).json()).toMatchObject({ ok: true, scheduled: true });
      expect(guessedSignals()).toHaveLength(1);
    } finally { server.close(); }
  });

  it("doesn't point the guess at a review the server refused", async () => {
    const sent: { url: string; body: any }[] = [];
    vi.stubGlobal("dispatchEvent", () => true);
    vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
      sent.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify(url === "/api/review" ? { ok: false } : { ok: true, scheduled: false }), { status: url === "/api/review" ? 409 : 200 });
    });
    try {
      const a = { id: "answer-0002", optionIndex: 0, correct: true, misconception: null };
      postReview(ID, "review", a);
      expect(await postGuessed(ID, a, "Q?")).toBe("noted");
      expect(sent.find((s) => s.url === "/api/guessed")!.body.of).toBeUndefined();
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("undoing a guess", () => {
  const rv: Review = { id: "review-0001", cardId: ID, at: "2026-12-01T10:00:00.000Z", rating: 3, mode: "learn", misconception: null };
  it("replays the latest guess record for a review, and never rewrites the review", () => {
    appendReview(rv);
    const known = statusOf(ID, loadReviews());
    appendGuess({ id: "guess-0001", at: "2026-12-01T10:00:05.000Z", cardId: ID, of: rv.id });
    appendGuess({ id: "guess-0002", at: "2026-12-01T10:00:09.000Z", cardId: ID, of: rv.id, undo: true });
    expect(loadReviews()[0]!.guessed).toBeUndefined();
    expect(statusOf(ID, loadReviews())).toEqual(known);
    appendGuess({ id: "guess-0003", at: "2026-12-01T10:00:12.000Z", cardId: ID, of: rv.id });
    expect(loadReviews()[0]!.guessed).toBe(true);
    expect(readFileSync(join(process.env.CONCEPT_CARDS_DIR!, "reviews.jsonl"), "utf8").trim().split("\n")).toHaveLength(4);
  });

  it("takes an undo through the server inside the hour", async () => {
    writeCard(parsed(raw()), false);
    const { server, post } = await up();
    try {
      await post("/api/review", { id: "answer-0003", cardId: ID, mode: "learn", rating: 3, optionIndex: 0, misconception: null });
      await post("/api/guessed", { cardId: ID, of: "answer-0003", question: "Q?" });
      expect(loadReviews()[0]!.guessed).toBe(true);
      expect(await (await post("/api/guessed", { cardId: ID, of: "answer-0003", undo: true })).json()).toMatchObject({ ok: true, scheduled: false });
      expect(loadReviews()[0]!.guessed).toBeUndefined();
    } finally { server.close(); }
  });
});

describe("own words that miss count as a guess", () => {
  const cases: { cardId: string; expect: string; answer: string }[] = JSON.parse(readFileSync(join(__dirname, "../evals/grader-cases.json"), "utf8")).cases;
  it("relabels a right pick when the grader says Not yet, and leaves it when the words are right", async () => {
    writeCard(parsed(raw()), false);
    process.env.CONCEPT_CARDS_EXPLAIN = JSON.stringify(["node", join(__dirname, "grader-stub.mjs")]);
    const { server, post } = await up();
    try {
      await post("/api/review", { id: "answer-0004", cardId: ID, mode: "learn", rating: 3, optionIndex: 0, misconception: null });
      const good = cases.find((c) => c.cardId === ID && c.expect === "right")!.answer;
      const bad = cases.find((c) => c.cardId === ID && c.expect === "wrong")!.answer;
      expect(await (await post("/api/explained", { cardId: ID, of: "answer-0004", question: "Q?", answer: good })).json()).toMatchObject({ verdict: "right", scheduled: false });
      expect(loadReviews()[0]!.guessed).toBeUndefined();
      expect(await (await post("/api/explained", { cardId: ID, of: "answer-0004", question: "Q?", answer: bad })).json()).toMatchObject({ verdict: "wrong", scheduled: true });
      expect(loadReviews()[0]!.guessed).toBe(true);
    } finally { delete process.env.CONCEPT_CARDS_EXPLAIN; server.close(); }
  });

  it("keeps asking for own words on a check's retests", () => {
    const c = raw();
    c.spec.elements.check.props.explain = true;
    const card = parsed(c);
    expect(card.retests?.length).toBeGreaterThan(0);
    expect(reviewCard(card, 1).spec.elements.check!.props.explain).toBe(true);
  });
});

describe("a term's why waits for the answer", () => {
  const card = parsed(raw());
  const keys = card.spec.elements.card!.children!;
  it("stays hidden through the card's commits and opens at the Reframe", () => {
    expect(revealed(card, keys, keys.indexOf("guess"), false)).toBe(false);
    expect(revealed(card, keys, keys.indexOf("guess"), true)).toBe(false);
    expect(revealed(card, keys, keys.indexOf("reframe"), true)).toBe(true);
  });
  it("in a review, opens only once the check is answered", () => {
    expect(revealed(card, ["check"], 0, false)).toBe(false);
    expect(revealed(card, ["check"], 0, true)).toBe(true);
  });
});

describe("a card borrows its topic's glossary", () => {
  it("underlines terms other cards in the topic gloss, own terms first, without a borrowed why", () => {
    const own = { term: "balance", plain: "Own meaning.", example: "e", why: "Own why." };
    const other = { term: "balance", plain: "Other meaning.", example: "e", why: "Other why." };
    const borrowed = { term: "APR", plain: "Yearly rate.", example: "e", why: "About that other card." };
    const pinned = { term: "fee", plain: "A charge.", example: "e", why: "Pinned for the topic." };
    const g = cardGlossary({ terms: [own] }, [pinned], [{ terms: [other, borrowed] }]);
    expect(g.map((t) => t.term)).toEqual(["balance", "fee", "APR"]);
    expect(g[0]!.why).toBe("Own why.");
    expect(g[1]!.why).toBe("Pinned for the topic.");
    expect(g[2]!.why).toBeUndefined();
  });
});

describe("term card distractors", () => {
  const T = "Personal finance basics";
  const t = (term: string, extra: object = {}) => ({ term, plain: `The meaning of ${term}, in plain words.`, example: `An example of ${term}.`, ...extra });
  it("come from the term's own family first: shared words, then its contrast", () => {
    const c = raw();
    c.terms = [
      t("HRIS migration", { contrast: "Not a payroll change: the payroll provider stays.", aliases: ["HRIS switch"] }),
      t("HRIS"), t("payroll"), t("benefits"), t("PEO"), t("deductible"), t("premium"), t("copay"), t("vesting"),
    ];
    c.spec.elements.claim.props.setup = "Plan the HRIS switch before the payroll run, with benefits, a PEO, a deductible, a premium, a copay and vesting.";
    writeCard(parsed(c), false);
    appendSignal({ type: "ask", intent: "simple", topic: T, phrase: "HRIS migration" });
    const card = loadDeck().cards.find((x) => x.id === termId(T, "HRIS migration"))!;
    const props = card.spec.elements.check!.props as unknown as TermCheckProps;
    const wrong = props.options.filter((o) => !o.correct).map((o) => o.term);
    expect(wrong.slice(0, 2)).toEqual(["HRIS", "payroll"]);
    expect(props.aliases).toEqual(["HRIS switch"]);
    // The sentence it quotes uses the alias, so the card can light it.
    expect(props.sentence).toMatch(/HRIS switch/);
    expect(matcher([{ term: props.term, aliases: props.aliases, plain: "", example: "" }])!.test(props.sentence!)).toBe(true);
  });
});

describe("Begin opens the deck's top card", () => {
  it("orders new cards like the deck: most recent topic first, newest first within it", () => {
    const mk = (id: string, topic: string, createdAt: string) => parsed({ ...raw(), id, topic, createdAt });
    const cards = [mk("a-old-topic", "Old topic", "2026-12-01T10:00:00.000Z"), mk("b-new-topic-older", "New topic", "2026-12-09T10:00:00.000Z"), mk("c-new-topic-newest", "New topic", "2026-12-10T10:00:00.000Z")];
    expect(queue(cards, [], new Date("2026-12-11T10:00:00Z")).fresh.map((c) => c.id)).toEqual(["c-new-topic-newest", "b-new-topic-older", "a-old-topic"]);
  });
});

describe("copy", () => {
  it("doesn't call the configured model local: it can be a cloud model", () => {
    const dir = join(__dirname, "../app");
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".tsx"))) {
      const strings = readFileSync(join(dir, f), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
      expect(strings, f).not.toMatch(/local model/i);
    }
  });
});

describe("Begin and the deck rank topics from the same cards", () => {
  it("puts a topic first when its newest card is reviewed but not due, as the deck does", () => {
    const mk = (id: string, topic: string, createdAt: string) => parsed({ ...raw(), id, topic, createdAt });
    const cards = [mk("a-reviewed", "Topic A", "2026-12-10T10:00:00.000Z"), mk("a-fresh", "Topic A", "2026-12-01T10:00:00.000Z"), mk("b-fresh", "Topic B", "2026-12-05T10:00:00.000Z")];
    const reviews: Review[] = [{ id: "review-a-001", cardId: "a-reviewed", at: "2026-12-10T10:00:00.000Z", rating: 3, mode: "learn", misconception: null }];
    expect(queue(cards, reviews, new Date("2026-12-11T10:00:00Z")).fresh.map((c) => c.id)).toEqual(["a-fresh", "b-fresh"]);
  });
});

describe("a guess taken back", () => {
  it("drops out of the tutor's flags", async () => {
    const { execFileSync } = await import("node:child_process");
    const T = "Personal finance basics";
    const cli = (...a: string[]) => execFileSync(join(__dirname, "../bin/cards"), a, { env: process.env, encoding: "utf8" });
    writeCard(parsed(raw()), false);
    cli("tutor", "start", JSON.stringify({ topic: T, skills: [{ id: "growth", label: "Growth" }] }));
    const { server, post } = await up();
    try {
      for (const id of ["answer-kept-1", "answer-undone-1"]) {
        const c = parsed({ ...raw(), id: id.replace("answer", "card"), createdAt: "2026-12-10T10:00:00.000Z" });
        writeCard(c, false);
        await post("/api/review", { id, cardId: c.id, mode: "learn", rating: 3, optionIndex: 0, misconception: null });
        await post("/api/guessed", { cardId: c.id, of: id, question: id === "answer-kept-1" ? "Kept?" : "Taken back?" });
      }
      await post("/api/guessed", { cardId: "card-undone-1", of: "answer-undone-1", undo: true });
    } finally { server.close(); }
    const says = JSON.parse(cli("tutor", "state", "--topic", T, "--json")).flags.map((f: { says: string }) => f.says);
    expect(says.some((s: string) => s.includes("Kept?"))).toBe(true);
    expect(says.some((s: string) => s.includes("Taken back?"))).toBe(false);
  }, 30_000);
});

describe("a guess taken back stays taken back", () => {
  it("isn't revived when the grader later relabels the same review", async () => {
    const { execFileSync } = await import("node:child_process");
    const T = "Personal finance basics";
    const cli = (...a: string[]) => execFileSync(join(__dirname, "../bin/cards"), a, { env: process.env, encoding: "utf8" });
    writeCard(parsed(raw()), false);
    cli("tutor", "start", JSON.stringify({ topic: T, skills: [{ id: "growth", label: "Growth" }] }));
    process.env.CONCEPT_CARDS_EXPLAIN = JSON.stringify(["node", join(__dirname, "grader-stub.mjs")]);
    const bad = (JSON.parse(readFileSync(join(__dirname, "../evals/grader-cases.json"), "utf8")).cases as { cardId: string; expect: string; answer: string }[]).find((c) => c.cardId === ID && c.expect === "wrong")!.answer;
    const { server, post } = await up();
    try {
      await post("/api/review", { id: "answer-relabel-1", cardId: ID, mode: "learn", rating: 3, optionIndex: 0, misconception: null });
      await post("/api/guessed", { cardId: ID, of: "answer-relabel-1", question: "Taken back?" });
      await post("/api/guessed", { cardId: ID, of: "answer-relabel-1", undo: true });
      expect(await (await post("/api/explained", { cardId: ID, of: "answer-relabel-1", question: "Q?", answer: bad })).json()).toMatchObject({ verdict: "wrong", scheduled: true });
    } finally { delete process.env.CONCEPT_CARDS_EXPLAIN; server.close(); }
    expect(loadReviews()[0]!.guessed).toBe(true); // the grader's relabel moves the schedule
    const says = JSON.parse(cli("tutor", "state", "--topic", T, "--json")).flags.map((f: { says: string }) => f.says);
    expect(says.some((s: string) => s.includes("Taken back?"))).toBe(false); // but he never said it was a guess again
  }, 30_000);
});

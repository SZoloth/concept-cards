import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, readFileSync, appendFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, utimesSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { request } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { join } from "node:path";
import { parseCard, beatErrors } from "../src/card.ts";
import { layoutLoop } from "../app/loop.ts";
import { compile } from "../src/expr.ts";
import { writeCard, loadCards, loadReviews, appendReview, appendGuess, type Review } from "../src/store.ts";
import { matcher } from "../src/terms.ts";
import { appendSignal, loadSignals, describe as describeSignal } from "../src/signals.ts";
import { explainer, gradePrompt, parseGrade } from "../src/explain.ts";
import { queue, statusOf, DAILY_CAP } from "../src/schedule.ts";
import { serve } from "../src/server.ts";
import { loadDeck } from "../src/deck.ts";
import { termId, isTermId } from "../src/termcards.ts";
import { scenarioFrom } from "../src/scenario.ts";
import { append, loadEvents, state, slug, renderMap, waitFor, SHOWABLE } from "../src/session.ts";

const example = () => JSON.parse(readFileSync(join(__dirname, "../examples/compound-growth-multiplies.json"), "utf8"));
const quiz = (c: any) => c.spec.elements.check.props;
const errorsOf = (c: unknown) => { const r = parseCard(c); return r.ok ? [] : r.errors; };

beforeEach(() => { process.env.CONCEPT_CARDS_DIR = mkdtempSync(join(tmpdir(), "cc-")); });

describe("card validation", () => {
  it("accepts the worked example", () => expect(errorsOf(example())).toEqual([]));

  it("rejects a quiz with two correct options", () => {
    const c = example(); quiz(c).options.find((o: any) => !o.correct).correct = true;
    expect(errorsOf(c).join()).toMatch(/exactly one option must be correct/);
  });

  it("requires every wrong option to name a known misconception", () => {
    const c = example(); const opts = quiz(c).options;
    const [w1, w2] = opts.flatMap((o: any, i: number) => (o.correct ? [] : [i]));
    delete opts[w1].misconception; opts[w2].misconception = "nope";
    const e = errorsOf(c).join("\n");
    expect(e).toMatch(new RegExp(`wrong option ${w1} must name a misconception`));
    expect(e).toMatch(/unknown misconception "nope"/);
  });

  it("requires an http source", () => {
    const c = example(); c.sources = [{ label: "x", url: "file:///etc/passwd" }];
    expect(errorsOf(c).join()).toMatch(/http/);
  });

  it("requires the claim first and the check last", () => {
    const c = example(); const kids: string[] = c.spec.elements.card.children; c.spec.elements.card.children = [...kids].reverse();
    const e = errorsOf(c).join();
    expect(e).toMatch(/first beat must be a Claim/);
    expect(e).toMatch(/last beat must be the Choice/);
  });

  it("caps text so a beat can't turn into an essay", () => {
    const c = example(); c.spec.elements.reframe.props.statement = "word ".repeat(60);
    expect(errorsOf(c).join()).toMatch(/reframe/);
  });

  it("rejects a Guess whose slider would open on the answer", () => {
    const c = example();
    c.spec.elements.guess.props = { question: "How many?", answer: 60, min: 0, max: 200, reveal: "60." };
    expect(errorsOf(c).join()).toMatch(/slider starts on the answer/);
    expect(parseCard(c, { strict: false }).ok).toBe(true);
    c.spec.elements.guess.props = { question: "How many?", answer: 8, min: 1, max: 1000, scale: "log", reveal: "8." };
    expect(errorsOf(c).join()).toMatch(/slider starts on the answer/);
    c.spec.elements.guess.props.max = 1000000;
    expect(errorsOf(c)).toEqual([]);
  });

  it("rejects a flow map that loops or points at a missing node", () => {
    const c = example();
    c.spec.elements.flow = { type: "Flow", props: { title: "t", nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }], edges: [{ from: "a", to: "b", value: 1, label: "x" }, { from: "b", to: "a", value: 1, label: "y" }, { from: "a", to: "zz", value: 1, label: "z" }] } };
    c.spec.elements.card.children.splice(1, 0, "flow");
    const e = errorsOf(c).join();
    expect(e).toMatch(/cycle/);
    expect(e).toMatch(/missing node/);
  });

  it("keeps cards static: no state bindings or unknown components", () => {
    const c = example(); c.spec.elements.claim.props.setup = { $state: "/t" };
    expect(errorsOf(c).length).toBeGreaterThan(0);
    const d = example(); d.spec.elements.claim.type = "Iframe";
    expect(errorsOf(d).length).toBeGreaterThan(0);
  });

  it("rejects a self-referencing root and a quiz mounted twice", () => {
    const c = example(); c.spec.elements.card.children.unshift("card");
    expect(errorsOf(c).join()).toMatch(/cannot contain itself/);
    const d = example(); d.spec.elements.card.children.splice(2, 0, "check");
    expect(errorsOf(d).join()).toMatch(/more than once/);
    const e = example(); e.spec.elements.claim.children = ["guess"];
    expect(errorsOf(e).join()).toMatch(/must not have children/);
  });

  it("reports bad props instead of crashing", () => {
    const c = example(); quiz(c).options = null;
    expect(errorsOf(c).join()).toMatch(/check \(Choice\)\.options/);
  });

  it("rejects duplicate edges and a wrong-model edge to a missing node", () => {
    const c = example();
    c.spec.elements.flow = { type: "Flow", props: { title: "t", nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }], edges: [{ from: "a", to: "b", value: 1, label: "x" }, { from: "a", to: "b", value: 2, label: "y" }], model: { edges: [{ from: "a", to: "ghost", label: "runs" }] } } };
    c.spec.elements.card.children.splice(1, 0, "flow");
    const e = errorsOf(c).join();
    expect(e).toMatch(/same pair of nodes/);
    expect(e).toMatch(/model edge a→ghost/);
  });

  it("rejects a stray Beats that would trap the learner, and a missing child, without throwing", () => {
    const c = example(); c.spec.elements.reframe = { type: "Beats", props: {} };
    expect(errorsOf(c).join()).toMatch(/only the root may be/);
    const d = example(); d.spec.elements.card.children.push("ghost");
    expect(() => errorsOf(d)).not.toThrow();
    expect(errorsOf(d).length).toBeGreaterThan(0);
  });

  it("requires every check to offer the belief that made the card", () => {
    const c = example();
    const check = c.spec.elements.check.props;
    const trigger = c.misconceptions[0].id;
    for (const o of check.options) if (o.misconception === trigger) o.misconception = c.misconceptions[1].id;
    expect(errorsOf(c).join()).toMatch(/must name the first misconception/);
  });

  it("still reads a card written before the stricter rules, but won't accept a new one like it", () => {
    const c = example();
    const trigger = c.misconceptions[0].id;
    for (const o of c.spec.elements.check.props.options) if (o.misconception === trigger) o.misconception = c.misconceptions[1].id;
    c.spec.elements.flow = { type: "Flow", props: { title: "t", nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }], edges: [{ from: "a", to: "b", value: 1, label: "x" }], model: { note: "belief" } } };
    c.spec.elements.card.children.splice(1, 0, "flow");
    expect(parseCard(c, { strict: false }).ok).toBe(true);
    const e = errorsOf(c).join();
    expect(e).toMatch(/must name the first misconception/);
    expect(e).toMatch(/model.edges must draw the belief/);
    mkdirSync(join(process.env.CONCEPT_CARDS_DIR!, "cards"), { recursive: true });
    writeFileSync(join(process.env.CONCEPT_CARDS_DIR!, "cards", `${c.id}.json`), JSON.stringify(c));
    expect(loadCards().cards.map((x) => x.id)).toContain(c.id);
    for (const edges of [[], [{ from: "a", to: "b", label: "twenty characters ok" }]]) {
      c.spec.elements.flow.props.model = { edges };
      expect(parseCard(c, { strict: false }).ok).toBe(true);
      expect(parseCard(c).ok).toBe(false);
    }
  });

  it("requires a topic on new cards but still reads cards without one", () => {
    const long = example(); long.topic = "Designing accessible navigation for mobile apps with screen readers ".repeat(4);
    expect(errorsOf(long)).toEqual([]);
    const c = example(); delete c.topic;
    expect(errorsOf(c).join()).toMatch(/topic: required/);
    expect(parseCard(c, { strict: false }).ok).toBe(true);
  });

  it("validates retests like the check, and rejects duplicate misconception ids", () => {
    const c = example();
    c.retests = [{ ...c.spec.elements.check.props, question: "Another case?", options: [{ text: "a", correct: true, why: "w" }, { text: "b", correct: false, why: "w" }] }];
    expect(errorsOf(c).join()).toMatch(/retests\.0: wrong option 1 must name a misconception id/);
    const d = example(); d.retests = [{ role: "predict", question: "q", options: [] }];
    expect(errorsOf(d).length).toBeGreaterThan(0);
    const e = example(); e.misconceptions.push({ ...e.misconceptions[0] });
    expect(errorsOf(e).join()).toMatch(/unique/);
    const ok = example(); ok.retests = [{ ...ok.spec.elements.check.props, question: "Same idea, new case?" }];
    expect(errorsOf(ok)).toEqual([]);
  });

  it("catches a formula that blows up mid-slider, not only at its ends", () => {
    const c = example();
    c.spec.elements.split.props.parts[2].expr = "1000 / abs(x - 17)";
    expect(errorsOf(c).join()).toMatch(/not finite at x=17/);
  });

  it("rejects a slider too fine to check instead of hanging", () => {
    const c = example();
    Object.assign(c.spec.elements.split.props.param, { min: 0, max: 1e300, step: 1e-300, initial: 0 });
    expect(errorsOf(c).join()).toMatch(/too many steps/);
  }, 2_000);

  it("still accepts a very fine slider whose step count is finite", () => {
    const c = example(); c.spec.elements.split.props.param.step = 1e-9;
    expect(errorsOf(c).join()).not.toMatch(/too many steps/);
  });

  it("allows ordinary text that starts with a dollar sign", () => {
    const c = example(); quiz(c).options[0].text = "$6,000 a month";
    expect(errorsOf(c)).toEqual([]);
  });

  it("rejects scrubber math that isn't in the safe language", () => {
    const c = example(); c.spec.elements.split.props.parts[0].expr = "fetch(x)";
    expect(errorsOf(c).join()).toMatch(/unknown name "fetch"/);
  });
});

describe("expr", () => {
  it("follows arithmetic precedence", () => {
    expect(compile("1 + 2 * x ^ 2")(3)).toBe(19);
    expect(compile("-x ^ 2")(3)).toBe(-9);
    expect(compile("max(x, 10) / 2")(4)).toBe(5);
  });
  it("reads a second variable k and has trig for drawings", () => {
    expect(compile("x * k")(3, 4)).toBe(12);
    expect(compile("k")(1)).toBe(0);
    expect(compile("cos(pi)")(0)).toBe(-1);
    expect(compile("sin(pi / 2) * x")(5)).toBe(5);
    expect(() => compile("y + 1")).toThrow(/unknown name/);
  });
});

describe("store", () => {
  it("adds idempotently and refuses silent overwrites", () => {
    const r = parseCard(example()); if (!r.ok) throw new Error();
    expect(writeCard(r.card, false)).toBe("created");
    expect(writeCard(r.card, false)).toBe("unchanged");
    const changed = { ...r.card, concept: "Other" };
    expect(() => writeCard(changed, false)).toThrow(/--replace/);
    expect(writeCard(changed, true)).toBe("replaced");
    expect(loadCards().cards[0]!.concept).toBe("Other");
  });

  it("skips a torn line instead of losing the whole log", () => {
    const rv: Review = { id: "bbbbbbbb-1", cardId: "x", at: "2026-12-01T10:00:00.000Z", rating: 3, mode: "learn", misconception: null };
    appendReview(rv);
    appendFileSync(join(process.env.CONCEPT_CARDS_DIR!, "reviews.jsonl"), '{"id":"cut-off');
    expect(loadReviews()).toHaveLength(1);
    appendReview({ ...rv, id: "bbbbbbbb-2" });
    expect(loadReviews().map((r) => r.id)).toEqual(["bbbbbbbb-1", "bbbbbbbb-2"]);
  });

  it("drops duplicate review ids on replay", () => {
    const rv: Review = { id: "aaaaaaaa-1", cardId: "x", at: "2026-12-01T10:00:00.000Z", rating: 3, mode: "learn", misconception: null };
    appendReview(rv); appendReview(rv);
    expect(loadReviews()).toHaveLength(1);
  });
});

describe("schedule", () => {
  const card = () => { const r = parseCard(example()); if (!r.ok) throw new Error(); return r.card; };
  const rv = (at: string, rating: 1 | 3, mode: "learn" | "review" = "review", cardId = "compound-growth-multiplies"): Review =>
    ({ id: `${cardId}-${at}`, cardId, at, rating, mode, misconception: rating === 1 ? "triples-in-30" : null });

  it("a new card is new until first answered, then waits at least a day", () => {
    expect(statusOf("compound-growth-multiplies", []).kind).toBe("new");
    const s = statusOf("compound-growth-multiplies", [rv("2026-12-01T10:00:00.000Z", 3, "learn")]);
    if (s.kind !== "scheduled") throw new Error();
    expect(s.due.getTime() - new Date("2026-12-01T10:00:00Z").getTime()).toBeGreaterThanOrEqual(86_400_000);
  });

  it("puts the card in the due queue once its date passes", () => {
    const log = [rv("2026-12-01T10:00:00.000Z", 3, "learn")];
    expect(queue([card()], log, new Date("2026-12-01T12:00:00Z")).due).toHaveLength(0);
    expect(queue([card()], log, new Date("2026-12-20T12:00:00Z")).due.map((c) => c.id)).toEqual(["compound-growth-multiplies"]);
  });

  it("a lapse brings the card back sooner than a success", () => {
    const base = rv("2026-12-01T10:00:00.000Z", 3, "learn");
    const good = statusOf("compound-growth-multiplies", [base, rv("2026-12-05T10:00:00.000Z", 3)]);
    const bad = statusOf("compound-growth-multiplies", [base, rv("2026-12-05T10:00:00.000Z", 1)]);
    if (good.kind !== "scheduled" || bad.kind !== "scheduled") throw new Error();
    expect(bad.due < good.due).toBe(true);
    expect(bad.lastMisconception).toBe("triples-in-30");
  });

  it("replays by time, not by string order", () => {
    const log = [rv("2026-12-01T10:00:00.500Z", 1), rv("2026-12-01T10:00:00Z", 3, "learn")];
    const s = statusOf("compound-growth-multiplies", log);
    if (s.kind !== "scheduled") throw new Error();
    expect(s.lastMisconception).toBe("triples-in-30");
  });

  it("caps reviews per day", () => {
    const now = new Date("2026-12-20T18:00:00");
    const cards = Array.from({ length: 8 }, (_, i) => ({ ...card(), id: `c${i}` }));
    const learned = cards.map((c) => rv("2026-12-01T10:00:00.000Z", 3, "learn", c.id));
    expect(queue(cards, learned, now).due).toHaveLength(DAILY_CAP);
    const today = [0, 1].map((i) => rv(new Date("2026-12-20T09:00:00").toISOString(), 3, "review", `c${i}`));
    const q = queue(cards, [...learned, ...today], now);
    expect(q.reviewedToday).toBe(2);
    expect(q.due).toHaveLength(DAILY_CAP - 2);
  });
});

describe("cards due --topic", () => {
  it("gives the topic what is left of the daily cap", () => {
    const base = example();
    const ids: string[] = [];
    for (let n = 0; n < 6; n++) {
      const c = { ...structuredClone(base), id: `card-${n}`, topic: n < 5 ? "Old topic" : "Today" };
      const r = parseCard(c); if (!r.ok) throw new Error(r.errors.join());
      writeCard(r.card, false);
      // The five old-topic cards went overdue first, so they fill the daily cap of five.
      appendReview({ id: `seed-000${n}`, cardId: c.id, at: `2026-11-0${n + 1}T12:00:00.000Z`, rating: 3, mode: "learn", misconception: null } as Review);
      ids.push(c.id);
    }
    const run = (...a: string[]) => JSON.parse(execFileSync(join(__dirname, "../bin/cards"), ["due", "--now", "2026-12-30T12:00:00.000Z", "--json", ...a], { env: process.env, encoding: "utf8" }));
    expect(run().due).toHaveLength(DAILY_CAP);
    // Asking for one topic gives it what is left of the cap: an older topic's overdue cards can't crowd it out.
    expect(run("--topic", "Today").due).toEqual(["card-5"]);
  }, 60_000); // starts the CLI twice
});

describe("release", () => {
  it("pins the skill's and guide's npx fallback to this package's version", () => {
    const { version } = JSON.parse(readFileSync(join(__dirname, "../package.json"), "utf8"));
    const skill = ["skills/concept-cards/SKILL.md", "guide/guide.md"].map((f) => readFileSync(join(__dirname, "..", f), "utf8")).join("\n");
    const pins = [...skill.matchAll(/npx -y concept-cards(@[\w.-]+)?/g)].map((m) => m[1]);
    // A cards from before `guide` is on PATH but can't print it, so the pointer must send it to the pinned release too.
    expect(skill).toMatch(/isn't on the PATH, or `cards guide` says it's an unknown command/);
    expect(pins.length).toBeGreaterThan(0);
    expect(pins.every((p) => p === `@${version}`)).toBe(true);
  });

  it("gives the Claude Code plugin the package's version", () => {
    const read = (f: string) => JSON.parse(readFileSync(join(__dirname, "..", f), "utf8"));
    expect(read(".claude-plugin/plugin.json").version).toBe(read("package.json").version);
  });
});

describe("server", () => {
  it("logs which misconception a wrong answer came from", async () => {
    const raw = example();
    // "$&" and "$$" are replace() patterns; card text holding them must reach the page unchanged.
    raw.spec.elements.claim.props.setup = "Costs $& and $$ and $' stay literal. </script><b>";
    const r = parseCard(raw); if (!r.ok) throw new Error();
    writeCard(r.card, false);
    const server = serve(0);
    await new Promise((ok) => server.once("listening", ok));
    const port = (server.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "test-review-1", cardId: r.card.id, mode: "learn", rating: 1, optionIndex: 1, misconception: "triples-in-30" }),
    });
    expect(res.status).toBe(200);
    const bad = await fetch(`http://127.0.0.1:${port}/api/review`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardId: "x", rating: 7 }) });
    expect(bad.status).toBe(400);
    const otherOrigin = await fetch(`http://127.0.0.1:${port}/api/review`, { method: "POST", headers: { "content-type": "application/json", origin: "https://example.test" }, body: "{}" });
    expect(otherOrigin.status).toBe(403);
    const crossSite = await fetch(`http://127.0.0.1:${port}/api/review`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
    expect(crossSite.status).toBe(415);
    const rebound = await new Promise<number>((ok) =>
      request({ host: "127.0.0.1", port, path: "/api/state", headers: { host: "evil.example" } }, (r) => { r.resume(); ok(r.statusCode!); }).end());
    expect(rebound).toBe(403);
    const page = await fetch(`http://127.0.0.1:${port}/`);
    if (page.status === 200) {
      expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(page.headers.get("cache-control")).toBe("no-store");
      // The first snapshot ships inside the page, with "<" escaped so card text can't end the script.
      const html = await page.text();
      const snap = /<script id="snap" type="application\/json">(.*?)<\/script>/s.exec(html)?.[1];
      expect(snap).toBeDefined();
      expect(snap).not.toContain("<");
      const shipped = JSON.parse(snap!).cards.find((c: { id: string }) => c.id === r.card.id);
      expect(shipped.spec.elements.claim.props.setup).toBe("Costs $& and $$ and $' stay literal. </script><b>");
    }
    const dir = await fetch(`http://127.0.0.1:${port}/assets`);
    expect([200, 503]).toContain(dir.status); // a directory request must answer, not crash the server
    const twice = await fetch(`http://127.0.0.1:${port}/api/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "second-pane", cardId: r.card.id, mode: "learn", rating: 3, misconception: null }),
    });
    expect(twice.status).toBe(409);
    const ghost = await fetch(`http://127.0.0.1:${port}/api/review`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "ghost-card", cardId: "no-such-card", mode: "learn", rating: 1, misconception: null }) });
    expect(ghost.status).toBe(400);
    const foreign = await fetch(`http://127.0.0.1:${port}/api/review`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "foreign-m", cardId: r.card.id, mode: "learn", rating: 1, misconception: "not-on-this-card" }) });
    expect(foreign.status).toBe(400);
    const huge = await fetch(`http://127.0.0.1:${port}/api/review`, { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(100_000) }).catch(() => null);
    expect(huge === null || huge.status === 413).toBe(true); // refused, not buffered
    const kill = await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: "POST", headers: { "content-type": "application/json", origin: "https://example.test" }, body: "{}" });
    expect(kill.status).toBe(403);
    const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
    server.close();
    expect(loadReviews()).toMatchObject([{ cardId: "compound-growth-multiplies", misconception: "triples-in-30" }]);
    expect(state.status["compound-growth-multiplies"].kind).toBe("scheduled");
  });
});

describe("cards prompt", () => {
  // json-render's own prompt teaches $state, repeat and actions, which card.ts rejects; agents must never see it.
  it("lists every component and none of json-render's state or action instructions", () => {
    const out = execFileSync(join(__dirname, "../bin/cards"), ["prompt"], { env: process.env, encoding: "utf8" });
    for (const c of ["Claim", "Split", "Flow", "Guess", "Scrubber", "Steps", "Order", "Reframe", "Code", "Choice"]) expect(out).toContain(`- ${c}: {`);
    for (const bad of ["pushState", "$bindItem", "statePath", "INITIAL STATE", "blogs"]) expect(out).not.toContain(bad);
  }, 60_000);
});

describe("cards prompt field notes", () => {
  it("shows the agent the schema's field notes and text caps", () => {
    const out = execFileSync(join(__dirname, "../bin/cards"), ["prompt"], { env: process.env, encoding: "utf8" });
    expect(out).toContain("0.25 → 25%");
    expect(out).toContain("sqrt");
    expect(out).toContain("quote: str≤280");
    // Numbers carry the validator's own bounds, so the agent doesn't write a value card.ts rejects.
    expect(out).toMatch(/answer: int≥0/);
    expect(out).toMatch(/value: num>0/);
  }, 60_000);
});

const NEW_BEATS: Record<string, any> = {
  Plot: { title: "Balance over time", x: { label: "Years", min: 0, max: 40, format: "int" }, format: "money", lines: [{ label: "Compounding", expr: "10000 * (1 + k) ^ x", accent: true }, { label: "Flat", expr: "10000 + 10000 * k * x" }], model: { label: "Triples in 30", expr: "10000 + 20000 * x / 30" }, param: { label: "Rate", min: 0.01, max: 0.1, step: 0.01, initial: 0.07, format: "percent" } },
  Matrix: { prompt: "Which does a model read, and which runs by itself?", rows: ["Skill", "Script", "Command"], cols: ["A model reads it", "Runs on its own"], cells: [[true, false], [false, true], [false, true]], explain: "A skill is instructions a model reads; scripts and command-line tools are programs that run." },
  Delta: { title: "What the plan adds", format: "money", before: { label: "Today", value: 8_000_000 }, after: { label: "With the plan", value: 9_000_000 }, change: "Value created", model: { label: "What you counted", value: 9_000_000 } },
  Scene: { title: "Earth's tilt through the year", param: { label: "Month", min: 0, max: 12, step: 0.5, initial: 0, format: "fixed1" }, shapes: [{ kind: "circle", x: "50", y: "30", r: "35", ry: "20", tone: "muted", dashed: true }, { kind: "circle", x: "50", y: "30", r: "6", fill: true, tone: "accent", text: "Sun" }, { kind: "circle", x: "50 + 35 * cos(x * pi / 6)", y: "30 + 20 * sin(x * pi / 6)", r: "3", fill: true }, { kind: "line", x: "50 + 35 * cos(x * pi / 6) - 3", y: "30 + 20 * sin(x * pi / 6) - 5", x2: "50 + 35 * cos(x * pi / 6) + 3", y2: "30 + 20 * sin(x * pi / 6) + 5", arrow: true }, { kind: "label", x: "50", y: "56", text: "Orbit, nearly a circle", tone: "muted" }] },
  Loop: { title: "What a dismiss click does", nodes: [{ id: "show", label: "Show flag" }, { id: "dismiss", label: "Dismiss" }, { id: "learn", label: "Learns" }], edges: [{ from: "show", to: "dismiss", label: "user acts" }, { from: "dismiss", to: "learn", label: "signal", sign: "+" }, { from: "learn", to: "show", label: "fewer flags", sign: "-" }], model: { edges: [{ from: "show", to: "dismiss", label: "user acts" }] } },
  Dots: { title: "1,000 people tested", total: 1000, groups: [{ label: "Sick, test positive", count: 9, accent: true }, { label: "Healthy, test positive", count: 50 }], model: { label: "You expected", count: 50 } },
  Trace: { title: "Copy or reference?", code: "a = [1, 2]\nb = a\nb.append(3)\nprint(a)", steps: [{ line: 1, vars: [{ name: "a", value: "[1, 2]" }] }, { line: 2, vars: [{ name: "a", value: "[1, 2]" }, { name: "b", value: "same list as a" }] }, { line: 3, vars: [{ name: "a", value: "[1, 2, 3]" }, { name: "b", value: "same list as a" }], note: "One list, two names" }] },
};
const withBeat = (type: string, props: any) => { const c = example(); c.spec.elements.scrubber = { type, props }; return c; };

describe("new primitives", () => {
  for (const [type, props] of Object.entries(NEW_BEATS)) {
    it(`accepts a valid ${type}`, () => expect(errorsOf(withBeat(type, props))).toEqual([]));
  }
  const broken = (type: string, f: (p: any) => void) => { const p = structuredClone(NEW_BEATS[type]); f(p); return errorsOf(withBeat(type, p)).join("\n"); };
  it("rejects each primitive's cross-field mistakes", () => {
    expect(broken("Plot", (p) => { p.lines[0].expr = "1 / (x - 20)"; })).toMatch(/not finite/);
    expect(broken("Plot", (p) => { p.x = { label: "x", min: 0, max: 12 }; p.lines[0].expr = "1 / (x - 1)"; })).toMatch(/not finite/);
    expect(broken("Delta", (p) => { p.model.value = -5; })).toMatch(/model value must not be negative/);
    expect(broken("Matrix", (p) => { p.cells[1] = [true]; })).toMatch(/cells\[1\] needs one value per column/);
    expect(broken("Delta", (p) => { p.after.value = p.before.value; })).toMatch(/no change/);
    expect(broken("Scene", (p) => { delete p.shapes[1].r; })).toMatch(/shape 1 \(circle\) needs r/);
    expect(broken("Scene", (p) => { p.shapes[2].x = "1 / (x - 6)"; })).toMatch(/not finite/);
    expect(broken("Loop", (p) => { p.edges.pop(); })).toMatch(/close a loop/);
    expect(broken("Dots", (p) => { p.groups[0].count = 990; })).toMatch(/more than total/);
    expect(broken("Trace", (p) => { p.steps[0].line = 9; })).toMatch(/code has 4/);
  });
});

describe("loop layout", () => {
  const overlap = (a: any, b: any) => a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01;
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const word = (max: number) => {
    const pool = rand() < 0.25 ? "売上が増えるとマーケティング予算も増える" : rand() < 0.5 ? "WWMMAABBCCDDEEFFGGHH" : "abcdefghijklmnopqrstuvwxyz ";
    return pool.repeat(2).slice(0, 1 + Math.floor(rand() * max));
  };
  it("never overlaps labels with labels or nodes, and stays inside the drawing", () => {
    for (let c = 0; c < 500; c++) {
      const n = 2 + Math.floor(rand() * 5);
      const nodes = Array.from({ length: n }, (_, i) => ({ id: `n${i}`, label: c === 0 && i < 2 ? ["利用者の行動が変わる", "市場全体の需要が増えていく"][i]! : word(14) }));
      const edges: { from: string; to: string; label: string; sign?: string }[] = nodes.map((nd, i) => ({ from: nd.id, to: nodes[(i + 1) % n]!.id, label: word(18), sign: rand() < 0.5 ? "+" : undefined }));
      for (let i = 0; i < n; i++) if (rand() < 0.3 && n > 2) edges.push({ from: nodes[(i + 1) % n]!.id, to: nodes[i]!.id, label: word(18), sign: "-" });
      const dedup = edges.filter((e, i) => edges.findIndex((x) => x.from === e.from && x.to === e.to) === i).slice(0, 8);
      const l = layoutLoop(nodes, dedup);
      const labels = l.edges.map((e) => e.label);
      const where = JSON.stringify({ nodes, edges: dedup });
      labels.forEach((a, i) => {
        expect(a.x, where).toBeGreaterThanOrEqual(0);
        expect(a.x + a.w, where).toBeLessThanOrEqual(l.width);
        expect(a.y, where).toBeGreaterThanOrEqual(0);
        expect(a.y + a.h, where).toBeLessThanOrEqual(l.height);
        labels.forEach((b, j) => { if (j > i) expect(overlap(a, b), `labels ${i},${j} ${where}`).toBe(false); });
        l.nodes.forEach((nd) => expect(overlap(a, nd.box), `label ${i} on ${nd.id} ${where}`).toBe(false));
      });
      l.nodes.forEach((a, i) => {
        expect(a.box.x, where).toBeGreaterThanOrEqual(0);
        expect(a.box.x + a.box.w, where).toBeLessThanOrEqual(l.width);
        l.nodes.forEach((b, j) => { if (j > i) expect(overlap(a.box, b.box), `nodes ${a.id},${b.id} ${where}`).toBe(false); });
      });
      const center = new Map(l.nodes.map((nd) => [nd.id, { x: nd.box.x + nd.box.w / 2, y: nd.box.y + nd.box.h / 2 }]));
      const dist = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y);
      l.edges.forEach((e) => {
        const target = center.get(e.edge.to)!, source = center.get(e.edge.from)!;
        expect(dist(e.end, target) < dist(e.start, target), `arrow ${e.edge.from}>${e.edge.to} points away ${where}`).toBe(true);
        expect(dist(e.start, source) < dist(e.end, source), `arrow ${e.edge.from}>${e.edge.to} starts wrong ${where}`).toBe(true);
      });
    }
  });
});

describe("tutor sessions", () => {
  const T = "Robots 101";
  const s = slug(T);
  const start = (skills = [{ id: "legibility", label: "Legibility" }, { id: "trust", label: "Trust calibration" }]) => append(s, { type: "start", topic: T, target: 4, skills });
  const ask = (turn: string, prompt: any = { kind: "text", question: "Why?" }) => append(s, { type: "ask", turn, prompt });

  it("rebuilds the map, focus, givens and turns from the log alone", () => {
    start();
    append(s, { type: "level", skill: "legibility", level: 3, evidence: "named the arc direction unprompted" });
    append(s, { type: "focus", skill: "trust" });
    append(s, { type: "givens", items: [{ label: "Mass", value: "300 lb" }] });
    ask("turn-0001");
    append(s, { type: "answer", turn: "turn-0001", answer: { text: "they stop watching" }, via: "pane" });
    const st = state(loadEvents(s));
    expect(st.skills.map((k) => k.level)).toEqual([3, 0]);
    expect(st.focus).toBe("trust");
    expect(st.givens[0]!.value).toBe("300 lb");
    expect(st.turns[0]!.answer?.text).toBe("they stop watching");
    expect(st.open).toBeNull();
    expect(renderMap(st)).toMatch(/Legibility\s+\[██████░░░░\]\s+3\/5/);
    // Restructuring keeps the level of a subskill that keeps its id.
    start([{ id: "legibility", label: "Legibility of motion" }, { id: "handoffs", label: "Autonomy handoffs" }]);
    expect(state(loadEvents(s)).skills.map((k) => [k.id, k.level])).toEqual([["legibility", 3], ["handoffs", 0]]);
  });

  it("keeps one question open at a time, and the first answer wins", () => {
    start();
    ask("turn-0001");
    expect(() => ask("turn-0002")).toThrow(/still waiting/);
    append(s, { type: "answer", turn: "turn-0001", answer: { text: "a" }, via: "pane" });
    expect(() => append(s, { type: "answer", turn: "turn-0001", answer: { text: "b" }, via: "terminal" })).toThrow(/already answered/);
    expect(() => append(s, { type: "answer", turn: "nope-0001", answer: { text: "b" }, via: "pane" })).toThrow(/no turn/);
    ask("turn-0002", { kind: "choice", question: "Which?", options: ["x", "y"] });
    expect(() => append(s, { type: "answer", turn: "turn-0002", answer: { option: 5 }, via: "pane" })).toThrow(/out of range/);
  });

  it("takes only the answer a question asks for", () => {
    start();
    ask("turn-0001");
    const answer = (a: any) => () => append(s, { type: "answer", turn: "turn-0001", answer: a, via: "pane" });
    expect(answer({ option: 0 })).toThrow(/needs a text answer/);
    expect(answer({ text: "   " })).toThrow(/needs a text answer/);
    expect(answer({ text: "ok", value: 3 })).toThrow(/only text/);
    answer({ text: "ok" })();
    ask("turn-0002", { kind: "choice", question: "Which?", options: ["x", "y"], explain: true });
    const pick = (a: any) => () => append(s, { type: "answer", turn: "turn-0002", answer: a, via: "pane" });
    expect(pick({ text: "because" })).toThrow(/needs an option/);
    expect(pick({ option: 1 })).toThrow(/asks why/);
    pick({ option: 1, text: "because" })();
    ask("turn-0003", { kind: "number", question: "How many?", min: 0, max: 10 });
    expect(() => append(s, { type: "answer", turn: "turn-0003", answer: { option: 1 }, via: "pane" })).toThrow(/needs a value/);
  });

  it("reports log lines it can't read instead of dropping them silently", () => {
    start();
    appendFileSync(join(process.env.CONCEPT_CARDS_DIR!, "sessions", `${s}.jsonl`), '{"id":"x-0000001","at":"2026-12-10T00:00:00.000Z","type":"from-the-future"}\n{"torn');
    expect(state(loadEvents(s)).skipped).toBe(2);
    expect(state(loadEvents(s)).skills).toHaveLength(2);
  });

  it("speaks the agent's language at the command line: inline JSON in, the picked option's words out", () => {
    const cli = (...a: string[]) => execFileSync(join(__dirname, "../bin/cards"), a, { env: process.env, encoding: "utf8" });
    cli("tutor", "start", JSON.stringify({ topic: T, skills: [{ id: "trust", label: "Trust" }] }));
    try { cli("tutor", "ask", "--topic", T, "--wait", "0", JSON.stringify({ kind: "choice", question: "Which?", options: ["calibrated", "maximal"] })); } catch (e) { expect((e as { status: number }).status).toBe(75); }
    cli("tutor", "answer", "--topic", T, "--option", "1");
    const out = JSON.parse(cli("tutor", "wait", "--topic", T));
    expect(out).toMatchObject({ question: "Which?", picked: "calibrated", option: 1, via: "terminal" });
    const st = JSON.parse(cli("tutor", "state", "--topic", T, "--json"));
    expect(st.turns[0]).toMatchObject({ kind: "choice", options: ["calibrated", "maximal"], picked: "calibrated", option: 1 });
    expect(st.turns[0].at).toBeTruthy();
  }, 30_000); // six CLI processes

  it("holds a learner's dispute open until the tutor sets that level again", () => {
    start();
    append(s, { type: "dispute", skill: "trust", level: 3, reason: "I explained misuse vs disuse already" });
    expect(state(loadEvents(s)).skills[1]!.dispute?.level).toBe(3);
    append(s, { type: "level", skill: "trust", level: 2, evidence: "probed: mixed up misuse and disuse" });
    expect(state(loadEvents(s)).skills[1]!.dispute).toBeUndefined();
    expect(() => append(s, { type: "dispute", skill: "nope", level: 3, reason: "x" })).toThrow(/no subskill/);
  });

  it("validates a turn's picture with the same rules as a card's screens", () => {
    start();
    const plot = (expr: string) => ({ kind: "text", question: "Read it", show: { type: "Plot", props: { title: "t", x: { label: "x", min: 0, max: 1 }, lines: [{ label: "l", expr }] } } });
    expect(() => ask("turn-0001", plot("1/x"))).toThrow(/not finite/);
    expect(() => ask("turn-0001", { kind: "text", question: "q", show: { type: "Guess", props: {} } })).toThrow(/show.type/);
    ask("turn-0001", plot("x^2"));
    expect(state(loadEvents(s)).open?.prompt.show?.type).toBe("Plot");
  });

  it("wakes a waiting tutor when the answer lands, and times out otherwise", async () => {
    start();
    ask("turn-0001");
    expect(await waitFor(s, "turn-0001", 50, 10)).toBeNull();
    setTimeout(() => append(s, { type: "answer", turn: "turn-0001", answer: { text: "late" }, via: "pane" }), 30);
    expect((await waitFor(s, "turn-0001", 2000, 10))?.answer?.text).toBe("late");
  });

  it("won't let two topics that share a file name write to one session", () => {
    append(slug("C"), { type: "start", topic: "C", target: 4, skills: [{ id: "pointers", label: "Pointers" }] }, { topic: "C" });
    expect(slug("C++")).toBe(slug("C"));
    expect(() => append(slug("C++"), { type: "focus", skill: "pointers" }, { topic: "C++" })).toThrow(/belongs to the topic "C"/);
    expect(() => append(slug("C++"), { type: "start", topic: "C++", target: 4, skills: [{ id: "templates", label: "Templates" }] }, { topic: "C++" })).toThrow(/belongs/);
    const cli = (...a: string[]) => { try { execFileSync(join(__dirname, "../bin/cards"), a, { env: process.env, encoding: "utf8", stdio: "pipe" }); return ""; } catch (e) { return String((e as { stderr: string }).stderr); } };
    expect(cli("tutor", "state", "--topic", "C++", "--json")).toMatch(/belongs to the topic "C"/);
    expect(cli("tutor", "state", "--topic", "C", "--json")).toBe("");
  });

  it("breaks a lock left by a crashed writer, and rejects a slider with one value", () => {
    start();
    const lock = join(process.env.CONCEPT_CARDS_DIR!, "sessions", `${s}.jsonl.lock`);
    writeFileSync(lock, "");
    utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    append(s, { type: "focus", skill: "trust" });
    expect(existsSync(lock)).toBe(false);
    expect(() => ask("turn-0001", { kind: "number", question: "How many?", min: 0, max: 1, step: 2 })).toThrow(/two values/);
  });

  it("takes the learner's answer and dispute from the pane, once", async () => {
    start();
    ask("turn-0001");
    const server = serve(0);
    await new Promise((ok) => server.once("listening", ok));
    const port = (server.address() as { port: number }).port;
    const post = (path: string, body: unknown, type = "application/json") => fetch(`http://127.0.0.1:${port}/api/tutor/${s}/${path}`, { method: "POST", headers: { "content-type": type }, body: JSON.stringify(body) });
    try {
      expect((await post("answer", { turn: "turn-0001", answer: { text: "from the pane" } }, "text/plain")).status).toBe(415);
      // A character split across two network chunks must arrive whole.
      const bytes = Buffer.from(JSON.stringify({ turn: "turn-0001", answer: { text: "café ✓ from the pane" } }));
      const cut = bytes.indexOf(Buffer.from("é")) + 1;
      const status = await new Promise<number>((ok) => {
        const r = request({ host: "127.0.0.1", port, method: "POST", path: `/api/tutor/${s}/answer`, headers: { "content-type": "application/json", "content-length": bytes.length } }, (res) => { res.resume(); ok(res.statusCode!); });
        r.write(bytes.subarray(0, cut));
        setTimeout(() => r.end(bytes.subarray(cut)), 20);
      });
      expect(status).toBe(200);
      expect((await post("answer", { turn: "turn-0001", answer: { text: "again" } })).status).toBe(409);
      expect((await post("dispute", { skill: "trust", level: 9, reason: "x" })).status).toBe(400);
      expect((await post("dispute", { skill: "trust", level: 3, reason: "I know this" })).status).toBe(200);
      expect((await fetch(`http://127.0.0.1:${port}/api/tutor/nope/answer`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(404);
      const st = await (await fetch(`http://127.0.0.1:${port}/api/tutor/${s}`)).json();
      expect(st.turns[0].answer.text).toBe("café ✓ from the pane");
      expect(st.turns[0].via).toBe("pane");
      expect(st.skills[1].dispute.reason).toBe("I know this");
      expect((await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()).sessions[0].topic).toBe(T);
    } finally {
      server.close();
    }
  });
});

// v0.5: a card used "steady AcmeHR payroll" and "mid-HRIS migration" without saying what they mean.
// The learner picked the right answer by logic, and FSRS counted it as known.
describe("terms and the writing standard", () => {
  const ACME = { term: "AcmeHR", plain: "The payroll software most of these firms run.", example: "A rep opens AcmeHR to fix a paycheck." };
  const HRIS = { term: "HRIS migration", plain: "Moving every HR and payroll record to new software.", example: "For three months, two systems run side by side and numbers drift." };
  const withJargon = () => { const c = example(); c.spec.elements.claim.props.setup = "One PEO runs AcmeHR."; return c; };

  it("rejects a new card that uses a domain term it never explains, and accepts it once glossed", () => {
    const e = errorsOf(withJargon()).join("\n");
    expect(e).toMatch(/"AcmeHR" looks like a domain term/);
    expect(e).toMatch(/"PEO" looks like a domain term/);
    const c = withJargon();
    c.terms = [ACME, { term: "PEO", plain: "A firm that runs payroll and HR for small companies.", example: "A 20-person bakery hands its payroll to a PEO." }];
    expect(errorsOf(c)).toEqual([]);
  });

  it("still reads a stored card that breaks the standard, so its schedule keeps working", () => {
    expect(parseCard(withJargon(), { strict: false }).ok).toBe(true);
  });

  it("matches a term inside a hyphenated phrase and in the plural, longest spelling first", () => {
    const re = matcher([ACME, HRIS, { term: "HRIS", plain: "HR software.", example: "x" }])!;
    expect([..."A rep is mid-HRIS migration. Two AcmeHRs. HRIS-only.".matchAll(re)].map((m) => m[0])).toEqual(["HRIS migration", "AcmeHRs", "HRIS"]);
  });

  it("warns on a long sentence and refuses one past the 20% slack", () => {
    const c = example();
    c.spec.elements.claim.props.setup = "Check whether the sum grows by the same amount each year or by more and more as it gets big over time.";
    const r = parseCard(c);
    expect(r.ok && r.warnings.join()).toMatch(/22 words in one sentence \(aim for 20/);
    quiz(c).question = Array(32).fill("word").join(" ") + "?";
    expect(errorsOf(c).join()).toMatch(/32 words in one sentence \(limit 20\)/);
  });

  it("ships only example cards that meet the standard", () => {
    const dir = join(__dirname, "../examples");
    const files = readdirSync(dir);
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) {
      const r = parseCard(JSON.parse(readFileSync(join(dir, f), "utf8")));
      expect(r.ok ? [] : r.errors, f).toEqual([]);
      expect(r.ok && r.warnings.filter((w) => /only look at/.test(w)), f).toEqual([]); // every drawing in an example can be worked
    }
  });

  it("lints only real strings, so a stray prop is an error, not a crash", () => {
    const c = example(); c.spec.elements.claim.props.reveal = 42; c.spec.elements.check.props.options = "nope";
    expect(() => parseCard(c)).not.toThrow();
  });

  it("finds a term's use in any text the learner sees, not only the linted prose", () => {
    const c = example();
    c.spec.elements.reframe.props.stats[0] = { label: "Flat 7% for 30 years", value: "~$5M ARR" };
    c.terms = [{ term: "ARR", plain: "Annual recurring revenue: what customers pay per year.", example: "Ten customers at $1,000 a year is $10,000 ARR." }];
    const r = parseCard(c);
    expect(r.ok && r.warnings.filter((w) => /never appears/.test(w))).toEqual([]);
  });

  it("counts the card's title and source labels as seen, and a prop the app never renders as unseen", () => {
    const arr = [{ term: "ARR", plain: "Annual recurring revenue: what customers pay per year.", example: "Ten customers at $1,000 a year is $10,000 ARR." }];
    const warns = (c: any) => { const r = parseCard(c); if (!r.ok) throw new Error(r.errors.join()); return r.warnings.filter((w) => /never appears/.test(w)); };
    expect(warns({ ...example(), terms: arr, concept: "ARR compounds too" })).toEqual([]);
    expect(warns({ ...example(), terms: arr, sources: [{ label: "ARR explained", url: "https://example.com/arr" }] })).toEqual([]);
    const hidden = example();
    hidden.spec.elements.reframe.props.authorNote = "ARR";
    expect(warns({ ...hidden, terms: arr })).toHaveLength(1);
  });

  it("doesn't call all-caps emphasis a domain term", () => {
    const c = example();
    c.spec.elements.claim.props.setup = "Commit to ONE path, and NEVER count the ALL of it.";
    expect(errorsOf(c).filter((e) => /domain term/.test(e))).toEqual([]);
  });

  it("catches letter-digit-letter codes such as B2B", () => {
    const c = example();
    c.spec.elements.claim.props.setup = "A B2B tool, not a P2P one.";
    const e = errorsOf(c).join("\n");
    expect(e).toMatch(/"B2B"/);
    expect(e).toMatch(/"P2P"/);
  });

  it("refuses a term listed twice", () => {
    const c = withJargon(); c.terms = [ACME, { ...ACME, aliases: ["PEO"] }, { ...ACME, term: "PEO" }];
    expect(errorsOf(c).join()).toMatch(/each term and alias may appear once/);
  });
});

describe("guesses", () => {
  const rv = (id: string, at: string, rating: 1 | 3): Review => ({ id, cardId: "compound-growth-multiplies", at, rating, mode: "learn", misconception: null });

  it("schedules a right answer he called a guess like a miss, and keeps the log append-only", () => {
    appendReview(rv("review-0001", "2026-12-01T10:00:00.000Z", 3));
    const known = statusOf("compound-growth-multiplies", loadReviews());
    appendGuess({ id: "guess-0001", at: "2026-12-01T10:00:05.000Z", cardId: "compound-growth-multiplies", of: "review-0001" });
    const guessed = statusOf("compound-growth-multiplies", loadReviews());
    if (known.kind !== "scheduled" || guessed.kind !== "scheduled") throw new Error();
    expect(guessed.due < known.due).toBe(true);
    expect(guessed.due.getTime() - Date.parse("2026-12-01T10:00:00Z")).toBe(86_400_000);
    expect(loadReviews()).toHaveLength(1);
  });

  it("ignores a guess that points at a wrong answer, and a review line can't claim to be a guess", () => {
    appendReview(rv("review-0002", "2026-12-01T10:00:00.000Z", 1));
    appendGuess({ id: "guess-0002", at: "2026-12-01T10:00:05.000Z", cardId: "compound-growth-multiplies", of: "review-0002" });
    expect(loadReviews()[0]!.guessed).toBeUndefined();
    appendReview({ ...rv("review-0003", "2026-12-02T10:00:00.000Z", 3), guessed: true });
    expect(loadReviews().find((r) => r.id === "review-0003")!.guessed).toBeUndefined();
  });
});

describe("learner signals through the server", () => {
  const card = () => {
    const c = example();
    c.terms = [{ term: "compound growth", aliases: ["compounding"], plain: "Growth that adds a share of what is already there.", example: "Interest earns interest.", why: "It is why the curve bends." }];
    c.spec.elements.claim.props.setup = "Test compounding by hand.";
    const r = parseCard(c); if (!r.ok) throw new Error(r.errors.join()); return r.card;
  };
  const up = async () => {
    const server = serve(0);
    await new Promise((ok) => server.once("listening", ok));
    const port = (server.address() as { port: number }).port;
    const post = (path: string, body: unknown) => fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { server, post, state: async () => (await fetch(`http://127.0.0.1:${port}/api/state`)).json() };
  };

  it("relabels a fresh right answer as a guess, once, and tells the tutor", async () => {
    writeCard(card(), false);
    const { server, post } = await up();
    try {
      expect((await post("/api/review", { id: "answer-0001", cardId: card().id, mode: "learn", rating: 3, optionIndex: 0, misconception: null })).status).toBe(200);
      const g = await post("/api/guessed", { cardId: card().id, of: "answer-0001", question: "Which grows faster?" });
      expect(await g.json()).toMatchObject({ ok: true, scheduled: true });
      expect(await (await post("/api/guessed", { cardId: card().id, of: "nope-nope-1", question: "x" })).json()).toMatchObject({ ok: true, scheduled: false }); // unsaved: the tutor still hears it
      expect(loadReviews()[0]!.guessed).toBe(true);
      const predict = await (await post("/api/guessed", { cardId: card().id, question: "A predict" })).json();
      expect(predict.scheduled).toBe(false);
      expect(loadSignals().filter((s) => s.type === "guessed")).toHaveLength(3);
    } finally { server.close(); }
  });

  it("survives a topic named like an object property", async () => {
    appendSignal({ type: "calibrate", topic: "constructor", unclear: ["x"], known: [] });
    const { server, state } = await up();
    try { expect((await state()).calibration.constructor).toEqual({ seen: ["x"], unclear: ["x"] }); } finally { server.close(); }
  });

  it("turns off a malformed explainer setting instead of breaking the deck", () => {
    process.env.CONCEPT_CARDS_EXPLAIN = '["node", ';
    try { expect(explainer()).toBeNull(); } finally { delete process.env.CONCEPT_CARDS_EXPLAIN; }
  });

  it("keeps calibration per topic, and logs lookups the app answered itself", async () => {
    writeCard(card(), false);
    const { server, post, state } = await up();
    try {
      expect((await post("/api/signal", { type: "calibrate", topic: "Money", unclear: ["compound growth"], known: [] })).status).toBe(200);
      expect((await state()).calibration.Money).toEqual({ seen: ["compound growth"], unclear: ["compound growth"] });
      expect((await post("/api/signal", { type: "ask", intent: "simple", topic: "Money", phrase: "x" })).status).toBe(200);
      expect((await post("/api/signal", { type: "guessed", topic: "Money", cardId: "x", question: "q", scheduled: true })).status).toBe(400);
      expect((await post("/api/signal", { type: "ask", intent: "tutor", topic: "Money", phrase: "steady payroll", id: "forged-id-1", at: "2020-01-01T00:00:00.000Z" })).status).toBe(200);
      const ask = loadSignals().find((s) => s.type === "ask" && s.intent === "tutor")!;
      expect(ask.id).not.toBe("forged-id-1"); // the server owns id and clock
      expect(ask.at > "2026").toBe(true);
    } finally { server.close(); }
  });

  it("explains a glossary term from the card, and anything else only through a command he set up", async () => {
    writeCard(card(), false);
    const { server, post } = await up();
    try {
      const g = await (await post("/api/explain", { cardId: card().id, phrase: "Compounding", intent: "why" })).json();
      expect(g).toMatchObject({ ok: true, from: "glossary", text: "It is why the curve bends." });
      expect((await post("/api/explain", { cardId: card().id, phrase: "the curve", intent: "simple" })).status).toBe(501);
      process.env.CONCEPT_CARDS_EXPLAIN = JSON.stringify(["node", "-e", "process.stdin.on('data',()=>{}).on('end',()=>console.log('A plain answer.'))"]);
      const m = await (await post("/api/explain", { cardId: card().id, phrase: "the curve", intent: "simple" })).json();
      expect(m).toMatchObject({ ok: true, from: "model", text: "A plain answer." });
      expect(loadSignals().filter((s) => s.type === "ask")).toHaveLength(3); // every lookup is a gap the tutor can probe
    } finally { delete process.env.CONCEPT_CARDS_EXPLAIN; server.close(); }
  });

  it("hands the tutor the learner's flags with the next answer, and pins a topic glossary", () => {
    const T = "Money";
    const cli = (...a: string[]) => execFileSync(join(__dirname, "../bin/cards"), a, { env: process.env, encoding: "utf8" });
    cli("tutor", "start", JSON.stringify({ topic: T, skills: [{ id: "growth", label: "Growth" }] }));
    cli("tutor", "terms", "--topic", T, JSON.stringify([{ term: "APR", plain: "The yearly interest rate.", example: "A card at 24% APR." }]));
    expect(state(loadEvents(slug(T))).terms[0]!.term).toBe("APR");
    // A flag raised before the first question still reaches the tutor with the first answer.
    appendSignal({ type: "ask", intent: "tutor", topic: T, phrase: "compound" });
    for (let n = 0; n < 14; n++) appendSignal({ type: "ask", intent: "simple", topic: T, phrase: `lookup ${n % 13}` });
    try { cli("tutor", "ask", "--topic", T, "--wait", "0", JSON.stringify({ kind: "text", question: "Why?" })); } catch (e) { expect((e as { status: number }).status).toBe(75); }
    appendSignal({ type: "calibrate", topic: T, unclear: ["APR"], known: [] });
    cli("tutor", "answer", "--topic", T, "no idea");
    const out = JSON.parse(cli("tutor", "wait", "--topic", T));
    const says = out.flags.map((f: { says: string }) => f.says);
    expect(says[0]).toBe('asks you about "compound"'); // never dropped behind a pile of lookups
    expect(says).toHaveLength(15); // 13 distinct lookups: a repeat shows once
    expect(says.at(-1)).toBe("couldn't explain before the deck: APR");
    // Between answers, a new flag shows in state; flags already delivered with an answer don't repeat.
    appendSignal({ type: "guessed", topic: T, cardId: "x", question: "Q?", scheduled: false });
    const st = JSON.parse(cli("tutor", "state", "--topic", T, "--json"));
    expect(st.flags.map((f: { type: string }) => f.type)).toEqual(["guessed"]);
  }, 30_000);
});

describe("term cards", () => {
  const T = "Personal finance basics";
  const glossed = () => {
    const c = example();
    c.terms = [
      { term: "Rule of 72", plain: "A shortcut: divide 72 by the yearly rate to get the years it takes to double.", example: "At 6% a year, 72 ÷ 6 = 12 years to double." },
      { term: "balance", plain: "How much money is in the account right now.", example: "You open the app on Tuesday and it shows $10,700." },
      { term: "compound", plain: "Earn growth on past growth, not only on the money you put in.", example: "Year two's 7% is paid on $10,700, not on $10,000." },
    ];
    const r = parseCard(c); if (!r.ok) throw new Error(r.errors.join()); return r.card;
  };
  const id = termId(T, "Rule of 72");
  const ids = () => loadDeck().cards.map((c) => c.id);

  it("makes a reviewable card from a term he flagged or looked up, and none from a term he knows", () => {
    writeCard(glossed(), false);
    expect(ids().filter((x) => x.startsWith("term--"))).toEqual([]);
    appendSignal({ type: "calibrate", topic: T, unclear: ["Rule of 72"], known: ["balance", "compound"] });
    appendSignal({ type: "ask", intent: "simple", topic: T, phrase: "Compounds", cardId: "compound-growth-multiplies" });
    const deck = loadDeck();
    const terms = deck.cards.filter((c) => c.kind === "term");
    expect(terms.map((c) => c.id).sort()).toEqual([termId(T, "compound"), id].sort());
    const rule = terms.find((c) => c.id === id)!;
    expect(rule).toMatchObject({ topic: T, concept: "Rule of 72", usedBy: ["compound-growth-multiplies"] });
    const check = rule.spec.elements[rule.spec.elements[rule.spec.root]!.children!.at(-1)!]!;
    expect(check.type).toBe("TermCheck");
    // The term in a sentence a card uses, its meaning as one option among other terms' meanings.
    expect(check.props.sentence).toMatch(/Rule of 72/);
    const options = check.props.options as { text: string; correct: boolean }[];
    expect(options.filter((o) => o.correct).map((o) => o.text)).toEqual([glossed().terms![0]!.plain]);
    expect(options.length).toBe(3);
    // The card never glosses the term it asks about.
    expect(rule.terms!.some((t) => t.term === "Rule of 72")).toBe(false);
  });

  // A glossary can hold dozens of terms; only the ones he signals may reach his deck, and only a few new ones a day.
  const wide = (n: number) => {
    const c = example();
    c.terms = Array.from({ length: n }, (_, i) => ({ term: `gloss ${i}`, plain: `Meaning number ${i}.`, example: `Example ${i}.` }));
    const r = parseCard(c, { strict: false }); if (!r.ok) throw new Error(r.errors.join()); return r.card;
  };
  const termIds = (now = new Date()) => { const d = loadDeck(); return { all: d.cards.filter((c) => c.kind === "term"), fresh: queue(d.cards, d.reviews, now).fresh.filter((c) => c.kind === "term") }; };

  it("makes term cards only for the terms he signaled, never for the whole glossary", () => {
    writeCard(wide(10), false);
    appendSignal({ type: "calibrate", topic: T, unclear: ["gloss 3"], known: ["gloss 1", "gloss 2"] });
    appendSignal({ type: "ask", intent: "example", topic: T, phrase: "gloss 7" });
    appendSignal({ type: "ask", intent: "simple", topic: T, phrase: "not a glossary term" });
    expect(termIds().all.map((c) => c.concept).sort()).toEqual(["gloss 3", "gloss 7"]);
  });

  it("offers at most five new term cards per topic a day", () => {
    writeCard(wide(10), false);
    appendSignal({ type: "calibrate", topic: T, unclear: ["gloss 0", "gloss 1", "gloss 2", "gloss 3", "gloss 4", "gloss 5", "gloss 6"], known: [] });
    expect(termIds().all).toHaveLength(7);
    expect(termIds().fresh).toHaveLength(5);
    const noon = new Date(); noon.setHours(12, 0, 0, 0);
    const first = termIds(noon).fresh.slice(0, 2);
    first.forEach((c, n) => appendReview({ id: `learned-term-${n}`, cardId: c.id, at: noon.toISOString(), rating: 3, mode: "learn", misconception: null }));
    expect(termIds(noon).fresh).toHaveLength(3); // two learned today leave room for three more
    expect(termIds(new Date(noon.getTime() + 86_400_000)).fresh).toHaveLength(5);
  });

  it("counts every saved term review against the allowance, even when misses keep nudging one term", async () => {
    const base = glossed();
    const ks = ["a", "b", "c", "d", "e"];
    for (const k of ks) writeCard({ ...base, id: `card-${k}` }, false);
    appendSignal({ type: "calibrate", topic: T, unclear: ["Rule of 72"], known: [] });
    const old = new Date(Date.now() - 6 * 86_400_000).toISOString();
    for (const k of ks) appendReview({ id: `old-review-${k}`, cardId: `card-${k}`, at: old, rating: 3, mode: "learn", misconception: null });
    appendReview({ id: "old-term-review", cardId: id, at: old, rating: 3, mode: "learn", misconception: null });
    const server = serve(0);
    await new Promise((ok) => server.once("listening", ok));
    const port = (server.address() as { port: number }).port;
    const post = (rid: string, cardId: string, rating: 1 | 3) => fetch(`http://127.0.0.1:${port}/api/review`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: rid, cardId, mode: "review", rating, misconception: rating === 1 ? "triples-in-30" : null }) }).then((r) => r.status);
    try {
      const terms = [await post("term-pass-0", id, 3)];
      for (const k of ks) {
        expect(await post(`idea-miss-${k}`, `card-${k}`, 1)).toBe(200); // the miss makes the term due again
        terms.push(await post(`term-pass-${k}`, id, 3));
      }
      expect(terms).toEqual([200, 200, 200, 200, 200, 429]);
    } finally { server.close(); }
  });

  it("refuses a sixth new term from one topic in a day, even sent straight to the server", async () => {
    writeCard(wide(10), false);
    appendSignal({ type: "calibrate", topic: T, unclear: ["gloss 0", "gloss 1", "gloss 2", "gloss 3", "gloss 4", "gloss 5", "gloss 6"], known: [] });
    const server = serve(0);
    await new Promise((ok) => server.once("listening", ok));
    const port = (server.address() as { port: number }).port;
    try {
      const codes: number[] = [];
      for (let n = 0; n < 6; n++) {
        const res = await fetch(`http://127.0.0.1:${port}/api/review`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: `new-term-answer-${n}`, cardId: termId(T, `gloss ${n}`), mode: "learn", rating: 3, misconception: null }) });
        codes.push(res.status);
      }
      expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
    } finally { server.close(); }
  });

  it("gives distinct terms distinct ids, in one grammar that cards open accepts", () => {
    expect(termId("Languages", "C")).not.toBe(termId("Languages", "C++"));
    expect(termId("A".repeat(39) + " b", "x")).not.toBe(termId("A".repeat(39) + " c", "x"));
    const long = termId("A very long topic name that runs past forty characters - with a dash", "Term!");
    expect(isTermId(long)).toBe(true);
    expect(long).not.toMatch(/---/);
    const cli = (...a: string[]) => execFileSync(join(__dirname, "../bin/cards"), a, { env: { ...process.env, CONCEPT_CARDS_PORT: "1" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    try { cli("open", long, "--print"); } catch (e) { err = String((e as { stderr: string }).stderr); }
    expect(err).not.toMatch(/not a card id/);
  }, 30_000);

  it("asks for recall when no other meaning exists to choose from", () => {
    const c = example();
    c.terms = [{ term: "Rule of 72", plain: "Divide 72 by the rate to get the years to double.", example: "At 6%, 12 years." }];
    const r = parseCard(c, { strict: false }); if (!r.ok) throw new Error(r.errors.join()); writeCard(r.card, false);
    appendSignal({ type: "calibrate", topic: T, unclear: ["Rule of 72"], known: [] });
    const card = loadDeck().cards.find((x) => x.id === id)!;
    expect(card.spec.elements.check!.props.options).toEqual([]);
  });

  it("gives term cards their own daily allowance, and enforces each cap as a count", async () => {
    const base = glossed();
    const ks = ["a", "b", "c", "d", "e", "f"];
    for (const k of ks) writeCard({ ...base, id: `card-${k}` }, false);
    appendSignal({ type: "calibrate", topic: T, unclear: ["Rule of 72"], known: [] });
    const old = new Date(Date.now() - 6 * 86_400_000).toISOString();
    for (const k of ks) appendReview({ id: `old-review-${k}`, cardId: `card-${k}`, at: old, rating: 3, mode: "learn", misconception: null });
    appendReview({ id: "old-term-review", cardId: id, at: old, rating: 3, mode: "learn", misconception: null });
    const d = loadDeck();
    const q = queue(d.cards, d.reviews, new Date());
    // The term is one quick screen: it comes first and takes none of the five idea slots.
    expect(q.due[0]!.id).toBe(id);
    expect(q.due.filter((c) => c.kind !== "term")).toHaveLength(5);
    expect(q.overflow).toBe(1);
    const waiting = d.cards.find((c) => c.id.startsWith("card-") && !q.due.some((x) => x.id === c.id))!;
    const server = serve(0);
    await new Promise((ok) => server.once("listening", ok));
    const port = (server.address() as { port: number }).port;
    const post = (rid: string, cardId: string) => fetch(`http://127.0.0.1:${port}/api/review`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: rid, cardId, mode: "review", rating: 3, misconception: null }) });
    try {
      // A pane whose run began before the list reordered still holds this card; under the cap its answer counts.
      expect((await post("late-answer-1", waiting.id)).status).toBe(200);
      for (const k of ["a", "b", "c", "d"]) expect((await post(`idea-answer-${k}`, `card-${k}`)).status).toBe(200);
      expect((await post("sixth-answer", "card-e")).status).toBe(429); // a count, and saying so is not "already saved"
      expect((await post("term-answer-1", id)).status).toBe(200); // the term's allowance is its own
    } finally { server.close(); }
  });

  it("counts a plural use as a use of the term", () => {
    const r = parseCard({ ...example(), terms: glossed().terms });
    expect(r.ok && r.warnings.filter((w) => /never appears/.test(w))).toEqual([]);
  });

  it("draws distractors from the term's own topic, and from another topic only to make up two", () => {
    writeCard(glossed(), false);
    const other = JSON.parse(readFileSync(join(__dirname, "../examples/https-hides-page-not-site.json"), "utf8"));
    const r = parseCard(other); if (!r.ok) throw new Error(r.errors.join()); writeCard(r.card, false);
    appendSignal({ type: "calibrate", topic: T, unclear: ["Rule of 72"], known: [] });
    const rule = loadDeck().cards.find((c) => c.id === id)!;
    const opts = rule.spec.elements.check!.props.options as { term?: string }[];
    expect(opts.filter((o) => o.term).map((o) => o.term).sort()).toEqual(["balance", "compound"]);
  });

  it("puts a term before the cards that use it, and a miss on such a card makes the term due again", () => {
    writeCard(glossed(), false);
    appendSignal({ type: "calibrate", topic: T, unclear: ["Rule of 72"], known: [] });
    const now = new Date(); now.setHours(12, 0, 0, 0); // midday, so "an hour ago" is always today
    expect(queue(loadDeck().cards, loadDeck().reviews, now).fresh.map((c) => c.id)).toEqual([id, "compound-growth-multiplies"]);
    const at = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
    appendReview({ id: "term-review-1", cardId: id, at: at(2), rating: 3, mode: "learn", misconception: null });
    appendReview({ id: "card-review-1", cardId: "compound-growth-multiplies", at: at(2), rating: 3, mode: "learn", misconception: null });
    let d = loadDeck();
    expect(statusOf(id, d.reviews)).toMatchObject({ kind: "scheduled" });
    expect((statusOf(id, d.reviews) as { due: Date }).due > now).toBe(true);
    // He misses the concept card an hour ago: the term behind it is due now, and comes first.
    appendReview({ id: "card-review-2", cardId: "compound-growth-multiplies", at: new Date(now.getTime() - 3_600_000).toISOString(), rating: 1, mode: "review", misconception: "triples-in-30" });
    d = loadDeck();
    expect((statusOf(id, d.reviews) as { due: Date }).due <= now).toBe(true);
    const q = queue(d.cards, d.reviews, new Date(now.getTime() + 2 * 86_400_000));
    expect(q.due.map((c) => c.id)).toEqual([id, "compound-growth-multiplies"]);
    // A nudge isn't a review: it never counts toward the daily cap.
    expect(queue(d.cards, d.reviews, now).reviewedToday).toBe(1);
  });

  it("takes a term card's answer through the review endpoint, and lists it in cards due and cards list", async () => {
    writeCard(glossed(), false);
    appendSignal({ type: "calibrate", topic: T, unclear: ["Rule of 72"], known: [] });
    const server = serve(0);
    await new Promise((ok) => server.once("listening", ok));
    const port = (server.address() as { port: number }).port;
    try {
      const st = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
      expect(st.cards.find((c: { id: string }) => c.id === id)?.kind).toBe("term");
      const res = await fetch(`http://127.0.0.1:${port}/api/review`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "term-answer-1", cardId: id, mode: "learn", rating: 3, optionIndex: 0, misconception: null }) });
      expect(res.status).toBe(200);
      const g = await fetch(`http://127.0.0.1:${port}/api/guessed`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardId: id, of: "term-answer-1", question: "What does it mean here?" }) });
      expect(await g.json()).toMatchObject({ ok: true, scheduled: true });
    } finally { server.close(); }
    const cli = (...a: string[]) => execFileSync(join(__dirname, "../bin/cards"), a, { env: process.env, encoding: "utf8" });
    const list = JSON.parse(cli("list", "--json"));
    expect(list.find((r: { id: string }) => r.id === id)).toMatchObject({ kind: "term", topic: T });
    const due = JSON.parse(cli("due", "--json", "--now", new Date(Date.now() + 2 * 86_400_000).toISOString()));
    expect(due.due[0]).toBe(id);
  }, 30_000);
});

describe("Compare", () => {
  const compare = (props: Record<string, unknown> = {}) => ({
    type: "Compare",
    props: {
      title: "One rollout for two customers?",
      a: { label: "Steady payroll", note: "Same system for three years." },
      b: { label: "Mid-migration", note: "Moving to new HR software." },
      rows: [
        { label: "What breaks", a: "Nothing new", b: "Payroll runs in two systems", accent: true },
        { label: "Week 1", a: "Ship the full tool", b: "Ship one inbox fix" },
        { label: "Who signs off", a: "The HR lead", b: "The HR lead" },
      ],
      model: { label: "One plan for both", rows: ["Nothing new", "Ship the full tool", "The HR lead"] },
      ...props,
    },
  });
  const withCompare = (el: unknown) => {
    const c = example();
    c.spec.elements.compare = el;
    c.spec.elements.card.children.splice(1, 0, "compare");
    c.spec.elements.card.children = c.spec.elements.card.children.filter((k: string) => k !== "scrubber");
    delete c.spec.elements.scrubber;
    return c;
  };

  it("accepts two named cases with rows, and the belief that one answer fits both", () => {
    expect(errorsOf(withCompare(compare()))).toEqual([]);
  });

  it("rejects a belief with the wrong number of rows, two cases with one name, and two cases that never differ", () => {
    const e = errorsOf(withCompare(compare({ model: { label: "One plan", rows: ["x"] }, b: { label: "Steady payroll" }, rows: [{ label: "A", a: "same", b: "same" }, { label: "B", a: "same", b: "same" }] }))).join("\n");
    expect(e).toMatch(/model.rows needs one value per row \(2\)/);
    expect(e).toMatch(/a and b need different labels/);
    expect(e).toMatch(/no row differs between a and b/);
  });

  it("compares labels and values the way the app shows them, whitespace collapsed", () => {
    const e = errorsOf(withCompare(compare({ a: { label: "Steady  payroll" }, b: { label: " steady payroll" }, rows: [{ label: "A", a: "Use one inbox", b: "Use one  inbox" }, { label: "B", a: "x", b: " x " }], model: undefined }))).join("\n");
    expect(e).toMatch(/a and b need different labels/);
    expect(e).toMatch(/no row differs/);
    expect(errorsOf(withCompare(compare({ a: { label: "   " } }))).join()).toMatch(/a.label: needs words/);
  });

  it("holds the belief's words to the writing standard too", () => {
    const e = errorsOf(withCompare(compare({ model: { label: "One plan for both", rows: ["Use DLP", "Ship the full tool", "The HR lead"] } }))).join();
    expect(e).toMatch(/"DLP"/);
  });

  it("can draw in a tutor turn, and the authoring guide lists it", () => {
    expect(beatErrors("Compare", compare().props)).toEqual([]);
    expect(SHOWABLE).toContain("Compare");
    const out = execFileSync(join(__dirname, "../bin/cards"), ["prompt"], { env: process.env, encoding: "utf8" });
    expect(out).toMatch(/- Compare: /);
    expect(out).toMatch(/two situations .* treats as the same .* Compare/);
  }, 30_000);
});

describe("scenario drawer", () => {
  const day = (extra: Record<string, unknown> = {}) => ({
    title: "A Tuesday with a savings account",
    steps: [
      { time: "9:00", text: "Maya checks her balance: $10,700 after one year." },
      { time: "9:05", text: "Year two pays 7% on $10,700, so she earns $749, not $700." },
      { text: "By year ten the yearly gain is twice the first year's." },
    ],
    ...extra,
  });

  it("accepts a workday walk-through on a card, offered from the Reframe by default", () => {
    expect(errorsOf({ ...example(), scenario: day() })).toEqual([]);
    expect(errorsOf({ ...example(), scenario: day({ from: "check" }) })).toEqual([]);
  });

  it("refuses a drawer that names no beat, or opens beside a guess it would give away", () => {
    expect(errorsOf({ ...example(), scenario: day({ from: "nope" }) }).join()).toMatch(/scenario.from: no beat "nope"/);
    expect(errorsOf({ ...example(), scenario: day({ from: "claim" }) }).join()).toMatch(/scenario.from: .*"guess" \(Guess\)/);
  });

  it("holds the walk-through to the writing standard", () => {
    expect(errorsOf({ ...example(), scenario: day({ steps: [{ text: "Maya checks the APR on her account." }, { text: "Short." }] }) }).join()).toMatch(/scenario.steps.0: "APR" looks like a domain term/);
  });

  it("never offers the walk-through by default beside a guess still to be made", () => {
    const c = example();
    const kids: string[] = c.spec.elements.card.children;
    c.spec.elements.card.children = ["claim", "reframe", ...kids.filter((k) => k !== "claim" && k !== "reframe")]; // Reframe before the Guess
    const r = parseCard({ ...c, scenario: day() }); if (!r.ok) throw new Error(r.errors.join());
    expect(scenarioFrom(r.card)).toBe(kids.at(-1)); // falls back to the check, offered once answered
    expect(errorsOf({ ...c, scenario: day({ from: "reframe" }) }).join()).toMatch(/before "guess"/);
    const plain = parseCard({ ...example(), scenario: day() });
    expect(plain.ok && scenarioFrom(plain.card)).toBe("reframe");
  });

  it("tells card authors about it", () => {
    const out = execFileSync(join(__dirname, "../bin/cards"), ["prompt"], { env: process.env, encoding: "utf8" });
    expect(out).toMatch(/- scenario \(optional\): .*drawer/);
  }, 30_000);
});

describe("explain it in your own words", () => {
  const cases: { cardId: string; expect: string; answer: string }[] = JSON.parse(readFileSync(join(__dirname, "../evals/grader-cases.json"), "utf8")).cases;
  const addExamples = () => {
    for (const f of ["compound-growth-multiplies", "https-hides-page-not-site", "seasons-tilt-not-distance"]) {
      const r = parseCard(JSON.parse(readFileSync(join(__dirname, `../examples/${f}.json`), "utf8"))); if (!r.ok) throw new Error(r.errors.join()); writeCard(r.card, false);
    }
  };
  const up = async () => {
    const server = serve(0);
    await new Promise((ok) => server.once("listening", ok));
    const port = (server.address() as { port: number }).port;
    const post = (body: unknown) => fetch(`http://127.0.0.1:${port}/api/explained`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { server, post };
  };

  it("grades three known-good and three known-bad answers through the grader command, and tells the tutor", async () => {
    addExamples();
    expect(cases.filter((c) => c.expect === "right")).toHaveLength(3);
    expect(cases.filter((c) => c.expect === "wrong")).toHaveLength(3);
    process.env.CONCEPT_CARDS_EXPLAIN = JSON.stringify(["node", join(__dirname, "grader-stub.mjs")]);
    const { server, post } = await up();
    try {
      const got: string[] = [];
      for (const c of cases) {
        const b = await (await post({ cardId: c.cardId, question: "Say the idea in your own words.", answer: c.answer })).json();
        expect(b).toMatchObject({ ok: true, graded: true });
        got.push(b.verdict);
      }
      expect(got).toEqual(cases.map((c) => c.expect));
      const logged = loadSignals().filter((s) => s.type === "explained");
      expect(logged).toHaveLength(6);
      expect(logged.map((s) => s.type === "explained" && s.verdict)).toEqual(cases.map((c) => c.expect));
      expect(describeSignal(logged[1]!)).toMatch(/in their own words: ".*triples\." \(local grader: wrong/);
    } finally { delete process.env.CONCEPT_CARDS_EXPLAIN; server.close(); }
  });

  it("sends the answer to the tutor when no grader is set up, and says it wasn't graded", async () => {
    addExamples();
    const { server, post } = await up();
    try {
      const b = await (await post({ cardId: "seasons-tilt-not-distance", question: "Why?", answer: "The tilt." })).json();
      expect(b).toEqual({ ok: true, graded: false });
      expect(describeSignal(loadSignals().at(-1)!)).toMatch(/not graded here/);
      expect((await post({ cardId: "seasons-tilt-not-distance", question: "Why?", answer: "   " })).status).toBe(400);
      expect((await post({ cardId: "no-such-card", question: "Why?", answer: "x" })).status).toBe(400);
    } finally { server.close(); }
  });

  it("logs an answer for any card the deck reads: a long topic, or a legacy card with only a long domain", async () => {
    addExamples();
    const base = JSON.parse(readFileSync(join(__dirname, "../examples/seasons-tilt-not-distance.json"), "utf8"));
    const long = "Seasons and the tilt of the axis ".repeat(40).trim();
    const c = parseCard({ ...base, id: "long-topic-card", topic: long });
    if (!c.ok) throw new Error(c.errors.join()); writeCard(c.card, false);
    const { topic: _, ...legacy } = base;
    const d = parseCard({ ...legacy, id: "long-domain-card", domain: long }, { strict: false });
    if (!d.ok) throw new Error(d.errors.join()); writeCard(d.card, false);
    const { server, post } = await up();
    try {
      for (const id of ["long-topic-card", "long-domain-card"]) expect((await post({ cardId: id, question: "Why?", answer: "The tilt." })).status).toBe(200);
      expect(loadSignals().filter((s) => s.type === "explained").map((s) => s.topic)).toEqual([long, long]);
    } finally { server.close(); }
  });

  it("reads a long grader reply whole, and says so when the answer couldn't be saved", async () => {
    addExamples();
    process.env.CONCEPT_CARDS_EXPLAIN = JSON.stringify(["node", "-e", `console.log("${"thinking ".repeat(90)}" + JSON.stringify({ verdict: "right", got: "the tilt", missed: "" }))`]);
    const { server, post } = await up();
    try {
      expect(await (await post({ cardId: "seasons-tilt-not-distance", question: "Why?", answer: "The tilt." })).json()).toMatchObject({ graded: true, verdict: "right" });
      // A body the server can't read is a client error, never a crash.
      expect((await post({ cardId: "seasons-tilt-not-distance", question: { toString: 1 }, answer: "x" })).status).toBe(400);
      expect((await post({ cardId: "seasons-tilt-not-distance", question: "Why?", answer: "Still up?" })).status).toBe(200);
      // signals.jsonl can't be written: the learner must hear it didn't save, so the draft stays.
      chmodSync(join(process.env.CONCEPT_CARDS_DIR!, "signals.jsonl"), 0o444);
      const failed = await post({ cardId: "seasons-tilt-not-distance", question: "Why?", answer: "The tilt." });
      expect(failed.status).toBe(500);
      expect((await failed.json()).ok).toBe(false);
      chmodSync(join(process.env.CONCEPT_CARDS_DIR!, "signals.jsonl"), 0o644);
    } finally { delete process.env.CONCEPT_CARDS_EXPLAIN; server.close(); }
  });

  it("still sends the answer to the tutor when the grader fails", async () => {
    addExamples();
    process.env.CONCEPT_CARDS_EXPLAIN = JSON.stringify(["node", "-e", "console.log('no json here')"]);
    const { server, post } = await up();
    try {
      const b = await (await post({ cardId: "seasons-tilt-not-distance", question: "Why?", answer: "The tilt." })).json();
      expect(b).toMatchObject({ ok: true, graded: false });
      expect(b.error).toBeTruthy();
      expect(loadSignals().filter((s) => s.type === "explained")).toHaveLength(1);
    } finally { delete process.env.CONCEPT_CARDS_EXPLAIN; server.close(); }
  });

  it("reads a grader's JSON through chatter, and refuses a reply with no verdict", () => {
    expect(parseGrade('Sure! {"verdict": "partly", "got": "the tilt", "missed": "the season flip"} Hope that helps.')).toEqual({ verdict: "partly", got: "the tilt", missed: "the season flip" });
    expect(parseGrade('Weighing {the tilt} first: {"verdict": "right", "got": "x", "missed": ""} and {done}.').verdict).toBe("right");
    expect(() => parseGrade('{"got": "x"}')).toThrow(/verdict/);
    expect(() => parseGrade("no json")).toThrow();
  });

  it("puts the idea, every wrong belief and the answer in the grading prompt", () => {
    const p = gradePrompt({ concept: "C", correct: "The idea.", misconceptions: ["Belief one.", "Belief two."], question: "Q?", answer: "My  words\nhere." });
    expect(p).toMatch(/^The idea: The idea\.$/m);
    expect(p).toMatch(/^- Belief one\.$/m);
    expect(p).toMatch(/^The learner wrote: My words here\.$/m);
  });
});

describe("waking the tutor", () => {
  const T = "Payroll rollouts";
  const bin = join(__dirname, "../bin/cards");
  const run = (args: string[]) => new Promise<{ code: number | null; out: string; err: string }>((ok) => {
    const p = spawn(bin, args, { env: process.env });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => ok({ code, out, err }));
  });
  const cli = (...a: string[]) => execFileSync(bin, a, { env: process.env, encoding: "utf8" });
  const until = async (cond: () => boolean) => { for (let n = 0; n < 200 && !cond(); n++) await new Promise((r) => setTimeout(r, 50)); };

  it("returns early with exit 76 when the learner asks the tutor something, and not again for the same ask", async () => {
    cli("tutor", "start", JSON.stringify({ topic: T, skills: [{ id: "segments", label: "Segments" }] }));
    appendSignal({ type: "ask", intent: "tutor", topic: T, phrase: "an old question" }); // before the turn: a flag, not a wake
    const asking = run(["tutor", "ask", "--topic", T, "--wait", "30", JSON.stringify({ kind: "text", question: "Which customer gets the inbox fix first?" })]);
    await until(() => !!state(loadEvents(slug(T))).open);
    appendSignal({ type: "ask", intent: "tutor", topic: T, phrase: "steady payroll", context: "One runs steady payroll." });
    const woke = await asking;
    expect(woke.code).toBe(76);
    const body = JSON.parse(woke.out);
    expect(body).toMatchObject({ open: true, question: "Which customer gets the inbox fix first?" });
    expect(body.asked.map((a: { phrase: string }) => a.phrase)).toEqual(["steady payroll"]);
    // The tutor replies in the pane without closing the turn, then waits again: the same ask doesn't wake it twice.
    expect(cli("tutor", "note", "--topic", T, "Steady payroll means one HR system, running without changes.")).toMatch(/noted/);
    const st = state(loadEvents(slug(T)));
    expect(st.open?.notes?.map((n) => n.text)).toEqual(["Steady payroll means one HR system, running without changes."]);
    expect((await run(["tutor", "wait", "--topic", T, "--wait", "1"])).code).toBe(75);
    cli("tutor", "answer", "--topic", T, "the steady one");
    const answered = JSON.parse(cli("tutor", "wait", "--topic", T));
    const says = (answered.flags ?? []).map((f: { says: string }) => f.says).join("\n");
    expect(says).toMatch(/an old question/);
    expect(says).not.toMatch(/steady payroll/); // already delivered by the wake
  }, 60_000);

  it("delivers a wake whole to a slow reader, at most 50 asks at a time, and keeps notes in the tutor's JSON", async () => {
    cli("tutor", "start", JSON.stringify({ topic: T, skills: [{ id: "segments", label: "Segments" }] }));
    const old = new Date(Date.now() - 60_000).toISOString();
    // Enough older flags to fill a pipe: the wake's JSON is far past 64 KB.
    appendFileSync(join(process.env.CONCEPT_CARDS_DIR!, "signals.jsonl"), Array.from({ length: 500 }, (_, n) =>
      JSON.stringify({ id: `old-ask-${String(n).padStart(4, "0")}`, at: old, topic: T, type: "ask", intent: "simple", phrase: `phrase ${n} `.padEnd(190, "x") })).join("\n") + "\n");
    const p = spawn(bin, ["tutor", "ask", "--topic", T, "--wait", "30", JSON.stringify({ kind: "text", question: "Why?" })], { env: process.env });
    p.stdout.pause();
    let out = "";
    const closed = new Promise<number | null>((ok) => p.on("close", ok));
    await until(() => !!state(loadEvents(slug(T))).open);
    // One write, so the waiter can't wake between asks and see only the first few.
    const now = new Date().toISOString();
    appendFileSync(join(process.env.CONCEPT_CARDS_DIR!, "signals.jsonl"), Array.from({ length: 51 }, (_, n) =>
      JSON.stringify({ id: `new-ask-${String(n).padStart(4, "0")}`, at: now, topic: T, type: "ask", intent: "tutor", phrase: `ask ${n}` })).join("\n") + "\n");
    await new Promise((r) => setTimeout(r, 1500)); // a slow reader
    p.stdout.on("data", (d) => (out += d));
    p.stdout.resume();
    expect(await closed).toBe(76);
    const body = JSON.parse(out);
    expect(body.asked).toHaveLength(50);
    expect(body.flags.length).toBeGreaterThanOrEqual(500);
    const second = await run(["tutor", "wait", "--topic", T, "--wait", "5"]);
    expect(second.code).toBe(76);
    expect(JSON.parse(second.out).asked.map((a: { phrase: string }) => a.phrase)).toEqual(["ask 50"]);
    cli("tutor", "note", "--topic", T, "A hint.");
    const st = JSON.parse(cli("tutor", "state", "--topic", T, "--json"));
    expect(st.open.notes.map((n: { text: string }) => n.text)).toEqual(["A hint."]);
    cli("tutor", "answer", "--topic", T, "because");
    expect(JSON.parse(cli("tutor", "wait", "--topic", T)).notes.map((n: { text: string }) => n.text)).toEqual(["A hint."]);
  }, 60_000);

  it("puts notes only on the open question", () => {
    append(slug(T), { type: "start", topic: T, target: 4, skills: [{ id: "segments", label: "Segments" }] });
    expect(() => append(slug(T), { type: "note", turn: "turn-0001", text: "hi" })).toThrow(/no question is open/);
    append(slug(T), { type: "ask", turn: "turn-0001", prompt: { kind: "text", question: "Why?" } });
    expect(() => append(slug(T), { type: "note", turn: "turn-0002", text: "hi" })).toThrow(/open question/);
    append(slug(T), { type: "note", turn: "turn-0001", text: "A hint." });
    expect(state(loadEvents(slug(T))).open?.notes?.[0]?.text).toBe("A hint.");
  });
});

import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, readFileSync, appendFileSync, writeFileSync, mkdirSync, existsSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { request } from "node:http";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { parseCard } from "../src/card.ts";
import { layoutLoop } from "../app/loop.ts";
import { compile } from "../src/expr.ts";
import { writeCard, loadCards, loadReviews, appendReview, type Review } from "../src/store.ts";
import { queue, statusOf, DAILY_CAP } from "../src/schedule.ts";
import { serve } from "../src/server.ts";
import { append, loadEvents, state, slug, renderMap, waitFor } from "../src/session.ts";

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
  it("only lists cards the app will actually review today", () => {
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
    expect(run("--topic", "Today").due).toEqual([]);
  }, 60_000); // starts the CLI twice
});

describe("release", () => {
  it("pins the skill's npx fallback to this package's version", () => {
    const { version } = JSON.parse(readFileSync(join(__dirname, "../package.json"), "utf8"));
    const skill = readFileSync(join(__dirname, "../skills/concept-cards/SKILL.md"), "utf8");
    const pins = [...skill.matchAll(/npx -y concept-cards(@[\w.-]+)?/g)].map((m) => m[1]);
    expect(pins.length).toBeGreaterThan(0);
    expect(pins.every((p) => p === `@${version}`)).toBe(true);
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
  Matrix: { prompt: "Which does a model read, and which runs by itself?", rows: ["Skill", "Script", "CLI"], cols: ["A model reads it", "Runs on its own"], cells: [[true, false], [false, true], [false, true]], explain: "A skill is instructions a model reads; scripts and CLIs are programs that run." },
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

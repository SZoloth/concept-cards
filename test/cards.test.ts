import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, readFileSync, appendFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { request } from "node:http";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { parseCard } from "../src/card.ts";
import { compile } from "../src/expr.ts";
import { writeCard, loadCards, loadReviews, appendReview, type Review } from "../src/store.ts";
import { queue, statusOf, DAILY_CAP } from "../src/schedule.ts";
import { serve } from "../src/server.ts";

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

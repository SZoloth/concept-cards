import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, readFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { parseCard, beatErrors } from "../src/card.ts";
import { loadCards } from "../src/store.ts";
import { SHOWABLE } from "../src/session.ts";

// A card, and a tutoring session, teach through drawings the learner works. Cards of only words and quizzes used to pass.
const here = (p: string) => join(__dirname, p);
const example = () => JSON.parse(readFileSync(here("../examples/compound-growth-multiplies.json"), "utf8"));
const cards = (...args: string[]) => spawnSync(here("../bin/cards"), args, { env: process.env, encoding: "utf8" });
const SLOW = 60_000;

const nodes = [{ id: "a", label: "You" }, { id: "b", label: "Reader" }];
const flow = (extra = {}) => ({ type: "Flow", props: { title: "Who acts", nodes, edges: [{ from: "a", to: "b", value: 1, label: "asks" }], ...extra } });
const belief = { model: { edges: [{ from: "b", to: "a", label: "asks" }] } };
const WORDS = {
  steps: { type: "Steps", props: { title: "Order", steps: [{ label: "One", body: "Say it." }, { label: "Two", body: "Show it." }] } },
  order: { type: "Order", props: { prompt: "Put these in order.", items: ["One", "Two", "Three"], explain: "One comes first." } },
  predict: { type: "Choice", props: { role: "predict", question: "Which comes first?", options: [{ text: "One", correct: true, why: "Yes." }, { text: "Two", correct: false, why: "No." }] } },
  matrix: { type: "Matrix", props: { prompt: "Mark what is true.", rows: ["One", "Two"], cols: ["First", "Last"], cells: [[true, false], [false, true]], explain: "One is first." } },
  compare: { type: "Compare", props: { title: "Two cases", a: { label: "First" }, b: { label: "Second" }, rows: [{ label: "Cost", a: "Low", b: "High" }, { label: "Time", a: "Same", b: "Same" }], model: { label: "One rule", rows: ["Low", "Same"] } } },
  guess: { type: "Guess", props: { question: "How many?", answer: 80, min: 0, max: 100, reveal: "80." } },
  code: { type: "Code", props: { code: "a = 1", caption: "One name." } },
};
// The example with its middle swapped for the given beats.
const withMiddle = (beats: Record<string, unknown>) => {
  const c = example();
  const { claim, reframe, check } = c.spec.elements;
  c.spec.elements = { card: { type: "Beats", props: {}, children: ["claim", ...Object.keys(beats), "reframe", "check"] }, claim, ...beats, reframe, check };
  return c;
};
const result = (c: unknown) => { const r = parseCard(c); return r.ok ? { errors: [], warnings: r.warnings } : { errors: r.errors, warnings: [] }; };

beforeEach(() => { process.env.CONCEPT_CARDS_DIR = mkdtempSync(join(tmpdir(), "cc-")); });

describe("a card needs a drawing the learner can work", () => {
  it("refuses every mix of only words and quizzes, and says what to draw with", () => {
    const { steps, order, predict, matrix, compare, guess, code } = WORDS;
    for (const middle of [{ predict, steps }, { order, matrix }, { matrix, predict }, { guess, steps }, { compare, predict }, { code, order, predict }]) {
      const { errors } = result(withMiddle(middle));
      expect(errors, Object.keys(middle).join()).toHaveLength(1);
      expect(errors[0]).toMatch(/^spec: expected a drawing the learner can work, found only .*; fix: draw the idea with Split\|Flow\|/);
    }
  });

  it("refuses a drawing the learner can only look at, and names what to add", () => {
    expect(result(withMiddle({ steps: WORDS.steps, flow: flow() })).errors).toEqual(["flow (Flow): the learner can only look at this drawing; fix: add model"]);
    const scene = { type: "Scene", props: { title: "A dot", shapes: [{ kind: "circle", x: "50", y: "30", r: "5" }] } };
    expect(result(withMiddle({ steps: WORDS.steps, scene })).errors).toEqual(["scene (Scene): the learner can only look at this drawing; fix: add param"]);
  });

  it("accepts each way to work a drawing", () => {
    const param = { label: "Years", min: 0, max: 10, step: 1, initial: 2 };
    const parts = [{ label: "Kept", expr: "x + 1", role: "kept" }, { label: "Passed on", expr: "9", role: "through" }];
    for (const [how, beat] of Object.entries({
      flip: flow(belief),
      drag: { type: "Split", props: { title: "Shares", parts, param } },
      tap: { type: "Split", props: { title: "Shares", parts, ask: { question: "Which part stays?", answer: 0, wrong: "That part leaves." } } },
      move: { type: "Scene", props: { title: "A dot", param, shapes: [{ kind: "circle", x: "x * 10", y: "30", r: "5" }] } },
      step: { type: "Trace", props: { title: "Run it", code: "a = 1\nb = a", steps: [{ line: 1, vars: [] }, { line: 2, vars: [] }] } },
      scrub: { type: "Scrubber", props: { title: "Wait", param, rows: [{ label: "Seconds", expr: "2 ^ x" }] } },
    })) expect(result(withMiddle({ steps: WORDS.steps, beat })), how).toEqual({ errors: [], warnings: [] });
  });

  it("only warns about a still drawing beside one that can be worked", () => {
    const r = result(withMiddle({ first: flow(), second: flow(belief) }));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual(["first (Flow): the learner can only look at this drawing; fix: add model"]);
  });

  it("leaves a misspelled beat to its own error: it may be the drawing", () => {
    const { errors } = result(withMiddle({ steps: WORDS.steps, flow: { ...flow(belief), type: "Flwo" } }));
    expect(errors.join("\n")).toMatch(/flow \(Flwo\)\.type/);
    expect(errors.join("\n")).not.toMatch(/drawing the learner can work/);
  });

  it("refuses a slider that can't move, or that changes nothing, as the drawing to work", () => {
    const param = { label: "Position", min: 0, max: 1, step: 1, initial: 0 };
    const beat = (type: string, param: object, x: string) => ({
      Scene: { type, props: { title: "A dot", param, shapes: [{ kind: "circle", x: `30 + ${x}`, y: "30", r: "5" }] } },
      Scrubber: { type, props: { title: "Wait", param, rows: [{ label: "Seconds", expr: x }] } },
      Split: { type, props: { title: "Shares", param, parts: [{ label: "Kept", expr: `${x} + 1`, role: "kept" }, { label: "Passed on", expr: "9", role: "through" }] } },
      Plot: { type, props: { title: "Growth", x: { label: "Years", min: 0, max: 5 }, param, lines: [{ label: "Total", expr: x === "x" ? "x + k" : "x" }] } },
    })[type]!;
    for (const type of ["Scene", "Scrubber", "Split", "Plot"]) {
      expect(result(withMiddle({ drawing: beat(type, param, "x") })).errors, type).toEqual([]);
      expect(result(withMiddle({ drawing: beat(type, { ...param, step: 2 }, "x") })).errors.join(), type).toMatch(/param has one position.*fix/);
      expect(result(withMiddle({ drawing: beat(type, param, "3") })).errors.join(), type).toMatch(/moving the slider changes nothing.*fix/);
    }
  });

  it("judges a slider only by the positions it can stop on", () => {
    // 0 and 2 draw the same dot; only 3, off the step grid, would move it.
    const scene = { type: "Scene", props: { title: "A dot", param: { label: "Position", min: 0, max: 3, step: 2, initial: 0 }, shapes: [{ kind: "circle", x: "30 + x * (x - 2)", y: "30", r: "5" }] } };
    expect(result(withMiddle({ scene })).errors.join()).toMatch(/moving the slider changes nothing/);
  });

  it("reports on a card whose slider sits on a beat that takes none, instead of crashing", () => {
    const c = example();
    for (const el of Object.values<any>(c.spec.elements)) if (!["Split", "Scrubber"].includes(el.type)) el.props.param = { min: 0, max: 1, step: 1, initial: 0 };
    expect(() => parseCard(c)).not.toThrow();
  });

  it("still reads a stored card written before the rule, so its schedule holds", () => {
    const old = withMiddle({ predict: WORDS.predict, steps: WORDS.steps });
    const dir = join(process.env.CONCEPT_CARDS_DIR!, "cards");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${old.id}.json`), JSON.stringify(old));
    const deck = loadCards();
    expect(deck.cards.map((c) => c.id)).toEqual([old.id]);
    expect(deck.invalid).toEqual([]);
  });
});

describe("a tutoring session draws its questions", () => {
  const T = "Queues";
  const ask = (p: object) => {
    const r = cards("tutor", "ask", "--topic", T, "--wait", "0", JSON.stringify(p));
    expect(r.status, r.stderr).toBe(75);
    expect(cards("tutor", "answer", "--topic", T, "an answer").status).toBe(0);
    return r.stderr;
  };
  it("warns from the third question in a row with no picture, and stops once one has a picture", () => {
    cards("tutor", "start", JSON.stringify({ topic: T, skills: [{ id: "order", label: "Order" }] }));
    expect(ask({ question: "Why?" })).not.toMatch(/picture/);
    expect(ask({ question: "Why?" })).not.toMatch(/picture/);
    expect(ask({ question: "Why?" })).toMatch(/⚠ picture: 3 new questions in a row .*"show".*not its answer.*cards guide tutor/);
    expect(ask({ question: "Why?" })).toMatch(/picture: 4 new questions/);
    expect(ask({ question: "Why?", show: flow() })).not.toMatch(/picture/);
    expect(ask({ question: "Why?" })).not.toMatch(/picture/);
  }, SLOW);

  it("prints picture examples that work as a turn's show", () => {
    const blocks = [...readFileSync(here("../guide/tutor.md"), "utf8").matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!));
    expect(blocks.length).toBeGreaterThan(2);
    for (const b of blocks) {
      expect(SHOWABLE).toContain(b.type);
      expect(beatErrors(b.type, b.props), b.type).toEqual([]);
    }
    // Only the turn after an answer may flip to what happens; the pictures a question opens with must not.
    expect(blocks.filter((b) => b.props.model)).toHaveLength(1);
  });
});

it("names every example card in cards prompt", () => {
  const out = cards("prompt").stdout;
  for (const f of readdirSync(here("../examples"))) expect(out).toContain(f);
}, SLOW);

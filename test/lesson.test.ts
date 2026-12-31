// From a live session (2026-12-30): a lesson went to chat, givens and loops told what happened before the learner
// could predict it, and a closed-book quiz followed a list he had seen one turn earlier.
import { beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coach } from "../src/coach.ts";
import { append, forPane, loadEvents, slug, state, type Prompt } from "../src/session.ts";
import { facts, frameDoc } from "../app/frame.tsx";
import { reveals } from "../app/Tutor.tsx";

const T = "Systems", s = slug(T);
const SLOW = 60_000;
const now = () => state(loadEvents(s));
const loop = { type: "Loop", props: { title: "Push", nodes: [{ id: "a", label: "Opens fall" }, { id: "b", label: "Daily push" }], edges: [{ from: "a", to: "b", label: "send more" }, { from: "b", to: "a", label: "annoys people" }] } };
const flow = { type: "Flow", props: { title: "Push", nodes: [{ id: "a", label: "App" }, { id: "b", label: "User" }], edges: [{ from: "a", to: "b", value: 1, label: "push" }] } };
const lesson = { kind: "learn", question: "A fix that arrives late", show: flow, beats: [{ label: "One", body: "It starts." }, { label: "Two", body: "It lands." }] };
const sim = () => { const p = JSON.parse(readFileSync(join(__dirname, "../examples/delays-make-stocks-swing.json"), "utf8")).spec.elements.sim.props; delete p.steps; return { type: "Interactive", props: p }; };
const ask = (prompt: any, turn = "turn-0001") => append(s, { type: "ask", turn, prompt });
const answer = (a: any, turn = "turn-0001") => append(s, { type: "answer", turn, answer: a, via: "pane" });

beforeEach(() => {
  process.env.CONCEPT_CARDS_DIR = mkdtempSync(join(tmpdir(), "cc-"));
  append(s, { type: "start", topic: T, target: 4, skills: [{ id: "delay", label: "Delay" }] });
});

describe("a lesson", () => {
  it("is done once every step is open, and takes nothing else", () => {
    ask(lesson);
    expect(() => answer({ text: "ok" })).toThrow(/all 2 steps/);
    expect(() => answer({ seen: 1 })).toThrow(/all 2 steps/);
    answer({ seen: 2 });
    expect(now().open).toBeNull();
    ask({ kind: "text", question: "Why?" }, "turn-0002");
    expect(() => answer({ text: "a", seen: 2 }, "turn-0002")).toThrow(/no seen/);
  });

  it("needs a drawing, hides nothing, and keeps an Interactive whole across its steps", () => {
    expect(() => ask({ ...lesson, show: undefined })).toThrow(/needs a drawing/);
    expect(() => ask({ ...lesson, reveal: { text: "x" } })).toThrow(/hides nothing/);
    expect(() => ask({ ...lesson, beats: [{ ...lesson.beats[0], show: sim() }, lesson.beats[1]] })).toThrow(/beats\.0\.show: put an Interactive/);
    expect(() => ask({ ...lesson, beats: [{ ...lesson.beats[0], show: { type: "Flow", props: {} } }, lesson.beats[1]] })).toThrow(/beats\.0\.show: /);
    ask({ ...lesson, show: sim() });
  });

  it("stays apart from a question: steps that explain can't sit above an answer box", () => {
    const taught = sim();
    taught.props.steps = [{ label: "a", body: "b" }, { label: "c", body: "d" }];
    expect(() => ask({ kind: "text", question: "Why?", show: taught })).toThrow(/make this turn a "learn"/);
    ask({ kind: "text", question: "Why?", reveal: { show: taught } });
  });
});

describe("a reveal", () => {
  const p = { kind: "text", question: "What breaks by month 2?", show: flow, reveal: { text: "People switch it off.", show: loop } };
  const release = () => append(s, { type: "reveal", turn: "turn-0001" });
  const seen = () => /switch it off|annoys people/.test(JSON.stringify(forPane(now())));
  it("stays out of the page after an answer too, until the tutor releases it", () => {
    ask(p);
    expect(seen()).toBe(false);
    expect(release).toThrow(/haven't answered/);
    answer({ text: "nothing, it works" }); // wrong, and still his to find
    expect(seen()).toBe(false);
    expect(now().turns[0]!.prompt.reveal?.text).toBe("People switch it off."); // the tutor still sees it
    release();
    expect(forPane(now()).turns[0]).toMatchObject({ revealed: true, prompt: { reveal: { show: { type: "Loop" } } } });
    expect(release).toThrow(/already revealed/);
  });
  it("shows on the probe it was released on, then behind a link on the next question, however far back it was held", () => {
    const step = (id: string) => { ask({ kind: "text", question: "Why?" }, id); answer({ text: "hm" }, id); };
    const shown = () => { const st = forPane(now()); const r = reveals(st, st.open ?? st.turns.at(-1)!); return r && [r.turn.turn, r.turn.prompt.reveal?.text, r.full]; };
    ask(p); answer({ text: "nothing" });
    step("turn-0002"); step("turn-0003");
    expect(shown()).toBeNull();
    release();
    expect(shown()).toEqual(["turn-0001", "People switch it off.", true]);
    ask({ kind: "text", question: "Next?" }, "turn-0004");
    expect(shown()).toEqual(["turn-0001", "People switch it off.", false]);
    answer({ text: "ok" }, "turn-0004");
    ask({ kind: "text", question: "Next?" }, "turn-0005");
    expect(shown()).toBeNull();
  });
  it("stays on screen when the probe it was released on is withdrawn, and goes with its own turn", () => {
    ask(p); answer({ text: "nothing" });
    ask({ kind: "text", question: "Why?" }, "turn-0002");
    release();
    append(s, { type: "withdraw", turn: "turn-0002" });
    expect(reveals(now(), now().turns.at(-1)!)).toMatchObject({ full: true });
    append(s, { type: "withdraw", turn: "turn-0001" });
    expect(now().released).toBeNull();
  });
  it("is checked like any picture, before it is stored", () => {
    expect(() => ask({ ...p, reveal: {} })).toThrow(/show, text or both/);
    expect(() => ask({ ...p, reveal: { show: { type: "Loop", props: {} } } })).toThrow(/reveal\.show: Loop/);
  });
});

describe("a level", () => {
  const set = (level: number, extra: object = {}) => append(s, { type: "level", skill: "delay", level, evidence: "said why", ...extra });
  const turn = (n: number, via: "pane" | "terminal" = "pane") => {
    const id = `turn-100${n}`;
    ask({ kind: "text", question: "Why?", skill: "delay" }, id);
    append(s, { type: "answer", turn: id, answer: { text: "a" }, via });
  };
  it("rises after the diagnostic only on two answers in the pane", async () => {
    set(1);
    const wait = () => new Promise((r) => setTimeout(r, 5)); // the log orders by time
    await wait();
    expect(() => set(2)).toThrow(/there are none/);
    turn(1); turn(2, "terminal");
    expect(() => set(2)).toThrow(/there is one/);
    turn(3);
    set(2);
    await wait();
    expect(() => set(3)).toThrow(/there are none/); // the same two answers don't count twice
    set(1); // falling needs no proof
    set(2, { forced: "explained it on a call" });
    expect(now().skills[0]!.level).toBe(2);
  });
});

describe("what the learner tried", () => {
  it("comes back with the answer, once and flat", () => {
    ask({ kind: "text", question: "Why?", show: sim() });
    const explored = { moves: [{ control: "Shipping time", value: "2", at: 6 }], state: { "lowest shelf": 52, "counts the road": false } };
    answer({ text: "the wait", explored });
    const out = JSON.parse(spawnSync(join(__dirname, "../bin/cards"), ["tutor", "wait", "--topic", T], { env: process.env, encoding: "utf8" }).stdout);
    expect(out).toMatchObject({ text: "the wait", explored, answer: { text: "the wait" } });
    expect(out.answer.explored).toBeUndefined();
  }, SLOW);

  it("is cut to size, whatever a drawing sends", () => {
    expect(facts({ a: 1, b: true, c: { deep: 1 }, d: "x".repeat(200), e: NaN })).toEqual({ a: 1, b: true, c: "[object Object]", d: "x".repeat(80), e: "NaN" });
    expect(Object.keys(facts(Object.fromEntries(Array.from({ length: 50 }, (_, i) => [i, i]))))).toHaveLength(12);
    expect([facts(null), facts("text"), facts([1])]).toEqual([{}, {}, {}]);
    ask({ kind: "text", question: "Why?" });
    expect(() => answer({ text: "a", explored: { moves: Array.from({ length: 41 }, () => ({ control: "c", value: "v", at: 1 })) } })).toThrow(/at most 40/);
  });

  it("parses as a script inside the frame", () => {
    const code = frameDoc("", {}).match(/<script>([\s\S]*?)<\/script>/)![1]!;
    expect(() => new Function(code)).not.toThrow();
    expect(code).toContain("\\s+");
  });
});

describe("the screen before a question goes up", () => {
  const terms = ["Fixes that fail", "Shifting the burden", "Balancing loop", "Reinforcing loop", "Overshoot"].map((term) => ({ term, plain: "p", example: "e" }));
  const st = (over: object = {}) => ({ givens: [], turns: [], terms, skills: [{ id: "delay", label: "Delay", level: 3, history: [{ level: 3, evidence: "e", at: "" }] }], ...over }) as never;
  const q = (question: string, over: object = {}) => ({ kind: "text", question, ...over }) as Prompt;
  const flags = (p: Prompt, over?: object) => coach(p, st(over)).map((x) => x.split(":")[0]);

  it.each([
    ["Is this Fixes that fail or Shifting the burden, and what proves it?"],
    ["Is this loop balancing or reinforcing, and what single change turns it in the opposite direction?"],
    ["Is that annual audit a balancing or reinforcing loop, and why does a 12-month delay weaken it?"],
    ["Match Moves A, B, and C to Meadows' ladder, and say which single move changes behavior most."],
  ])("refuses a label quiz: %s", (question) => expect(flags(q(question))).toEqual(["question"]));

  it.each([
    ["Is it going to overshoot or settle, and why?"],
    ["Is this shelf going to run out or overflow first?"],
    ["Why will adding an AI screener likely worsen this system, and what change fixes the root loop?"],
    ["Inflow drops from 60 to 40/day while closes stay 30/day. What happens to open tickets, and why?"],
    ["Which change shifts behavior more, Change A or B, and why?"],
    ["Which category of customers leaves first, and why?"],
  ])("lets a question about consequences through: %s", (question) => expect(flags(q(question))).toEqual([]));

  it("refuses options that are only the terms themselves", () => {
    expect(flags({ kind: "choice", question: "What do you see here?", options: ["Fixes that fail", "Shifting the burden"] } as Prompt)).toEqual(["question"]);
    expect(flags({ kind: "choice", question: "What happens next?", options: ["Fixes that fail to land pile up", "The queue drains"] } as Prompt)).toEqual([]);
  });

  it("refuses givens and a lead that tell what happens, by label, by date and by wording", () => {
    const p = q("Predict month 2. What happens to daily opens?", { reveal: { text: "Users disable all notifications and churn rises." } });
    expect(flags(p, { givens: [{ label: "Month 2 result", value: "x" }] })).toEqual(["givens"]);
    expect(flags(p, { givens: [{ label: "Month 2", value: "Bad news" }] })).toEqual(["givens"]);
    expect(flags(p, { givens: [{ label: "Note", value: "Users disable notifications; churn rises" }] })).toEqual(["givens"]);
    expect(flags({ ...p, lead: "Good. Soon users disable notifications and churn rises." } as Prompt)).toEqual(["lead"]);
    expect(flags(q("How would you test this drug?"), { givens: [{ label: "Side effects", value: "Mild headache" }] })).toEqual([]); // a fact, not the answer
    expect(flags({ ...p, lead: "Right about week 1." } as Prompt, { givens: [{ label: "Week 1", value: "Daily opens are up 25%" }] })).toEqual([]);
  });

  it("refuses a loop drawn too early, and allows it once the mechanism is known", () => {
    const p = q("What would you change?", { skill: "delay", show: loop });
    expect(flags(p)).toEqual(["picture"]);
    expect(flags(p, { turns: [{ prompt: { kind: "text", skill: "delay" }, answer: {}, revealed: true }] })).toEqual([]);
  });

  it("asks for a lesson at 0 or 1, and for a gap before asking from memory at any level", () => {
    const low = { skills: [{ id: "delay", label: "Delay", level: 1, history: [{}] }] };
    expect(flags(q("Why?", { skill: "delay" }), low)).toEqual(["level"]);
    expect(flags(q("Why?", { skill: "delay" }), { skills: [{ id: "delay", label: "Delay", level: 0, history: [] }] })).toEqual([]); // the diagnostic itself
    const taught = { prompt: { ...lesson, skill: "delay" }, answer: {} };
    const steps = { prompt: { kind: "text", skill: "delay", show: { type: "Steps" } }, answer: {} };
    expect(flags(q("Why?", { skill: "delay", show: flow }), { ...low, turns: [taught] })).toEqual([]);
    expect(flags(q("Why?", { skill: "delay" }), { ...low, turns: [taught] })).toEqual(["timing"]);
    expect(flags(q("Why?", { skill: "delay" }), { turns: [steps] })).toEqual(["timing"]);
    expect(flags(q("Why?", { skill: "delay" }), { turns: [steps, { prompt: { kind: "text", skill: "other" }, answer: {} }] })).toEqual([]);
  });

  it("stops the question before it reaches the log, and lets a stated reason past", () => {
    const cards = (...a: string[]) => spawnSync(join(__dirname, "../bin/cards"), a, { env: process.env, encoding: "utf8" });
    const bad = JSON.stringify({ question: "Match A and B to the ladder." });
    const no = cards("tutor", "ask", "--topic", T, "--wait", "0", bad);
    expect([no.status, no.stderr]).toEqual([2, expect.stringMatching(/asks for a label[\s\S]*Nothing was shown/)]);
    expect(now().turns).toEqual([]);
    expect(cards("tutor", "ask", "--topic", T, "--wait", "0", "--force", "the ladder is on screen", bad).status).toBe(75);
    expect(loadEvents(s).at(-1)).toMatchObject({ type: "ask", forced: "the ladder is on screen" });
    expect(cards("tutor", "amend", "--topic", T, JSON.stringify({ question: "Sort A and B by rung." })).status).toBe(2);
    expect(now().open?.prompt.question).toBe("Match A and B to the ladder.");
  }, SLOW);
});

it("tells a tutor how long a refused given is", () => {
  expect(() => append(s, { type: "givens", items: [{ label: "a", value: "b" }, { label: "c", value: "x".repeat(80) }] })).toThrow("items.1.value: expected at most 72 characters, found 80; fix: shorten it");
});

it("runs the guide's lesson and prediction as written", () => {
  const guide = readFileSync(join(__dirname, "../guide/tutor.md"), "utf8").split("## Teach first, then ask")[1]!.split("\n## ")[0]!;
  const calls = [...guide.matchAll(/cards tutor (ask|givens) --topic "Systems" '([\s\S]*?)'\n/g)].map((m) => [m[1]!, JSON.parse(m[2]!)] as const);
  expect(calls.map(([c]) => c)).toEqual(["ask", "givens", "ask"]);
  append(s, { type: "start", topic: T, target: 4, skills: [{ id: "delays", label: "Delays" }] });
  ask(calls[0]![1]);
  answer({ seen: 3 });
  append(s, { type: "givens", items: calls[1]![1] });
  const p = { kind: "text", ...calls[2]![1] };
  expect(coach(p, now())).toEqual([]);
  ask(p, "turn-0002");
});

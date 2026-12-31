// The tutor's way out of a bad question (2026-12-30): two flawed turns were closed with a made-up learner answer,
// which then showed as "You said" and in Earlier questions.
import { beforeEach, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { append, flagged, loadEvents, slug, state, waitFor } from "../src/session.ts";
import { hints, picture } from "../app/Tutor.tsx";
import { serve } from "../src/server.ts";
import { repeatedGivens, undrawn } from "../src/pictures.ts";
import type { Prompt } from "../src/session.ts";

const T = "Stocks";
const s = slug(T);
const SLOW = 60_000;
const now = () => state(loadEvents(s));
const ask = (turn: string, prompt: any = { kind: "text", question: "Why?" }) => append(s, { type: "ask", turn, prompt });
const answer = (turn: string, a: any, rev?: number) => append(s, { type: "answer", turn, answer: a, via: "pane", ...(rev === undefined ? {} : { rev }) });
const amend = (turn: string, prompt: any) => append(s, { type: "amend", turn, prompt });
const cards = (...a: string[]) => spawnSync(join(__dirname, "../bin/cards"), a, { env: process.env, encoding: "utf8" });

beforeEach(() => {
  process.env.CONCEPT_CARDS_DIR = mkdtempSync(join(tmpdir(), "cc-"));
  append(s, { type: "start", topic: T, target: 4, skills: [{ id: "delay", label: "Delay" }] });
});

describe("amend", () => {
  it("changes the open question in place, keeping its turn and notes", () => {
    ask("turn-0001");
    append(s, { type: "note", turn: "turn-0001", text: "Think of a bathtub." });
    amend("turn-0001", { kind: "text", question: "Why does it overshoot?" });
    expect(now().open).toMatchObject({ turn: "turn-0001", rev: 1, prompt: { question: "Why does it overshoot?" }, notes: [{ text: "Think of a bathtub." }] });
    expect(now().turns).toHaveLength(1);
  });

  it("holds an amended question to the rules of a new one, and never rewrites an answered one", () => {
    ask("turn-0001");
    expect(() => amend("turn-0001", { kind: "text", question: "q", skill: "nope" })).toThrow(/no subskill/);
    expect(() => amend("turn-0001", { kind: "text", question: "q", show: { type: "Flow", props: {} } })).toThrow(/show: Flow/);
    expect(() => amend("turn-0009", { kind: "text", question: "q" })).toThrow(/no turn/);
    answer("turn-0001", { text: "a" });
    expect(() => amend("turn-0001", { kind: "text", question: "q" })).toThrow(/already answered/);
  });

  it("refuses an answer written for the old wording, so a pick can't land on another option", () => {
    ask("turn-0001", { kind: "choice", question: "Which?", options: ["up", "down"] });
    amend("turn-0001", { kind: "choice", question: "Which?", options: ["down", "up"] });
    expect(() => answer("turn-0001", { option: 0 }, 0)).toThrow(/just changed/);
    answer("turn-0001", { option: 0 }, 1);
    expect(now().turns[0]!.answer).toEqual({ option: 0 });
  });
});

it("starts a drawing over when an amend changes it, so a Trace on step 4 can't point past a shorter one", () => {
  const trace = (steps: number) => ({ type: "Trace" as const, props: { title: "t", code: "a = 1", steps: Array.from({ length: steps }, () => ({ line: 1, vars: [] })) } });
  const key = (question: string, steps: number) => picture({ turn: "turn-0001", prompt: { kind: "text", question, show: trace(steps) } })!.key;
  expect(key("Why?", 3)).not.toBe(key("Why?", 5));
  expect(key("Why?", 5)).toBe(key("Why does it?", 5));
});

describe("withdraw", () => {
  it("takes the open question out of every list the pane reads", () => {
    ask("turn-0001"); answer("turn-0001", { text: "a real answer" });
    ask("turn-0002");
    append(s, { type: "withdraw", turn: "turn-0002" });
    expect(now()).toMatchObject({ open: null, withdrawn: ["turn-0002"] });
    expect(now().turns.map((t) => t.turn)).toEqual(["turn-0001"]);
    expect(() => answer("turn-0002", { text: "late" })).toThrow(/was withdrawn/);
    expect(() => append(s, { type: "withdraw", turn: "turn-0002" })).toThrow(/was withdrawn/);
    ask("turn-0003");
    expect(now().open?.turn).toBe("turn-0003");
  });

  it("removes an answered turn, such as one closed with a made-up answer", () => {
    ask("turn-0001"); answer("turn-0001", { text: "[coach note] Withdrawn" });
    append(s, { type: "withdraw", turn: "turn-0001" });
    expect(now().turns).toEqual([]);
  });

  it("ends a wait on that question at once", async () => {
    ask("turn-0001");
    setTimeout(() => append(s, { type: "withdraw", turn: "turn-0001" }), 30);
    await expect(waitFor(s, "turn-0001", 5000, 10)).rejects.toThrow(/was withdrawn/);
  });

  it("answers a pane that sends too late with a conflict, not a crash", async () => {
    ask("turn-0001");
    append(s, { type: "amend", turn: "turn-0001", prompt: { kind: "text", question: "New words?" } });
    const server = serve(0);
    await new Promise((ok) => server.once("listening", ok));
    const post = (body: unknown) => fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/tutor/${s}/answer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      const old = await post({ turn: "turn-0001", answer: { text: "a" }, rev: 0 });
      expect([old.status, (await old.json()).error]).toEqual([409, expect.stringMatching(/just changed/)]);
      expect((await post({ turn: "turn-0001", answer: { text: "a" }, rev: 1 })).status).toBe(200);
    } finally { server.close(); }
  });
});

it("says a question was withdrawn when the wait starts late, and never hands over the answer before it", () => {
  ask("turn-0001"); answer("turn-0001", { text: "an old answer" });
  ask("turn-0002");
  append(s, { type: "withdraw", turn: "turn-0002" });
  const out = cards("tutor", "wait", "--topic", T);
  expect([out.status, out.stdout]).toEqual([1, ""]);
  expect(out.stderr).toMatch(/was withdrawn/);
}, SLOW);

it("amends and withdraws from the command line while a wait is running", async () => {
  expect(cards("tutor", "ask", "--topic", T, "--wait", "0", '{"question":"Why?","lead":"Close."}').status).toBe(75);
  expect(cards("tutor", "amend", "--topic", T, "{}").status).toBe(2);
  const out = cards("tutor", "amend", "--topic", T, '{"question":"Why does it overshoot?","lead":null}');
  expect(out.status, out.stderr).toBe(0);
  expect(now().open?.prompt).toEqual({ kind: "text", question: "Why does it overshoot?" });
  const wait = spawn(join(__dirname, "../bin/cards"), ["tutor", "wait", "--topic", T, "--wait", "40"], { env: process.env });
  let err = "";
  wait.stderr.on("data", (d) => { err += d; });
  const ended = new Promise<number | null>((ok) => wait.once("close", ok));
  expect(cards("tutor", "withdraw", "--topic", T).status).toBe(0);
  expect(await ended).toBe(1);
  expect(err).toMatch(/was withdrawn/);
  expect(cards("tutor", "withdraw", "--topic", T).stderr).toMatch(/no question is open/);
  expect(cards("tutor", "amend", "--topic", T, '{"qestion":"x"}').stderr).toMatch(/no question field "qestion"/);
}, SLOW);

describe("picture warnings", () => {
  const q = (question: string, extra: object = {}): Prompt => ({ kind: "text", question, ...extra }) as Prompt;
  const flow = { show: { type: "Flow" as const, props: {} } };
  const long = "A team doubles its hiring after a spike and new hires take three months, so what happens to the backlog first?";

  it("counts new questions without a picture, and lets quick follow-ups on one subskill pass", () => {
    const on = { skill: "delay" };
    expect(undrawn([q(long, on), q("Why that one?", on)], q("And then?", on))).toBe(0);
    expect(undrawn([q(long, on), q("Why that one?", on), q(long, on)], q(long, on))).toBe(3);
    expect(undrawn([q(long, { ...on, ...flow }), q("Why that one?", on), q(long, on)], q(long, on))).toBe(2);
    expect(undrawn([q(long), q(long)], q(long))).toBe(3);
    expect(undrawn([q(long), q(long, flow)], q(long))).toBe(1);
    expect(undrawn([q(long), q(long)], q(long, flow))).toBe(0);
  });

  it("spots a Compare that only says the givens again", () => {
    const compare = (rows: object[]) => q("Which survives?", { show: { type: "Compare", props: { title: "t", a: { label: "A" }, b: { label: "B" }, rows } } });
    const givens = [{ label: "Eng outflow", value: "2 features a week" }, { label: "Team A buffer", value: "2 weeks" }, { label: "Team B buffer", value: "6 months" }];
    expect(repeatedGivens(compare([{ label: "Buffer", a: "2 weeks", b: "6 months" }, { label: "Outflow", a: "2 features a week", b: "2 features a week" }]), givens)).toEqual(["Eng outflow", "Team A buffer", "Team B buffer"]);
    expect(repeatedGivens(compare([{ label: "After a pause", a: "Idle", b: "Busy" }, { label: "Buffer", a: "2 weeks", b: "6 months" }, { label: "Old work", a: "None", b: "Most of it" }]), givens)).toEqual([]);
    expect(repeatedGivens(compare([{ label: "Buffer", a: "12 weeks", b: "16 months" }, { label: "x", a: "a", b: "b" }]), givens)).toEqual([]);
  });
});

describe("ways out of a question (2026-12-31)", () => {
  const level = (n: number) => append(s, { type: "level", skill: "delay", level: n, evidence: "e" });
  const q = { kind: "text", question: "Why?", skill: "delay" };

  it("closes a question on Just tell me, takes the telling under it, and counts it for no level", async () => {
    level(1);
    await new Promise((r) => setTimeout(r, 5));
    for (const id of ["turn-0001", "turn-0002"]) {
      ask(id, q);
      expect(() => answer(id, { told: true, text: "my draft" })).toThrow(/send it alone/);
      answer(id, { told: true });
    }
    expect(() => level(2)).toThrow(/there are none/);
    append(s, { type: "note", turn: "turn-0002", text: "The truck is still on the road." });
    expect(now().turns[1]!.notes).toHaveLength(1);
    ask("turn-0003", q); answer("turn-0003", { text: "a" });
    expect(() => append(s, { type: "note", turn: "turn-0003", text: "x" })).toThrow(/no question is open/);
  });

  it("doesn't pass off an earlier hint as the telling", async () => {
    const wait = () => new Promise((ok) => setTimeout(ok, 5));
    ask("turn-0001", q);
    append(s, { type: "note", turn: "turn-0001", text: "Think of a bathtub." });
    await wait();
    answer("turn-0001", { told: true });
    const said = () => { const h = hints(now().turns[0]!); return [h.before, h.telling].map((x) => x.map((n) => n.text)); };
    expect(said()).toEqual([["Think of a bathtub."], []]);
    await wait();
    append(s, { type: "note", turn: "turn-0001", text: "Five orders were on the road." });
    expect(said()).toEqual([["Think of a bathtub."], ["Five orders were on the road."]]);
  });

  it("flags a wording once, keeps the question open, and clears when the tutor amends it", () => {
    ask("turn-0001", q);
    const flag = (rev: number) => append(s, { type: "flag", turn: "turn-0001", rev });
    flag(0);
    expect(() => flag(0)).toThrow(/already flagged/);
    expect(flagged(now().open!)).toBe(true);
    amend("turn-0001", { ...q, question: "Why does it swing?" });
    expect(flagged(now().open!)).toBe(false);
    expect(() => flag(0)).toThrow(/just changed/);
    flag(1);
    answer("turn-0001", { text: "a" });
    expect(() => flag(1)).toThrow(/already answered/);
  });

  it("wakes a waiting tutor once for a flag from the pane, and hands over Just tell me as the answer", async () => {
    ask("turn-0001", q);
    const server = serve(0);
    await new Promise((ok) => server.once("listening", ok));
    const post = (path: string, body: unknown) => fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/tutor/${s}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.status);
    try {
      expect(await post("flag", { turn: "turn-0001", rev: 0 })).toBe(200);
      const woke = cards("tutor", "wait", "--topic", T, "--wait", "20");
      expect(woke.status).toBe(76);
      expect(JSON.parse(woke.stdout)).toMatchObject({ open: true, flagged: true, asked: [] });
      expect(woke.stderr).toMatch(/amend/);
      expect(cards("tutor", "wait", "--topic", T, "--wait", "0").status).toBe(75);
      expect(await post("answer", { turn: "turn-0001", answer: { told: true }, rev: 0 })).toBe(200);
      const told = cards("tutor", "wait", "--topic", T);
      expect(JSON.parse(told.stdout)).toMatchObject({ told: true });
      expect(told.stderr).toMatch(/isn't evidence/);
      expect(cards("tutor", "note", "--topic", T, "It is still on the road.").status).toBe(0);
    } finally { server.close(); }
  }, SLOW);
});

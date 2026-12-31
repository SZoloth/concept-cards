import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { parseCard, beatErrors } from "../src/card.ts";

// What an agent driving `cards` sees: streams, exit codes, and every card error in one pass.
const here = (p: string) => join(__dirname, p);
const load = (p: string) => JSON.parse(readFileSync(here(p), "utf8"));
const example = () => load("../examples/compound-growth-multiplies.json");
const errorsOf = (c: unknown) => { const r = parseCard(c); return r.ok ? [] : r.errors; };
const cards = (...args: string[]) => spawnSync(here("../bin/cards"), args, { env: process.env, encoding: "utf8" });
const SLOW = 60_000; // each call starts the CLI

beforeEach(() => { process.env.CONCEPT_CARDS_DIR = mkdtempSync(join(tmpdir(), "cc-")); });

describe("every error in one pass", () => {
  it("reports independent errors from every layer of the broken card, one line each", () => {
    const errors = errorsOf(load("fixtures/broken-card.json"));
    for (const want of [
      /^sources\.0\.url: .*http.*"file:\/\/\/tmp\/notes".*fix:/,
      /^split \(Splitt\)\.type: .*Split\|.*"Splitt".*fix:/,
      /^reframe \(Reframe\)\.statement: expected at most 130 characters, found \d+; fix:/,
      /^scrubber \(Scrubber\)\.param\.max: expected number, found "forty"; fix:/,
      /^check \(Choice\): option 2 names unknown misconception "nope"; fix: use one of/,
      /element "extra" is unreachable from root; fix:/,
      /^guess \(Guess\)\.reveal: "HRIS" looks like a domain term/,
    ]) expect(errors.filter((e) => want.test(e)), String(want)).toHaveLength(1);
    expect(errors).toHaveLength(7); // and nothing that only follows from those
    for (const e of errors) expect(e).not.toContain("\n");
  });

  it("still runs the cross-field rules when a text is over its cap", () => {
    const c = example();
    c.spec.elements.check.props.question = "word ".repeat(60);
    c.spec.elements.check.props.options[1].correct = true;
    const all = errorsOf(c).join("\n");
    expect(all).toMatch(/at most 200 characters/);
    expect(all).toMatch(/exactly one option must be correct, found 2/);
  });

  it("treats a name inherited from Object as unknown, not as a component or a beat", () => {
    for (const name of ["constructor", "toString", "__proto__"]) {
      const c = example(); c.spec.elements.split.type = name;
      expect(errorsOf(c).join("\n"), name).toContain(`found "${name}"`);
      const kids = example(); kids.spec.elements.card.children.splice(1, 0, name);
      expect(errorsOf(kids).join("\n"), name).toContain(name);
      expect(beatErrors(name, {})).toEqual([`unknown component "${name}"`]);
    }
  });

  it("does not lint keys the app never shows", () => {
    const c = example();
    c.scenario = { title: "A day", notes: "HRIS", steps: [{ time: "9:00", text: "You check the balance.", note: "AcmeHR" }, { text: "It grew.", aside: "FEIN" }] };
    expect(errorsOf(c)).toEqual([]);
    c.scenario.title = ""; // still linted, shown fields only, when the scenario itself is wrong
    expect(errorsOf(c).join("\n")).not.toMatch(/HRIS|AcmeHR|FEIN/);
  });

  it("names a retest by its place in the file, past a broken one", () => {
    const c = example(); c.retests[0] = null; c.retests[1].options[1].correct = true;
    c.retests[1].question = "What does the HRIS show?";
    const all = errorsOf(c).join("\n");
    expect(all).toMatch(/retests\.1: exactly one option must be correct/);
    expect(all).toMatch(/retests\.1\.question: "HRIS"/);
    expect(all).not.toMatch(/retests\.0: exactly/);
  });

  it("survives junk where objects belong", () => {
    for (const junk of [null, 3, [], {}, { spec: 1, terms: 2, retests: 3, misconceptions: 4 }, { spec: { root: "r", elements: { r: null, x: { type: "Flow", props: null, children: "x" } } }, retests: [null], terms: [null], misconceptions: [null], scenario: { steps: 1 }, sources: [null] }]) {
      expect(errorsOf(junk).length, JSON.stringify(junk)).toBeGreaterThan(0);
    }
  });
});

describe("the command line", () => {
  it("prints the agent guide it ships with, one topic at a time", () => {
    for (const [args, file] of [[["guide"], "guide"], [["guide", "detector"], "detector"], [["guide", "tutor"], "tutor"]] as const) {
      const r = cards(...args);
      expect([r.status, r.stderr], file).toEqual([0, ""]);
      expect(r.stdout, file).toBe(readFileSync(here(`../guide/${file}.md`), "utf8"));
    }
    expect(cards("guide", "").status).toBe(2);
    const bad = cards("guide", "tutr");
    expect([bad.status, bad.stdout]).toEqual([2, ""]);
    expect(bad.stderr).toMatch(/unknown guide "tutr".*detector, tutor/s);
    expect(JSON.parse(readFileSync(here("../package.json"), "utf8")).files).toContain("guide");
  }, SLOW);

  it("prints help on stdout and exits 0, without running the command", () => {
    for (const args of [["--help"], ["-h"], [], ["add", "--help"], ["open", "--help"], ["due", "-h"], ["tutor"], ["tutor", "ask", "--help"]]) {
      const r = cards(...args);
      expect([r.status, r.stderr], args.join(" ")).toEqual([0, ""]);
      expect(r.stdout).toMatch(/cards (<command>|tutor <command>)/);
    }
  }, SLOW);

  it("exits 2 and says how to fix a wrong call", () => {
    for (const [args, hint] of [
      [["vlidate"], /unknown command "vlidate".*validate.*--help/s],
      [["due", "--jsn"], /unknown flag --jsn.*--json.*--help/s],
      [["due", "--topic"], /--topic needs a value/],
      [["due", "--now", "soon"], /ISO/],
      [["add"], /usage: cards add/],
      [["retire"], /usage: cards retire/],
      [["tutor", "nope", "--topic", "T"], /cards tutor <command>/],
      [["tutor", "focus"], /--topic/],
    ] as const) {
      const r = cards(...args);
      expect([r.status, r.stdout], args.join(" ")).toEqual([2, ""]);
      expect(r.stderr).toMatch(hint);
    }
  }, SLOW);

  it("validate exits 1 on findings, 0 on a clean card, and --json parses", () => {
    expect(cards("validate", here("../examples/compound-growth-multiplies.json")).status).toBe(0);
    const bad = cards("validate", here("fixtures/broken-card.json"));
    expect(bad.status).toBe(1);
    expect(bad.stdout).toMatch(/\(broken-card\): 7 errors/);
    const json = cards("validate", here("fixtures/broken-card.json"), "--json");
    expect(json.status).toBe(1);
    expect(JSON.parse(json.stdout)).toMatchObject([{ id: "broken-card", ok: false }]);
    expect(JSON.parse(json.stdout)[0].errors).toHaveLength(7);
  }, SLOW);

  it("validate reads stdin like add does", () => {
    const r = spawnSync(here("../bin/cards"), ["validate", "-"], { env: process.env, encoding: "utf8", input: JSON.stringify(example()) });
    expect([r.status, r.stdout.split("\n")[0]]).toEqual([0, "✓ compound-growth-multiplies"]);
  }, SLOW);
});

// People followed the README with a clone older than the npm version, and every demo card was refused (2026-12-30).
it("loads every shipped example with cards add --examples, without a warning, as the README says", () => {
  const dir = mkdtempSync(join(tmpdir(), "cc-"));
  const r = spawnSync(here("../bin/cards"), ["add", "--examples"], { env: { ...process.env, CONCEPT_CARDS_DIR: dir }, encoding: "utf8" });
  expect([r.status, r.stderr]).toEqual([0, ""]);
  expect(r.stdout).not.toContain("⚠");
  expect(readdirSync(join(dir, "cards")).sort()).toEqual(readdirSync(here("../examples")).sort());
  expect(readFileSync(here("../README.md"), "utf8")).toMatch(/add --examples/);
}, 60_000);

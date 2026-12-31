import { describe, it, expect, beforeEach } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { loadMethods, type Method } from "../src/methods.ts";
import { parseCard } from "../src/card.ts";
import { appendReview, loadCards, writeCard } from "../src/store.ts";
import { ownBelief } from "../src/belief.ts";
import { inTopic, opensAsReview, splitTopic } from "../src/order.ts";
import { withMethod } from "../app/method.tsx";
import { serve, snapshot } from "../src/server.ts";

const cards = (...args: string[]) => spawnSync(join(__dirname, "../bin/cards"), args, { env: process.env, encoding: "utf8" });
const SLOW = 60_000;
const method = (id: string, extra = {}) => ({
  id, name: "Name two options", author: "A. Writer", source: { title: "On choosing", url: "https://example.com/choosing" },
  useWhen: "Use it when you have to choose.", steps: [{ label: "Options", body: "Name two ways." }, { label: "Compare", body: "Set them side by side." }],
  trap: "One option gives you nothing to compare.", quote: "Which looks best?", stepsAre: "paraphrase", appliesTo: ["choosing"], provenance: { fromPage: "Compare options.", ours: "The step names." }, ...extra,
});
const library = (text: string) => {
  const dir = join(process.env.CONCEPT_CARDS_DIR!, "methods");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "product.json"), text);
};

beforeEach(() => { process.env.CONCEPT_CARDS_DIR = mkdtempSync(join(tmpdir(), "cc-")); });

describe("the method library", () => {
  it("is empty without a folder, and reports a broken entry or file without losing the good ones", () => {
    expect(loadMethods()).toEqual({ methods: [], problems: [] });
    library(JSON.stringify([method("two-options"), { id: "half" }, method("two-options")]));
    const { methods, problems } = loadMethods();
    expect(methods.map((m) => m.id)).toEqual(["two-options"]);
    expect(problems.join("\n")).toMatch(/half: .*name[\s\S]*already taken/);
    library("[{");
    expect(loadMethods().problems.join()).toMatch(/product\.json: not valid JSON/);
  });
});

describe("a tutor question with a method", () => {
  const T = "Choosing";
  const ask = (p: object, ...more: string[]) => cards("tutor", "ask", "--topic", T, "--wait", "0", ...more, JSON.stringify(p));
  it("refuses an unknown id, logs only the id, and serves the whole method", async () => {
    library(JSON.stringify([method("two-options")]));
    cards("tutor", "start", JSON.stringify({ topic: T, skills: [{ id: "choose", label: "Choose" }] }));
    const bad = ask({ question: "Which first?", method: "nope" });
    expect([bad.status, bad.stderr]).toEqual([1, expect.stringMatching(/no method "nope".*cards methods.*two-options/)]);
    expect(ask({ question: "Which first?" }, "--method", "two-options").status).toBe(75);
    const server = serve(0);
    await once(server, "listening");
    try {
      const st = await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/tutor/choosing`)).json();
      expect(st.open.prompt.method).toBe("two-options");
      expect(st.open.method).toEqual(method("two-options"));
      expect(st.turns[0].method).toEqual(method("two-options"));
    } finally { server.close(); server.closeAllConnections(); }
    library("[]"); // a method that left the library: the question still shows
    expect(JSON.parse(cards("tutor", "state", "--topic", T, "--json").stdout).open.question).toBe("Which first?");
  }, SLOW);
});

const example = () => JSON.parse(readFileSync(join(__dirname, "../examples/compound-growth-multiplies.json"), "utf8"));
const lib = () => ({ methods: [method("two-options")], problems: [] });
const check = (c: unknown, strict = true) => { const r = parseCard(c, { strict, library: lib() }); return r.ok ? { errors: [], warnings: r.warnings } : { errors: r.errors, warnings: [] }; };

describe("a product-judgment card needs a method", () => {
  it("refuses a new card that doesn't say, a product card without a method, and an unknown id", () => {
    const { judgment: _, ...silent } = example();
    expect(check(silent).errors.join()).toMatch(/^judgment: missing.*"product".*"none"/);
    expect(check({ ...example(), judgment: "product" }).errors.join()).toMatch(/^method: a product-judgment card needs one.*cards methods/);
    expect(check({ ...example(), judgment: "product", method: "nope" }).errors.join()).toMatch(/^method: no method "nope".*two-options/);
    expect(check({ ...example(), judgment: "product", method: "two-options" }).errors).toEqual([]);
  });
  it("questions a none on a card labeled as product work", () => {
    expect(check({ ...example(), domain: "Product sense" }).warnings.join()).toMatch(/^judgment: "Product" suggests/);
  });
  it("still reads a stored card without one, and attaches a method without losing its history", () => {
    const { judgment: _, ...old } = example();
    library(JSON.stringify([method("two-options")]));
    const dir = join(process.env.CONCEPT_CARDS_DIR!, "cards");
    mkdirSync(dir);
    writeFileSync(join(dir, `${old.id}.json`), JSON.stringify(old));
    expect(loadCards().cards.map((c) => c.id)).toEqual([old.id]);
    expect(cards("methods", "--attach", "nope", old.id).status).toBe(1);
    expect(cards("methods", "--attach", "two-options", old.id, "ghost").stderr).toMatch(/no card "ghost".*Nothing was changed/);
    expect(cards("methods", "--attach", "two-options", old.id).stdout).toMatch(/^replaced/);
    expect(JSON.parse(readFileSync(join(dir, `${old.id}.json`), "utf8"))).toEqual({ ...old, judgment: "product", method: "two-options", spec: expect.anything() });
    expect(cards("methods", "--attach", "two-options", old.id).stdout).toMatch(/^unchanged/);
  }, SLOW);
  it("lists the library, and one method in full", () => {
    library(JSON.stringify([method("two-options"), { id: "half" }]));
    const all = cards("methods");
    expect(all.stdout).toMatch(/two-options {2}Name two options, A\. Writer\n {2}Use it when/);
    expect(all.stderr).toMatch(/half/);
    expect(cards("methods", "two-options").stdout).toMatch(/1\. Options: Name two ways\.[\s\S]*Trap:[\s\S]*https:\/\/example\.com[\s\S]*Ours/);
  }, SLOW);
  it("plays the method after the Claim and before anything that asks", () => {
    const card = example();
    const kids = withMethod(card, method("two-options") as Method).spec.elements.card!.children!;
    expect(kids.slice(0, 2)).toEqual(["claim", "@method"]);
    expect(kids.filter((k) => k !== "@method")).toEqual(card.spec.elements.card.children);
    expect(withMethod(card, undefined)).toBe(card);
  });
});

describe("wrong options that say the same thing", () => {
  const wrong = (c: any) => c.spec.elements.check.props.options.filter((o: any) => !o.correct);
  it("refuses two that name one misconception", () => {
    const c = example(); const [a, b] = wrong(c); b.misconception = a.misconception;
    expect(check(c).errors.join()).toMatch(/check \(Choice\): wrong options \d and \d both name/);
  });
  it("warns on near-copies, but not on options a number or a not tells apart", () => {
    const with2 = (x: string, y: string) => { const c = example(); const [a, b] = wrong(c); a.text = x; b.text = y; return check(c).warnings.filter((w) => /same thing/.test(w)); };
    expect(with2("The account grows by the same amount every year", "The account grows by the same sum every year")).toHaveLength(1);
    expect(with2("The account grows by $700 every year", "The account grows by $900 every year")).toEqual([]);
    expect(with2("The account will grow this year", "The account will not grow this year")).toEqual([]);
  });
});

describe("whose belief a card draws", () => {
  const card = (claim: string, quote: string) => ({ evidence: { quote }, spec: { elements: { c: { type: "Claim", props: { quote: claim } } } } });
  it("is the learner's only in their quoted words", () => {
    expect(ownBelief(card("It's just software", "well, it’s just software, no?"))).toBe(true);
    expect(ownBelief(card("It grows … every year", "It grows, I think, every year"))).toBe(true);
    expect(ownBelief(card("The user is obvious", "I need cards for 4 and 5"))).toBe(false);
    expect(ownBelief(card("rate", "corporate"))).toBe(false);
    expect(ownBelief({ spec: { elements: {} } })).toBe(true); // a tutor turn's picture draws the answer just given
  });
});

describe("one topic at a time", () => {
  it("keeps a route inside a topic, whatever its name", () => {
    for (const topic of ["Acme (Round 3)", "a/b & c?", "100%"]) expect(splitTopic(inTopic("#/card/x", topic))).toEqual({ topic, hash: "#/card/x" });
    expect(splitTopic("#/review")).toEqual({ hash: "#/review" });
    expect(splitTopic("#/t/%")).toEqual({ hash: "#/" });
  });
  it("P1 regression: a card due only in its topic's queue opens as a review, not on its lesson", () => {
    const card = (id: string, topic: string) => ({ ...example(), id, topic });
    for (let n = 0; n < 6; n++) {
      const r = parseCard(card(`card-${n}`, n < 5 ? "Old topic" : "constructor")); if (!r.ok) throw new Error(r.errors.join());
      writeCard(r.card, false);
      appendReview({ id: `seed-000${n}`, cardId: `card-${n}`, at: `2026-11-0${n + 1}T12:00:00.000Z`, rating: 3, mode: "learn", misconception: null });
    }
    const snap = snapshot(new Date("2026-12-30T12:00:00Z"));
    expect(snap.queue.due).not.toContain("card-5");
    expect(opensAsReview(snap, card("card-5", "constructor"))).toBe(true);
    expect(opensAsReview(snapshot(new Date("2026-11-06T12:01:00Z")), card("card-5", "constructor"))).toBe(false);
  });
  it("opens a topic, and refuses one with no cards or a card from another", () => {
    cards("add", join(__dirname, "../examples/compound-growth-multiplies.json"), join(__dirname, "../examples/seasons-tilt-not-distance.json"));
    expect(cards("open", "--topic", "Nope", "--print").stderr).toMatch(/no cards in the topic "Nope"; topics:\n {2}\w/);
    expect(cards("open", "seasons-tilt-not-distance", "--topic", example().topic, "--print").stderr).toMatch(/is not in the topic/);
  }, SLOW);
});

import { validateSpec } from "@json-render/core";
import { z } from "zod";
import { catalog } from "./catalog.ts";
import { methodId, unknownMethod, type Library } from "./methods.ts";
import { term, terms, type Term } from "./terms.ts";
import { styleIssues, type Issue as StyleIssue } from "./style.ts";
import { compile, plotXs, GUESS_START, guessScale, guessClose } from "./expr.ts";
import { squash } from "./format.ts";
import { commits } from "./scenario.ts";
import { deeper } from "./deeper.ts";
import { frameIssues } from "./frame.ts";

const slug = z.string().max(48).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "kebab-case slug");
const httpUrl = z.string().url().refine((u) => /^https?:\/\//.test(u), "must be an http(s) URL");

export const cardFile = z.object({
  id: slug,
  concept: z.string().min(1),
  domain: z.string().min(1),
  topic: z.string().min(1).optional().describe("the tutoring session's topic, or what the session was about; the deck groups cards by it. Required for new cards"),
  judgment: z.enum(["product", "none"]).optional().describe("\"product\" when the card teaches product judgment: metrics, prioritization, scoping, discovery, strategy, growth, tradeoffs, product sense or craft. Required for new cards"),
  method: methodId.optional().describe("id of a library method (cards methods). Required when judgment is \"product\""),
  misconceptions: z
    .array(z.object({ id: slug, statement: z.string().min(1) }))
    .min(1)
    .describe("first entry is the one that triggered the card"),
  correct: z.string().min(1).describe("the correct model in one sentence"),
  evidence: z.object({ quote: z.string().min(1), source: z.string().min(1) }),
  sources: z.array(z.object({ label: z.string().min(1), url: httpUrl })).min(1),
  createdAt: z.iso.datetime(),
  spec: z.unknown(),
  terms: terms.optional().describe("glossary for every domain term the card uses that a newcomer might not know (acronyms, product names, trade phrases). The app underlines each one and explains it on hover; cards validate rejects an unglossed term"),
  scenario: z
    .object({
      title: z.string().min(1).max(60).describe("names the situation (\"A Tuesday with a savings account\")"),
      from: z.string().min(1).max(48).optional().describe("key of the beat where the drawer is first offered. Default: the Reframe, else the check once answered. Never at or before a beat that asks for a guess or a prediction"),
      steps: z.array(z.object({ time: z.string().min(1).max(16).optional().describe("a clock time or a day (\"9:05\", \"Week 2\")"), text: z.string().min(1).max(160) })).min(2).max(6),
    })
    .optional()
    .describe("one concrete workday for the card's idea: who does what, step by step. The app offers it in a drawer once it can't give an answer away"),
  deeper: deeper.optional().describe("the long explanation behind the card: why it works, numbers worked by hand, where the idea stops holding. The app keeps it closed, and offers it at the same point as the scenario"),
  retests: z.array(z.unknown()).max(3).optional().describe("other check questions on the same idea, each a Choice's props; reviews rotate through the check and these"),
});

export type CardFile = z.infer<typeof cardFile>;
type Element = { type: string; props: Record<string, any>; children?: string[] };
export type Spec = { root: string; elements: Record<string, Element> };
// kind and usedBy are set only on derived cards (termcards.ts, code/schedule.ts); a card file can't carry them.
export type Card = Omit<CardFile, "spec" | "retests"> & { spec: Spec; retests?: Record<string, any>[]; kind?: "term" | "code"; usedBy?: string[] };

export type Result = { ok: true; card: Card; warnings: string[] } | { ok: false; errors: string[] };

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
type Schema = { safeParse: (v: unknown) => { success: boolean; data?: unknown; error?: { issues: Issue[] } } };
type Issue = { code?: string; path: PropertyKey[]; message: string; expected?: string; values?: unknown[]; maximum?: number | bigint; minimum?: number | bigint; inclusive?: boolean; format?: string };
const components = () => catalog.data.components as unknown as Record<string, { props: Schema } | undefined>;
const TYPES = () => Object.keys(components()).join("|");
// Own keys only: a type or beat named "constructor" must not resolve to something every object inherits.
const own = <T>(map: Record<string, T>, key: string): T | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);

const found = (v: unknown) => { const x = JSON.stringify(v) ?? String(v); return x.length > 60 ? `${x.slice(0, 57)}..."` : x; };
/** A length limit says how long the text is, so it can be cut in one try; other rules keep their own words. */
export const sayIssue = (i: { code?: string; path: PropertyKey[]; message: string }, input: unknown) =>
  i.code === "too_big" ? explain([i as Issue], input, (p) => p.join("."))[0]! : `${i.path.join(".")}: ${i.message}`;

// One line per schema issue: where, what was expected, what was there, and what to do.
function explain(issues: Issue[], input: unknown, where: (path: string[]) => string): string[] {
  return issues.map((i) => {
    const v = i.path.reduce<any>((o, k) => o?.[k], input);
    const at = where(i.path.map(String)) || "card";
    const size = typeof v === "string" || Array.isArray(v) ? v.length : undefined;
    const unit = typeof v === "string" ? " characters" : Array.isArray(v) ? " items" : "";
    if (i.code === "too_big") return `${at}: expected at most ${i.maximum}${unit}, found ${size ?? found(v)}; fix: ${unit === " items" ? "remove some" : unit ? "shorten it" : "lower it"}`;
    if (i.code === "too_small") return `${at}: expected ${i.inclusive === false ? "more than" : "at least"} ${i.minimum}${unit}, found ${size ?? found(v)}; fix: ${unit === " items" ? "add more" : unit ? "write it" : "raise it"}`;
    if (v === undefined) return `${at}: missing; fix: add it${i.values ? ` (${i.values.join("|")})` : i.expected ? ` (${i.expected === "record" ? "object" : i.expected})` : ""}`;
    if (i.code === "invalid_type") { const want = i.expected === "record" ? "object" : i.expected; return `${at}: expected ${want}, found ${found(v)}; fix: use ${/^[aeio]/.test(want ?? "") ? "an" : "a"} ${want}`; }
    if (i.values) return `${at}: expected one of ${i.values.join("|")}, found ${found(v)}; fix: use one of those`;
    return `${at}: ${i.message.replace(/^Invalid input: /, "")}, found ${found(v)}; fix: ${i.format === "datetime" ? 'use a UTC timestamp like "2026-12-09T20:00:00Z"' : "correct it"}`;
  });
}

// The spec as far as it can be read, so one bad element doesn't hide what is wrong with the others.
function readable(spec: unknown): Spec | undefined {
  if (!isObj(spec) || !isObj(spec.elements)) return undefined;
  const elements = Object.fromEntries(Object.entries(spec.elements).map(([k, e]) => {
    const el = isObj(e) ? e : {};
    return [k, { ...el, type: typeof el.type === "string" ? el.type : "?", props: isObj(el.props) ? el.props : {}, children: Array.isArray(el.children) ? el.children.filter((c) => typeof c === "string") : [] }];
  }));
  return { root: typeof spec.root === "string" ? spec.root : "", elements };
}

// Parse at the boundary: everything past this function trusts the Card type. Every rule runs on whatever it can
// read, so one call reports every error.
// strict: the authoring rules for writing a card (cards add). Reading the deck is lenient about rules added
// later, so a card written under older rules still shows and keeps its schedule.
export function parseCard(raw: unknown, { strict = true, library = { methods: [], problems: [] } }: { strict?: boolean; library?: Library } = {}): Result {
  const base = cardFile.safeParse(raw);
  if (!isObj(raw)) return { ok: false, errors: explain(base.error!.issues as Issue[], raw, (p) => p.join(".")) };
  const errors = base.success ? [] : explain(base.error.issues as Issue[], raw, (p) => p.join("."));

  const filled = withChildren(raw.spec);
  const checked = catalog.validate(filled);
  const spec = checked.success ? (checked.data as unknown as Spec) : readable(filled);
  // Each element's type and props are checked below, so only the catalog's complaints about the tree are kept.
  const tree = checked.success ? [] : ((checked.error?.issues ?? []) as Issue[]).filter((i) => !(i.path[0] === "elements" && ["type", "props"].includes(String(i.path[2]))));
  errors.push(...explain(tree, filled, (p) => ["spec", ...p].join(".")));

  // Elements whose props have the right types; only those are safe for the cross-field rules.
  const sound = new Set<string>();
  const given = isObj(filled) && isObj(filled.elements) ? filled.elements : {};
  for (const [k, e] of Object.entries(spec?.elements ?? {})) {
    const at = `${k} (${e.type})`;
    const def = own(components(), e.type);
    const props = (given[k] as Obj | undefined)?.props;
    if (!def) errors.push(`${at}.type: expected one of ${TYPES()}, found ${found(e.type)}; fix: use one of those`);
    else if (!isObj(props)) errors.push(`${at}.props: ${props === undefined ? "missing" : `expected object, found ${found(props)}`}; fix: add a props object`);
    else {
      const r = def.props.safeParse(props);
      const issues = r.error?.issues ?? [];
      errors.push(...explain(issues, props, (p) => [at, ...p].join(".")));
      if (r.success || issues.every((i) => i.code === "too_big" || i.code === "too_small")) sound.add(k);
    }
  }
  const retests = Array.isArray(raw.retests) ? raw.retests : [];
  retests.forEach((r, n) => {
    const res = components().Choice!.props.safeParse(r);
    if (!res.success) errors.push(...explain(res.error!.issues, r, (p) => ["retests", n, ...p].join(".")));
    else if ((res.data as Obj).role !== "check") errors.push(`retests.${n}.role: must be "check"`);
  });
  if (!checked.success && !errors.length) errors.push(...explain((checked.error?.issues ?? []) as Issue[], filled, (p) => ["spec", ...p].join(".")));

  if (spec) errors.push(...structureErrors(spec), ...semanticErrors(raw, spec, sound, strict));
  if (strict && raw.topic === undefined) errors.push("topic: required; fix: use the tutor's topic name, or an existing topic from cards list");
  if (strict) errors.push(...methodErrors(raw, library));
  const glossary = objects(raw.terms).filter((t) => term.safeParse(t).success) as Term[];
  const names = glossary.flatMap((tm) => [tm.term, ...(tm.aliases ?? [])].map((x) => x.toLowerCase()));
  if (new Set(names).size !== names.length) errors.push("terms: each term and alias may appear once");
  // The writing standard binds new cards only; a card written before it still plays.
  const style = strict && spec ? styleIssues(rendered({
    concept: typeof raw.concept === "string" ? raw.concept : "",
    correct: typeof raw.correct === "string" ? raw.correct : "",
    misconceptions: objects(raw.misconceptions).filter((m) => typeof m.id === "string" && typeof m.statement === "string"),
    sources: objects(raw.sources).filter((x) => typeof x.label === "string"),
    scenario: shownScenario(raw.scenario),
    deeper: cardFile.shape.deeper.safeParse(raw.deeper).data,
    retests: retests.map((r) => (isObj(r) ? r : {})),
    terms: glossary,
    spec,
  } as unknown as Card)).concat(drawingIssues(spec), sandboxHints(spec, sound), twinIssues(spec, retests), judgmentIssues(raw)) : [];
  errors.push(...style.filter((i) => i.level === "error").map((i) => `${i.at}: ${i.message}`));
  const warnings = style.filter((i) => i.level === "warn").map((i) => `${i.at}: ${i.message}`);
  if (errors.length || !base.success || !spec) return { ok: false, errors: [...new Set(errors)] };
  return { ok: true, card: { ...base.data, spec, retests: base.data.retests as Obj[] | undefined }, warnings };
}

// A judgment question without a method asks the learner to guess what the author had in mind.
function methodErrors(card: Obj, library: Library): string[] {
  if (card.judgment === undefined) return ['judgment: missing; fix: add "product" (metrics, prioritization, scoping, discovery, strategy, growth, tradeoffs, product sense) with a method from cards methods, or "none"'];
  if (card.judgment === "product" && card.method === undefined) return ["method: a product-judgment card needs one; fix: add the id of the method that fits its question (cards methods lists them)"];
  const missing = typeof card.method === "string" && unknownMethod(card.method, library);
  return missing ? [`method: ${missing}`] : [];
}

// "none" is the author's word, so the card's own labels get a second look. Words that other fields share (growth,
// retention, discovery) are left out: they would question every card on compound growth.
const PRODUCT = /\b(product|roadmap|backlog|priorit\w+|north star|metrics?|strategy)\b/i;
function judgmentIssues(card: Obj): StyleIssue[] {
  const hit = card.judgment === "none" && [card.domain, card.concept].filter((x) => typeof x === "string").join(" · ").match(PRODUCT);
  return hit ? [{ level: "warn", at: "judgment", message: `"${hit[0]}" suggests product judgment; if the check asks what to do or build, use "product" and a method` }] : [];
}

const FILLER = new Set("a an the to of in on at for and or is are be it its that this with by as from so then you your they their them we our i".split(" "));
const stem = (w: string) => (w === "always" ? w : w.replace(/(?:ing|ed|es|s)$/, ""));
const content = (s: string) => new Set((s.toLowerCase().match(/[a-z0-9$%.]+/g) ?? []).map((w) => w.replace(/\.$/, "")).filter((w) => w && !FILLER.has(w)).map((w) => (w.length > 4 ? stem(w) : w)));

// Two wrong options that say the same thing leave the learner fewer real choices. Naming one misconception twice is
// proof; near-identical wording is a hint, because "up 5%" and "up 10%" differ by one word and mean different things.
function twinIssues(spec: Spec, retests: unknown[]): StyleIssue[] {
  const out: StyleIssue[] = [];
  const choice = (at: string, p: Obj) => {
    const wrong = objects(p.options).flatMap((o, i) => (o.correct || typeof o.text !== "string" ? [] : [{ i, text: o.text as string, belief: o.misconception, words: content(o.text) }]));
    wrong.forEach((a, n) => wrong.slice(n + 1).forEach((b) => {
      const pair = `wrong options ${a.i} and ${b.i}`;
      if (a.belief && a.belief === b.belief) return void out.push({ level: "error", at, message: `${pair} both name the misconception "${a.belief}"; fix: give each its own belief, or drop one` });
      const all = new Set([...a.words, ...b.words]);
      const differ = [...all].filter((w) => !(a.words.has(w) && b.words.has(w)));
      if (Math.min(a.words.size, b.words.size) < 3 || differ.some((w) => /\d|^(no|not|never|always|only|before|after|more|less|first|last)$/.test(w))) return;
      if (1 - differ.length / all.size >= 0.6) out.push({ level: "warn", at, message: `${pair} say nearly the same thing; make each a different belief` });
    }));
  };
  for (const [k, e] of Object.entries(spec.elements)) if (e.type === "Choice") choice(`${k} (Choice)`, e.props);
  retests.forEach((r, n) => { if (isObj(r)) choice(`retests.${n}`, r); });
  return out;
}

// Only what the app shows gets linted: the schema's parse, or the display fields of a scenario it rejects.
function shownScenario(raw: unknown) {
  const parsed = cardFile.shape.scenario.safeParse(raw);
  if (parsed.success) return parsed.data;
  return isObj(raw) ? { title: raw.title, steps: objects(raw.steps).map(({ time, text }) => ({ time, text })) } : undefined;
}

// The card as the app renders it: each element's props and each retest parsed by its schema, so a stray prop the
// app never shows can't count as text the learner saw.
function rendered(card: Card): Card {
  const defs = catalog.data.components as Record<string, { props: { safeParse: (v: unknown) => { success: boolean; data?: unknown } } }>;
  const clean = (type: string, props: unknown) => { const r = own(defs, type)?.props.safeParse(props); return (r?.success ? r.data : props) as Record<string, any>; };
  const elements = Object.fromEntries(Object.entries(card.spec.elements).map(([k, e]) => [k, { ...e, props: clean(e.type, e.props) }]));
  return { ...card, spec: { ...card.spec, elements }, retests: card.retests?.map((r) => clean("Choice", r)) };
}

// Leaf elements may omit children; the catalog schema wants the empty array.
function withChildren(spec: unknown): unknown {
  if (!spec || typeof spec !== "object" || !("elements" in spec)) return spec;
  const els = (spec as { elements: unknown }).elements;
  if (!els || typeof els !== "object") return spec;
  const filled = Object.fromEntries(
    Object.entries(els).map(([k, e]) => [k, e && typeof e === "object" && !("children" in e) ? { ...e, children: [] } : e]),
  );
  return { ...spec, elements: filled };
}

function structureErrors(spec: Spec): string[] {
  // Missing children are checked below: validateSpec takes a name like "constructor" for an element.
  const errors = validateSpec(spec as never).issues.filter((i) => i.severity === "error" && i.code !== "missing_child")
    .map((i) => `spec: ${i.message}; fix: correct spec.root and spec.elements`);
  const seen = new Set<string>();
  const walk = (k: string) => {
    if (seen.has(k) || !own(spec.elements, k)) return;
    seen.add(k);
    spec.elements[k]!.children?.forEach(walk);
  };
  walk(spec.root);
  for (const k of Object.keys(spec.elements)) if (!seen.has(k)) errors.push(`spec: element "${k}" is unreachable from root; fix: add it to the root's children or delete it`);
  if (spec.elements[spec.root] && spec.elements[spec.root]!.type !== "Beats") errors.push("spec: root must be Beats");
  for (const [k, e] of Object.entries(spec.elements)) if (k !== spec.root && e.type === "Beats") errors.push(`spec: "${k}" is a Beats; only the root may be`);
  for (const k of own(spec.elements, spec.root)?.children ?? []) if (!own(spec.elements, k)) errors.push(`spec: root lists missing element "${k}"; fix: add it to spec.elements or remove it from children`);
  // A card is one flat column: the root lists each leaf once, and leaves have no children.
  // This rules out cycles and a second mount of the same Quiz.
  const kids = spec.elements[spec.root]?.children ?? [];
  if (new Set(kids).size !== kids.length) errors.push("spec: root lists an element more than once");
  if (kids.includes(spec.root)) errors.push("spec: root cannot contain itself");
  for (const [k, e] of Object.entries(spec.elements)) {
    if (k !== spec.root && e.children?.length) errors.push(`spec: "${k}" must not have children; only the root Beats does`);
  }
  return errors;
}

// json-render expressions are objects with a $-prefixed key ({"$state": "/x"}). Text that merely starts with "$" is fine.
function hasExpression(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(hasExpression);
  if (v && typeof v === "object") return Object.entries(v).some(([k, x]) => k.startsWith("$") || hasExpression(x));
  return false;
}

function checkExprs(at: string, exprs: { label: string; expr: string }[], xs: number[], errors: string[]) {
  for (const r of exprs) {
    try {
      const f = compile(r.expr);
      const bad = xs.find((x) => !Number.isFinite(f(x)));
      if (bad !== undefined) errors.push(`${at}: "${r.label}" is not finite at x=${bad}`);
    } catch (err) {
      errors.push(`${at}: "${r.label}" expr: ${(err as Error).message}`);
    }
  }
}

function checkParam(at: string, p: { min: number; max: number; initial: number; step?: number } | undefined, errors: string[]): number[] {
  if (!p) return [0];
  if (!(p.min < p.max)) errors.push(`${at}: param min must be below max`);
  if (p.initial < p.min || p.initial > p.max) errors.push(`${at}: param initial must be within min..max`);
  // Check every value the slider can land on, not just its ends: it can pass through a pole mid-way.
  const step = p.step && p.step > 0 ? p.step : (p.max - p.min) / 64;
  const count = Math.floor((p.max - p.min) / step + 1e-9);
  // A step count that overflows to Infinity would make the sampler below loop forever. Finite counts are fine: the stride bounds them.
  if (!Number.isFinite(count)) {
    errors.push(`${at}: param has too many steps to check; use a coarser step or a smaller range`);
    return [p.min, p.max, p.initial].filter(Number.isFinite);
  }
  const stride = Math.max(1, Math.ceil(count / 2000)); // bounded for very fine sliders; stated in cards prompt
  const xs: number[] = [];
  for (let k = 0; k <= count; k += stride) xs.push(p.min + k * step);
  return [...xs, p.max, p.initial];
}

// Rules across screens and fields. card is the raw file and may be malformed; the schemas report that.
function semanticErrors(card: Obj, spec: Spec, sound: Set<string>, strict: boolean): string[] {
  const errors: string[] = [];
  const given = objects(card.misconceptions).filter((m) => typeof m.id === "string");
  const ids = new Set<string>(given.map((m) => m.id));
  if (ids.size !== given.length) errors.push("misconception ids must be unique");
  const trigger = given[0]?.id;
  const use = `fix: use one of: ${[...ids].join(", ")}`;
  // Every check (and retest) must offer the belief that made the card, or review never retests it.
  const checkChoice = (at: string, p: Obj) => {
    const options = objects(p.options);
    if (!options.length || options.length !== p.options.length) return;
    const correct = options.filter((o) => o.correct).length;
    if (correct !== 1) errors.push(`${at}: exactly one option must be correct, found ${correct}`);
    if (!ids.size) return;
    options.forEach((o, i) => {
      if (o.correct) return;
      if (!o.misconception) {
        if (p.role === "check") errors.push(`${at}: wrong option ${i} must name a misconception id; ${use}`);
      } else if (typeof o.misconception === "string" && !ids.has(o.misconception)) errors.push(`${at}: option ${i} names unknown misconception "${o.misconception}"; ${use}`);
    });
    if (strict && p.role === "check" && !options.some((o) => !o.correct && o.misconception === trigger)) {
      errors.push(`${at}: one wrong option must name the first misconception, "${trigger}"`);
    }
  };
  // forEach over the file's own array, so a broken entry doesn't renumber the ones after it.
  if (Array.isArray(card.retests)) card.retests.forEach((r, n) => { if (isObj(r)) checkChoice(`retests.${n}`, r); });
  const root = spec.elements[spec.root];
  const beats = (root?.children ?? []).flatMap((k) => (own(spec.elements, k) ? [[k, spec.elements[k]!] as const] : []));
  if (root) {
    // A beat with an unknown type already has an error, and may be the Claim or check these rules miss.
    const known = (e?: Element) => !e || !!own(components(), e.type);
    if (beats.length < 4 || beats.length > 7) errors.push(`a card has 4-7 beats, found ${beats.length}`);
    if (beats[0]?.[1].type !== "Claim" && known(beats[0]?.[1])) errors.push("the first beat must be a Claim");
    const checks = beats.filter(([, e]) => e.type === "Choice" && e.props.role === "check");
    if (checks.length !== 1 && (checks.length || beats.every(([, e]) => known(e)))) errors.push(`a card needs exactly one Choice with role "check", found ${checks.length}`);
    const last = beats.at(-1)?.[1];
    if (!(last?.type === "Choice" && last.props.role === "check") && known(last)) errors.push('the last beat must be the Choice with role "check"');
    if (beats.filter(([, e]) => e.type === "Reframe").length > 1) errors.push("use Reframe at most once");
    if (beats.filter(([, e]) => e.type === "Interactive").length > 1) errors.push("use Interactive at most once");
  }
  const from = card.scenario?.from;
  if (root && typeof from === "string") {
    const at = beats.findIndex(([k]) => k === from);
    // A walk-through states the answer, so it can't be offered on or before a beat that still asks for one.
    const blocked = beats.map(([k, e], n) => ({ k, e, n })).find(({ e, n }) => n >= at && commits(e));
    if (at < 0) errors.push(`scenario.from: no beat "${from}"; use a key from the root's children`);
    else if (blocked) errors.push(`scenario.from: the drawer would be offered before "${blocked.k}" (${blocked.e.type}) is answered; start it on a later beat`);
  }

  for (const [key, e] of Object.entries(spec.elements)) {
    const p = e.props;
    const at = `${key} (${e.type})`;
    const extra = Object.keys(e).filter((k) => !["type", "props", "children"].includes(k));
    if (extra.length) errors.push(`${at}: cards are static; remove ${extra.join(", ")}`);
    if (hasExpression(p)) errors.push(`${at}: props must be literal values, not {"$state": ...}-style expressions`);

    if (e.type === "Choice") checkChoice(at, p);
    if (sound.has(key)) errors.push(...elementErrors(at, e.type, p, strict));
  }
  return errors;
}

// Beats that draw the idea, and what lets the learner work each one. Steps, Order, Matrix, Compare and Code are laid-out
// words: they support a drawing and can't stand in for it.
const DRAWINGS: Record<string, string[] | "always"> = {
  Split: ["model", "param", "ask"], Flow: ["model"], Delta: ["model"], Loop: ["model"], Dots: ["model"], Scene: ["param"],
  Plot: "always", Scrubber: "always", Trace: "always", Interactive: "always",
};

// Errors in a drawing's code come from elementErrors, which tutor turns share; a card's author gets the hints too.
const sandboxHints = (spec: Spec, sound: Set<string>): StyleIssue[] => Object.entries(spec.elements).flatMap(([k, e]) =>
  e.type === "Interactive" && sound.has(k) ? frameIssues(e.props.html).filter((i) => i.level === "warn").map((i) => ({ ...i, at: `${k} (Interactive).html` })) : []);

// The card's floor: one drawing the learner can work (flip the belief, drag, step, tap). Form rules alone let a card of
// only words and quizzes through.
function drawingIssues(spec: Spec): StyleIssue[] {
  const beats = (spec.elements[spec.root]?.children ?? []).flatMap((k) => (own(spec.elements, k) ? [[k, spec.elements[k]!] as const] : []));
  // An unknown type already has an error, and may be the drawing misspelled.
  if (!beats.length || beats.some(([, e]) => !own(components(), e.type))) return [];
  const drawn = beats.flatMap(([k, e]) => { const by = own(DRAWINGS, e.type); return by ? [{ k, e, by }] : []; });
  if (!drawn.length) return [{ level: "error", at: "spec", message: `expected a drawing the learner can work, found only ${[...new Set(beats.map(([, e]) => e.type))].join(", ")}; fix: draw the idea with ${Object.keys(DRAWINGS).join("|")} (cards prompt says which fits)` }];
  const still = drawn.filter(({ e, by }) => by !== "always" && !by.some((f) => e.props[f]));
  const level = still.length === drawn.length ? "error" : "warn";
  return still.map(({ k, e, by }) => ({ level, at: `${k} (${e.type})`, message: `the learner can only look at this drawing; fix: add ${(by as string[]).join(" or ")}` }));
}

const SLIDERS = ["Split", "Scrubber", "Plot", "Scene"];

// A slider is something to work only if it has two positions and some drawn value differs between them.
function sliderErrors(at: string, type: string, p: any): string[] {
  const { min, max, step, initial } = p.param;
  if (!(min < max) || initial < min || initial > max) return [];
  const count = Math.floor((max - min) / step + 1e-9);
  if (!Number.isFinite(count)) return []; // checkParam reports it
  if (count < 1) return [`${at}: param has one position (step ${step} is wider than ${min}..${max}); fix: use a smaller step`];
  const exprs: string[] = type === "Plot" ? [...p.lines, p.model ?? []].flat().map((l: any) => l.expr)
    : type === "Scene" ? p.shapes.flatMap((sh: any) => ["x", "y", "r", "ry", "x2", "y2"].flatMap((f) => sh[f] ?? []))
    : (p.rows ?? [...p.parts, ...(p.totals ?? [])]).map((r: any) => r.expr);
  const xs = type === "Plot" ? plotXs(p.x.min, p.x.max) : null;
  // Only where the thumb can stop: max itself may be off the step grid.
  const ks = Array.from({ length: Math.min(count, 2000) + 1 }, (_, i) => min + Math.round((i * count) / Math.min(count, 2000)) * step);
  try {
    const moves = exprs.map(compile).some((f) => (xs ? xs.some((x) => ks.some((k) => f(x, k) !== f(x, ks[0]!))) : ks.some((x) => f(x) !== f(ks[0]!))));
    return moves ? [] : [`${at}: moving the slider changes nothing; fix: use ${xs ? "k" : "x"} in an expr`];
  } catch { return []; } // checkExprs reports an expr that doesn't compile
}

// Cross-field rules for one screen, shared by cards and by the pictures a tutor turn shows.
function elementErrors(at: string, type: string, p: any, strict: boolean): string[] {
  const errors: string[] = [];
  const e = { type };
  if (e.type === "Split") {
    const xs = checkParam(at, p.param, errors);
    checkExprs(at, [...p.parts, ...(p.totals ?? [])], xs, errors);
    if (p.model && p.model.part >= p.parts.length) errors.push(`${at}: model.part is out of range`);
    if (p.ask && p.ask.answer >= p.parts.length) errors.push(`${at}: ask.answer is out of range`);
    for (const part of p.parts) {
      try { if (xs.some((x) => compile(part.expr)(x) < 0)) errors.push(`${at}: part "${part.label}" goes negative`); } catch {}
    }
  }
  if (e.type === "Scrubber") checkExprs(at, p.rows, checkParam(at, p.param, errors), errors);
  if (e.type === "Guess") {
    if (!(p.min < p.max)) errors.push(`${at}: min must be below max`);
    if (p.answer < p.min || p.answer > p.max) errors.push(`${at}: answer must be within min..max`);
    if (p.scale === "log" && p.min <= 0) errors.push(`${at}: a log scale needs min above 0`);
    else if (strict && p.min < p.max && p.answer >= p.min && p.answer <= p.max) {
      const log = p.scale === "log";
      if (guessClose(guessScale(p.min, p.max, log).fromT(GUESS_START), p.answer, p.min, p.max, log))
        errors.push(`${at}: the slider starts on the answer (${Math.round(GUESS_START * 100)}% along min..max); move min or max`);
    }
  }
  if (e.type === "Flow") {
    const nodes = new Set(p.nodes.map((n: any) => n.id));
    if (nodes.size !== p.nodes.length) errors.push(`${at}: node ids must be unique`);
    for (const ed of p.edges) {
      if (!nodes.has(ed.from) || !nodes.has(ed.to)) errors.push(`${at}: edge ${ed.from}→${ed.to} names a missing node`);
      if (ed.from === ed.to) errors.push(`${at}: edge ${ed.from}→${ed.to} loops to itself`);
    }
    const pairs = p.edges.map((ed: any) => `${ed.from}>${ed.to}`);
    if (new Set(pairs).size !== pairs.length) errors.push(`${at}: two edges join the same pair of nodes; merge them`);
    if (p.focus && !nodes.has(p.focus)) errors.push(`${at}: focus "${p.focus}" is not a node`);
    if (strict && p.model && !p.model.edges?.length) errors.push(`${at}: model.edges must draw the belief (at least one edge)`);
    if (strict) for (const ed of p.model?.edges ?? []) if (ed.label.length > 18) errors.push(`${at}: model edge label "${ed.label}" is over 18 characters`);
    if (p.model?.focus && !nodes.has(p.model.focus)) errors.push(`${at}: model.focus "${p.model.focus}" is not a node`);
    for (const ed of p.model?.edges ?? []) {
      if (!nodes.has(ed.from) || !nodes.has(ed.to)) errors.push(`${at}: model edge ${ed.from}→${ed.to} names a missing node`);
    }
    if (cyclic(p.nodes.map((n: any) => n.id), p.edges)) errors.push(`${at}: edges must not form a cycle; the map reads left to right`);
  }
  if (e.type === "Plot") {
    if (!(p.x.min < p.x.max)) errors.push(`${at}: x.min must be below x.max`);
    const ks = checkParam(at, p.param, errors);
    const xs = plotXs(p.x.min, p.x.max);
    for (const l of [...p.lines, ...(p.model ? [p.model] : [])]) {
      try {
        const f = compile(l.expr);
        if (ks.some((k) => xs.some((x) => !Number.isFinite(f(x, k))))) errors.push(`${at}: "${l.label}" is not finite somewhere on the plot`);
      } catch (err) {
        errors.push(`${at}: "${l.label}" expr: ${(err as Error).message}`);
      }
    }
  }
  if (e.type === "Matrix") {
    if (p.cells.length !== p.rows.length) errors.push(`${at}: cells needs one row per entry in rows (${p.rows.length})`);
    p.cells.forEach((r: boolean[], i: number) => { if (r.length !== p.cols.length) errors.push(`${at}: cells[${i}] needs one value per column (${p.cols.length})`); });
  }
  if (e.type === "Delta") {
    if (p.before.value < 0 || p.after.value < 0) errors.push(`${at}: before and after must not be negative`);
    if (p.model && p.model.value < 0) errors.push(`${at}: model value must not be negative`);
    if (p.before.value === p.after.value) errors.push(`${at}: before and after are equal, so there is no change to show`);
  }
  if (e.type === "Scene") {
    const xs = checkParam(at, p.param, errors);
    p.shapes.forEach((sh: any, i: number) => {
      const need = sh.kind === "circle" ? ["r"] : sh.kind === "line" ? ["x2", "y2"] : [];
      for (const f of need) if (sh[f] === undefined) errors.push(`${at}: shape ${i} (${sh.kind}) needs ${f}`);
      if (sh.kind === "label" && !sh.text) errors.push(`${at}: shape ${i} (label) needs text`);
      const exprs = ["x", "y", "r", "ry", "x2", "y2"].filter((f) => sh[f] !== undefined).map((f) => ({ label: `shape ${i} ${f}`, expr: sh[f] }));
      checkExprs(at, exprs, xs, errors);
    });
  }
  if (e.type === "Loop") {
    const nodes = new Set(p.nodes.map((n: any) => n.id));
    if (nodes.size !== p.nodes.length) errors.push(`${at}: node ids must be unique`);
    for (const ed of [...p.edges, ...(p.model?.edges ?? [])]) {
      if (!nodes.has(ed.from) || !nodes.has(ed.to)) errors.push(`${at}: edge ${ed.from}→${ed.to} names a missing node`);
      if (ed.from === ed.to) errors.push(`${at}: edge ${ed.from}→${ed.to} loops to itself`);
    }
    if (!cyclic(p.nodes.map((n: any) => n.id), p.edges)) errors.push(`${at}: the edges must close a loop; use Flow for a one-way map`);
  }
  if (e.type === "Dots") {
    const sum = p.groups.reduce((a: number, g: any) => a + g.count, 0);
    if (sum > p.total) errors.push(`${at}: group counts add up to ${sum}, more than total ${p.total}`);
    if (p.model && p.model.count > p.total) errors.push(`${at}: model.count is more than total`);
  }
  if (e.type === "Compare") {
    for (const s of ["a", "b"] as const) if (!squash(p[s].label)) errors.push(`${at}: ${s}.label: needs words`);
    if (squash(p.a.label).toLowerCase() === squash(p.b.label).toLowerCase()) errors.push(`${at}: a and b need different labels`);
    if (p.model && p.model.rows.length !== p.rows.length) errors.push(`${at}: model.rows needs one value per row (${p.rows.length})`);
    if (!p.rows.some((r: { a: string; b: string }) => squash(r.a) !== squash(r.b))) errors.push(`${at}: no row differs between a and b, so there is nothing to compare`);
  }
  // The sandbox holds whatever a stored card carries, so these bind new writing only.
  if (e.type === "Interactive" && strict) errors.push(...frameIssues(p.html).filter((i) => i.level === "error").map((i) => `${at}.html: ${i.message}`));
  if (e.type === "Trace") {
    const lines = p.code.split("\n").length;
    p.steps.forEach((st: any, i: number) => { if (st.line > lines) errors.push(`${at}: step ${i} points at line ${st.line}, but the code has ${lines}`); });
  }
  if (strict && p.param && SLIDERS.includes(type)) errors.push(...sliderErrors(at, type, p));
  return errors;
}

/** Validate one picture screen outside a card (a tutor turn's `show`). */
export function beatErrors(type: string, props: unknown): string[] {
  const def = own(components(), type);
  if (!def) return [`unknown component "${type}"`];
  const r = def.props.safeParse(props);
  if (!r.success) return explain(r.error?.issues ?? [], props, (p) => [type, ...p].join("."));
  if (hasExpression(props)) return [`${type}: props must be literal values`];
  return elementErrors(type, type, r.data, true);
}

function cyclic(ids: string[], edges: { from: string; to: string }[]): boolean {
  const state = new Map<string, 1 | 2>();
  const visit = (n: string): boolean => {
    if (state.get(n) === 1) return true;
    if (state.get(n) === 2) return false;
    state.set(n, 1);
    const hit = edges.filter((e) => e.from === n).some((e) => visit(e.to));
    state.set(n, 2);
    return hit;
  };
  return ids.some(visit);
}

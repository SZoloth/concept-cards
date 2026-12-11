import { validateSpec, formatSpecIssues } from "@json-render/core";
import { z } from "zod";
import { catalog } from "./catalog.ts";
import { compile, plotXs, GUESS_START, guessScale, guessClose } from "./expr.ts";

const slug = z.string().max(48).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "kebab-case slug");
const httpUrl = z.string().url().refine((u) => /^https?:\/\//.test(u), "must be an http(s) URL");

export const cardFile = z.object({
  id: slug,
  concept: z.string().min(1),
  domain: z.string().min(1),
  topic: z.string().min(1).optional().describe("the tutoring session's topic, or what the session was about; the deck groups cards by it. Required for new cards"),
  misconceptions: z
    .array(z.object({ id: slug, statement: z.string().min(1) }))
    .min(1)
    .describe("first entry is the one that triggered the card"),
  correct: z.string().min(1).describe("the correct model in one sentence"),
  evidence: z.object({ quote: z.string().min(1), source: z.string().min(1) }),
  sources: z.array(z.object({ label: z.string().min(1), url: httpUrl })).min(1),
  createdAt: z.iso.datetime(),
  spec: z.unknown(),
  retests: z.array(z.unknown()).max(3).optional().describe("other check questions on the same idea, each a Choice's props; reviews rotate through the check and these"),
});

export type CardFile = z.infer<typeof cardFile>;
type Element = { type: string; props: Record<string, any>; children?: string[] };
export type Spec = { root: string; elements: Record<string, Element> };
export type Card = Omit<CardFile, "spec" | "retests"> & { spec: Spec; retests?: Record<string, any>[] };

export type Result = { ok: true; card: Card } | { ok: false; errors: string[] };

// Parse at the boundary: everything past this function trusts the Card type.
// strict: the authoring rules for writing a card (cards add). Reading the deck is lenient about rules added
// later, so a card written under older rules still shows and keeps its schedule.
export function parseCard(raw: unknown, { strict = true }: { strict?: boolean } = {}): Result {
  const base = cardFile.safeParse(raw);
  if (!base.success) return { ok: false, errors: base.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  const spec = catalog.validate(withChildren(base.data.spec));
  if (!spec.success) {
    return { ok: false, errors: (spec.error?.issues ?? []).map((i) => `spec.${i.path.join(".")}: ${i.message}`) };
  }
  const card = { ...base.data, spec: spec.data as unknown as Spec, retests: base.data.retests as Record<string, any>[] | undefined };
  // Check each element's props against its own component schema before any cross-field rule reads them.
  const propErrors = Object.entries(card.spec.elements).flatMap(([k, e]) => {
    const def = (catalog.data.components as Record<string, { props: { safeParse: (v: unknown) => { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } } } }>)[e.type];
    if (!def) return [`${k}: unknown component "${e.type}"`];
    const r = def.props.safeParse(e.props);
    return r.success ? [] : (r.error?.issues ?? []).map((i) => `${k} (${e.type}).${i.path.map(String).join(".")}: ${i.message}`);
  });
  const choiceProps = (catalog.data.components as any).Choice.props;
  (base.data.retests ?? []).forEach((r, n) => {
    const res = choiceProps.safeParse(r);
    if (!res.success) propErrors.push(...res.error.issues.map((i: { path: PropertyKey[]; message: string }) => `retests.${n}.${i.path.map(String).join(".")}: ${i.message}`));
    else if (res.data.role !== "check") propErrors.push(`retests.${n}.role: must be "check"`);
  });
  if (propErrors.length) return { ok: false, errors: propErrors };
  const structural = structureErrors(card.spec);
  if (structural.length) return { ok: false, errors: structural }; // semantic checks assume a sound tree
  const errors = semanticErrors(card, strict);
  if (strict && !card.topic) errors.unshift("topic: required; use the tutor's topic name, or an existing topic from cards list");
  return errors.length ? { ok: false, errors } : { ok: true, card };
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
  const issues = validateSpec(spec as never).issues.filter((i) => i.severity === "error");
  const errors = issues.length ? formatSpecIssues(issues).split("\n").filter(Boolean) : [];
  const seen = new Set<string>();
  const walk = (k: string) => {
    if (seen.has(k) || !spec.elements[k]) return;
    seen.add(k);
    spec.elements[k]!.children?.forEach(walk);
  };
  walk(spec.root);
  for (const k of Object.keys(spec.elements)) if (!seen.has(k)) errors.push(`spec: element "${k}" is unreachable from root`);
  if (spec.elements[spec.root]?.type !== "Beats") errors.push("spec: root must be Beats");
  for (const [k, e] of Object.entries(spec.elements)) if (k !== spec.root && e.type === "Beats") errors.push(`spec: "${k}" is a Beats; only the root may be`);
  for (const k of spec.elements[spec.root]?.children ?? []) if (!spec.elements[k]) errors.push(`spec: root lists missing element "${k}"`);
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

function semanticErrors(card: Card, strict: boolean): string[] {
  const errors: string[] = [];
  const ids = new Set(card.misconceptions.map((m) => m.id));
  if (ids.size !== card.misconceptions.length) errors.push("misconception ids must be unique");
  const trigger = card.misconceptions[0]!.id;
  // Every check (and retest) must offer the belief that made the card, or review never retests it.
  const checkChoice = (at: string, p: any) => {
    const correct = p.options.filter((o: any) => o.correct).length;
    if (correct !== 1) errors.push(`${at}: exactly one option must be correct, found ${correct}`);
    p.options.forEach((o: any, i: number) => {
      if (o.correct) return;
      if (!o.misconception) {
        if (p.role === "check") errors.push(`${at}: wrong option ${i} must name a misconception id`);
      } else if (!ids.has(o.misconception)) errors.push(`${at}: option ${i} names unknown misconception "${o.misconception}"`);
    });
    if (strict && p.role === "check" && !p.options.some((o: any) => !o.correct && o.misconception === trigger)) {
      errors.push(`${at}: one wrong option must name the first misconception, "${trigger}"`);
    }
  };
  (card.retests ?? []).forEach((r, n) => checkChoice(`retests.${n}`, r));
  const root = card.spec.elements[card.spec.root]!;
  const beats = (root.children ?? []).map((k) => [k, card.spec.elements[k]!] as const);
  if (root.type !== "Beats") errors.push("root must be Beats");
  if (beats.length < 4 || beats.length > 7) errors.push(`a card has 4-7 beats, found ${beats.length}`);
  if (beats[0]?.[1].type !== "Claim") errors.push("the first beat must be a Claim");
  const checks = beats.filter(([, e]) => e.type === "Choice" && e.props.role === "check");
  if (checks.length !== 1) errors.push(`a card needs exactly one Choice with role "check", found ${checks.length}`);
  const last = beats.at(-1)?.[1];
  if (!(last?.type === "Choice" && last.props.role === "check")) errors.push('the last beat must be the Choice with role "check"');
  if (beats.filter(([, e]) => e.type === "Reframe").length > 1) errors.push("use Reframe at most once");

  for (const [key, e] of Object.entries(card.spec.elements)) {
    const p = e.props;
    const at = `${key} (${e.type})`;
    const extra = Object.keys(e).filter((k) => !["type", "props", "children"].includes(k));
    if (extra.length) errors.push(`${at}: cards are static; remove ${extra.join(", ")}`);
    if (hasExpression(p)) errors.push(`${at}: props must be literal values, not {"$state": ...}-style expressions`);

    if (e.type === "Choice") checkChoice(at, p);
    errors.push(...elementErrors(at, e.type, p, strict));
  }
  return errors;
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
  if (e.type === "Trace") {
    const lines = p.code.split("\n").length;
    p.steps.forEach((st: any, i: number) => { if (st.line > lines) errors.push(`${at}: step ${i} points at line ${st.line}, but the code has ${lines}`); });
  }
  return errors;
}

/** Validate one picture screen outside a card (a tutor turn's `show`). */
export function beatErrors(type: string, props: unknown): string[] {
  const def = (catalog.data.components as Record<string, { props: { safeParse: (v: unknown) => any } } | undefined>)[type];
  if (!def) return [`unknown component "${type}"`];
  const r = def.props.safeParse(props);
  if (!r.success) return (r.error?.issues ?? []).map((i: { path: PropertyKey[]; message: string }) => `${type}.${i.path.map(String).join(".")}: ${i.message}`);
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

// Fixes from 2026-12-23: a tutor turn showed four grey blocks, because a drawing's labels sat in a legend that the
// answer box covered, and five givens packed into ragged columns. Each part now carries its own label and value.
import { describe, it, expect } from "vitest";
import { createElement, type FC } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beats } from "../app/registry.tsx";
import { BeatContext } from "../app/beat.ts";
import { compile } from "../src/expr.ts";
import { columnsFit, Row, totalsPeak } from "../app/bars.tsx";
import { Givens } from "../app/Tutor.tsx";
import type { Card } from "../src/card.ts";

const card = { id: "t", concept: "", misconceptions: [], spec: { root: "x", elements: {} } } as unknown as Card;
const ctx = { card, mode: "learn" as const, ready: () => {}, action: () => {}, onAnswer: () => {}, active: false };
const draw = (type: string, props: unknown) =>
  renderToStaticMarkup(createElement(BeatContext.Provider, { value: ctx }, createElement((beats as unknown as Record<string, FC<{ props: unknown }>>)[type]!, { props })));
const words = (html: string) => html.replace(/<[^>]+>/g, "\n").split("\n").filter(Boolean);
const count = (html: string, s: string) => html.split(s).length - 1;

const part = (label: string, expr: string) => ({ label, expr, role: "neutral" });
const asked = {
  title: "10 mornings requested vs. 6 available", format: "int",
  parts: [part("A: Wedding cake (am)", "3"), part("B: Croissants (am)", "4"), part("C: Oven seal (am)", "1"), part("D: New sign (am)", "2")],
  totals: [{ label: "Total requested (mornings)", expr: "10" }, { label: "Team budget (mornings)", expr: "6", accent: true }],
};

describe("Split", () => {
  it("writes each part's value and label together, value first, inside the part", () => {
    const text = words(draw("Split", asked));
    expect(text.slice(1, 9)).toEqual(["3", "A: Wedding cake (am)", "4", "B: Croissants (am)", "1", "C: Oven seal (am)", "2", "D: New sign (am)"]);
  });

  it("draws two totals on one scale, so the budget shows how far the request runs past it", () => {
    const html = draw("Split", asked);
    expect(words(html).slice(-4)).toEqual(["Total requested (mornings)", "10", "Team budget (mornings)", "6"]);
    expect(html).toContain("width:100%");
    expect(html).toContain("width:60%");
  });

  it("holds the totals' scale across the slider's range, so the larger one grows too", () => {
    const param = { label: "Year", min: 0, max: 10, step: 1, initial: 5 };
    const html = draw("Split", { ...asked, param, totals: [{ label: "All", expr: "x*2" }, { label: "Kept", expr: "x" }] });
    expect(html).toContain("width:50%");
    expect(html).toContain("width:25%");
  });

  it("keeps a zero part and an odd fifth part labeled", () => {
    const text = words(draw("Split", { ...asked, totals: undefined, parts: [...asked.parts.slice(0, 3), part("Nothing", "0"), part("Fifth", "5")] }));
    expect(text.slice(-4)).toEqual(["0", "Nothing", "5", "Fifth"]);
  });

  it("hides the real parts from the belief view, and only offers taps when it asks", () => {
    const html = draw("Split", { ...asked, totals: undefined, model: { part: 0, label: "All ours", value: 0 } });
    expect(html).toContain("“All ours”");
    expect(count(html, 'aria-hidden="true"')).toBeGreaterThanOrEqual(3);
    expect(draw("Split", asked)).not.toContain("<button");
    expect(count(draw("Split", { ...asked, ask: { question: "Which?", answer: 0, wrong: "No." } }), "<button")).toBe(4);
  });

  it("turns columns into rows when a value or a label can't fit its column", () => {
    const four = asked.parts.map((p) => ({ label: p.label, value: "3" }));
    expect(columnsFit(516, four)).toBe(true);
    expect(columnsFit(134, four)).toBe(false);
    const five = ["Customer success headcount", "Infrastructure", "Tax", "Payments & chargebacks", "R&D"].map((label) => ({ label, value: "12,345,678" }));
    expect(columnsFit(520, five)).toBe(true);
    expect(columnsFit(388, five)).toBe(false);
    // Delta: two columns, sized for whichever of three labels (before, after, belief) is widest.
    expect(columnsFit(134, five.slice(0, 3), 2)).toBe(false);
    expect(columnsFit(516, five.slice(0, 3), 2)).toBe(true);
  });
});

describe("the other bar and dot drawings", () => {
  it("keeps each of Delta's values with its own label", () => {
    const text = words(draw("Delta", { title: "Cost", format: "money", before: { label: "Before", value: 40000 }, after: { label: "After", value: 95000 }, change: "Added" }));
    expect(text).toEqual(["Cost", "$40K", "Before", "$95K", "After", "+$55K", "Added"]);
  });

  it("prints a fallen value on the bar that is left, not at the old height", () => {
    const html = draw("Delta", { title: "Cost", format: "money", before: { label: "Before", value: 95000 }, after: { label: "After", value: 40000 }, change: "Saved" });
    expect(html).toMatch(/border-miss"[^>]*><span[^>]*>\$40K</);
    expect(words(html)).toEqual(["Cost", "$95K", "Before", "$40K", "After", "−$55K", "Saved"]);
  });

  it("lights only the change when Delta falls back to rows", () => {
    const row = (up: boolean) => renderToStaticMarkup(createElement(Row, { label: "After", value: "95", share: 0.4, tone: "bg-fg/25", change: { share: 0.6, up } }));
    expect(row(true)).toMatch(/bg-fg\/25" style="width:40%".*bg-accent" style="width:60%"/);
    expect(row(false)).toMatch(/border-dashed border-miss" style="width:60%"/);
  });

  it("caps Dots by height, so its counts stay near it", () => {
    const html = draw("Dots", { title: "Emails", total: 100, groups: [{ label: "Phishing", count: 9, accent: true }] });
    expect(html).toMatch(/max-width:calc\(var\(--dots-h\) \* 1\)/);
    expect(words(html)).toContain("Phishing");
  });
});

describe("Givens", () => {
  const item = (n: number) => ({ label: `Fact ${n}`, value: `1 morning | ${n} regulars got undercooked loaves` });
  it.each([1, 3, 5, 7, 8])("gives each of %i facts its own row, in order", (n) => {
    const items = Array.from({ length: n }, (_, i) => item(i));
    const html = renderToStaticMarkup(createElement(Givens, { items }));
    expect(words(html.replaceAll("&#x27;", "'"))).toEqual(items.flatMap((g) => [g.label, g.value]));
    expect(count(html, "col-span-2")).toBe(n);
    expect(html).not.toContain("flex-wrap");
  });

  it("draws nothing without facts", () => {
    expect(renderToStaticMarkup(createElement(Givens, { items: [] }))).toBe("");
  });
});

describe("the scale two totals share", () => {
  it("reads only the slider's own stops, so a pole between them can't flatten the bars", () => {
    expect(totalsPeak([(x) => 1 / Math.abs(x - 2), () => 3], { min: 1, max: 3, step: 2, initial: 1 })).toBe(3);
  });
  it("passes a formula only x, not the sample's index as k", () => {
    expect(totalsPeak([compile("x + k")], { min: 1, max: 3, step: 1, initial: 1 })).toBe(3 + compile("k")(0));
  });
  it("finds a peak at one stop of a fine slider", () => {
    expect(totalsPeak([(x) => (x === 7 ? 50 : 1)], { min: 0, max: 1000, step: 1, initial: 0 })).toBe(50);
  });
  it("keeps the bars when rounding puts a zero total just under zero", () => {
    expect(totalsPeak([(x) => 0.7 - x], { min: 0, max: 0.7, step: 0.1, initial: 0 })).toBe(0.7);
  });
  it("ignores a max the slider can't reach", () => {
    expect(totalsPeak([(x) => 9 - x], { min: 0, max: 10, step: 3, initial: 0 })).toBe(9);
  });
  it("draws no bars when a total goes below zero", () => {
    expect(totalsPeak([() => 10, () => -6])).toBeNull();
    expect(totalsPeak([() => 0, () => 0])).toBe(1);
  });
});

import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { z } from "zod";
import { steps } from "./lesson.ts";

// A card is a sequence of beats, one per screen. Each beat is one visual primitive and asks
// for at most one act. Text limits are hard caps: the model draws the idea, it doesn't write an essay.
const t = (max: number) => z.string().min(1).max(max);
const expr = t(120).describe("arithmetic in x (and k in a Plot): + - * / ^ ( ), numbers, pi, min max abs sqrt log log2 log10 exp round floor ceil sin cos tan; a constant like \"40\" is fine");
const format = z.enum(["money", "int", "fixed1", "percent", "multiple", "compact"]).optional().describe("money: $1,000 / $10M · int: 12,345 · fixed1: 3.1 · percent: a fraction, 0.25 → 25% · multiple: 10 → 10× · compact: 1.2M (default)");
const param = z.object({ label: t(48), min: z.number(), max: z.number(), step: z.number().positive(), initial: z.number(), format });

export const choiceOption = z.object({
  text: t(110),
  correct: z.boolean(),
  misconception: z.string().optional().describe("id from the card's misconceptions; required on every wrong option of the check"),
  why: t(200).describe("shown after the pick"),
});

export const components = {
    Beats: {
      props: z.object({}),
      description: "Root. Its children are the beats, shown one per screen in order. 4-7 beats. First a Claim, last a Choice with role \"check\".",
    },
    Claim: {
      props: z.object({ quote: t(280), setup: t(120).optional() }),
      description: "Beat 1. The learner's own words, large. setup is one line saying what the card will test (\"Follow one employee's money and see if $10M is revenue.\").",
    },
    Split: {
      props: z.object({
        title: t(60),
        parts: z
          .array(z.object({ label: t(28), expr, role: z.enum(["through", "kept", "neutral"]).describe("through: passes on to someone else (drawn grey). kept: the part that matters (accent). neutral: other") }))
          .min(2)
          .max(5),
        model: z
          .object({ part: z.number().int().min(0), label: t(28), value: z.number().optional().describe("the number the learner believed, when it differs from the part's real value (e.g. 0 for \"it costs nothing\")") })
          .optional()
          .describe("the learner's belief: in the belief view only this part shows, full width, labeled with their word (e.g. \"Revenue\")"),
        param: param.optional().describe("a slider for x; parts and totals recompute live"),
        totals: z.array(z.object({ label: t(40), expr, accent: z.boolean().optional() })).max(2).optional().describe("under the parts: one is a big number (e.g. scaled to the whole company); two are bars on one scale, so give both the same unit (requested against budget)"),
        format,
        ask: z
          .object({ question: t(90), answer: z.number().int().min(0), wrong: t(160).describe("shown when they tap any other part") })
          .optional()
          .describe("tap-the-bar question; answer is the part index"),
      }),
      description: "A whole broken into parts, drawn as equal-width columns whose heights compare the parts. Use when the idea is about where a total goes, what share is what, or which part counts. Values are exprs of x when there's a param.",
    },
    Flow: {
      props: z.object({
        title: t(60),
        nodes: z.array(z.object({ id: z.string().min(1).max(24), label: t(14), note: t(18).optional() })).min(2).max(6),
        edges: z.array(z.object({ from: z.string(), to: z.string(), value: z.number().positive(), label: t(18) })).min(1).max(7),
        focus: z.string().optional().describe("node id to outline in accent"),
        values: z.boolean().optional().describe("false when edges carry no real quantity (who runs what, who owns what): hides the numbers, draws equal-weight edges"),
        format,
        model: z
          .object({
            focus: z.string().optional().describe("node to outline in the belief view; defaults to focus"),
            note: t(18).optional().describe("note on that node in the belief view (e.g. \"$10M revenue?\", \"runs agents?\")"),
            edges: z.array(z.object({ from: z.string(), to: z.string(), label: t(22).describe("18 characters at most in new cards"), holds: z.boolean().optional().describe("true when this part of the belief is right; it is drawn plain, not as a mistake") })).max(5).optional().describe("required (at least one) for new cards: the learner's wiring, drawn instead of the real edges in the belief view (e.g. app → agent: \"runs\"). Mark the parts that are true with holds: true"),
          })
          .optional()
          .describe("the learner's belief: the map opens on this view, then flips to the real edges"),
        caption: t(180).optional(),
      }),
      description: "A left-to-right map of who sends what to whom (money, requests, data, control). Edge thickness = value; dots move along edges. Use for pass-through, ownership, pipelines, who-calls-whom. Nodes: 2-6.",
    },
    Guess: {
      props: z.object({
        question: t(110),
        answer: z.number(),
        min: z.number(),
        max: z.number(),
        scale: z.enum(["linear", "log"]).optional(),
        format,
        reveal: t(140).describe("one line after the reveal"),
      }),
      description: "The learner commits to a number on a slider, then sees the real one marked on the same scale. Use where intuition about size is the misconception. Use log scale when min..max spans 100x or more.",
    },
    Scrubber: {
      props: z.object({
        title: t(60),
        param,
        rows: z.array(z.object({ label: t(36), expr, accent: z.boolean().optional() })).min(1).max(4),
        format,
        caption: t(160).optional(),
      }),
      description: "One slider driving 1-4 quantities that share a unit, drawn as large bars on a common scale. Use when the idea is how quantities respond to a change (a multiple, a rate, a count).",
    },
    Steps: {
      props: z.object({
        title: t(60),
        steps: z.array(z.object({ label: t(24), body: t(150), code: t(240).optional() })).min(2).max(7),
      }),
      description: "A tappable timeline of discrete states (a lifecycle, a request, a claim process). Each step: a short label and one or two sentences.",
    },
    Order: {
      props: z.object({ prompt: t(100), items: z.array(t(60)).min(3).max(6), explain: t(180) }),
      description: "The learner reorders shuffled items. items are given in the CORRECT order; the app shuffles.",
    },
    Reframe: {
      props: z.object({
        statement: t(130).describe("the corrected idea in one sentence; wrap the key term in **bold**"),
        stats: z.array(z.object({ label: t(24), value: t(14), accent: z.boolean().optional() })).max(3).optional(),
        detail: t(160).optional(),
      }),
      description: "The turn: the right model stated once, large, optionally with 2-3 big numbers above it. Use at most once, after the learner has seen it.",
    },
    Code: {
      props: z.object({ code: t(600), caption: t(160) }),
      description: "A short code or terminal snippet (under 12 lines) with a one-line caption saying what to notice.",
    },
    Plot: {
      props: z.object({
        title: t(60),
        x: z.object({ label: t(28), min: z.number(), max: z.number(), format }).describe("the horizontal axis; line exprs are in x"),
        format: format.describe("format of the vertical values"),
        lines: z.array(z.object({ label: t(28), expr, accent: z.boolean().optional() })).min(1).max(3),
        model: z.object({ label: t(28), expr }).optional().describe("the learner's belief as a curve: the plot opens with only this dashed line, then flips to the real lines"),
        param: param.optional().describe("a slider for k; line exprs may use k"),
        caption: t(160).optional(),
      }),
      description: "Curves over a range (time, quantity, size), with a cursor that reads values. Use when the misconception is about how something grows or scales: compounding, multiples, marginal cost, diminishing returns. Draw the belief as model.",
    },
    Matrix: {
      props: z.object({
        prompt: t(110),
        rows: z.array(t(28)).min(2).max(5).describe("the things being confused (\"Skill\", \"Script\", \"CLI\")"),
        cols: z.array(t(22)).min(2).max(4).describe("properties each thing has or lacks (\"A model reads it\", \"Runs on its own\")"),
        cells: z.array(z.array(z.boolean())).describe("cells[row][col]: true when that thing has that property"),
        explain: t(180),
      }),
      description: "A grid of things against properties. The learner marks which cells are true, then checks. Use when the misconception confuses kinds of things: what a term is, which product includes what, what can and can't change.",
    },
    Delta: {
      props: z.object({
        title: t(60),
        format,
        before: z.object({ label: t(24), value: z.number() }),
        after: z.object({ label: t(24), value: z.number() }),
        change: t(28).describe("label for the difference, the part that counts (\"Value created\")"),
        model: z.object({ label: t(28), value: z.number() }).optional().describe("what the learner counted instead (often the whole after value)"),
        caption: t(160).optional(),
      }),
      description: "Two states side by side with the difference lit up. Use when the learner counts a total where only the change matters: value created, incremental gain, a saving versus the whole budget.",
    },
    Scene: {
      props: z.object({
        title: t(60),
        param: param.optional().describe("a slider for x; shape coordinates are exprs in x"),
        shapes: z
          .array(
            z.object({
              kind: z.enum(["circle", "line", "label"]),
              x: expr.describe("position in a 100 wide by 60 tall box; exprs in x"),
              y: expr,
              r: expr.optional().describe("circle radius"),
              ry: expr.optional().describe("vertical radius, for an ellipse such as an orbit"),
              x2: expr.optional().describe("line end"),
              y2: expr.optional(),
              text: t(24).optional().describe("label text, or a short tag next to a circle"),
              tone: z.enum(["fg", "muted", "accent", "ok", "miss"]).optional(),
              fill: z.boolean().optional().describe("filled circle instead of a ring"),
              dashed: z.boolean().optional(),
              arrow: z.boolean().optional().describe("arrowhead at a line's end"),
            }),
          )
          .min(1)
          .max(16),
        caption: t(160).optional(),
      }),
      description: "A small 2D drawing from circles, lines and labels whose positions are formulas of a slider. Use for spatial and physical ideas: orbits and tilt, angles, forces, geometry. Use sin and cos for rotation.",
    },
    Loop: {
      props: z.object({
        title: t(60),
        nodes: z.array(z.object({ id: t(24), label: t(14) })).min(2).max(6).describe("placed around a circle in order"),
        edges: z.array(z.object({ from: z.string(), to: z.string(), label: t(18), sign: z.enum(["+", "-"]).optional().describe("+: more causes more; -: more causes less") })).min(2).max(8),
        model: z.object({ edges: z.array(z.object({ from: z.string(), to: z.string(), label: t(18) })).min(1).max(6) }).optional().describe("the learner's belief, usually the same nodes as a one-way line with the feedback edge missing"),
        caption: t(160).optional(),
      }),
      description: "A cycle of causes with dots moving around it. Use for feedback and self-reinforcing effects: signals that train a system, discounts that cannibalize, growth that funds growth. Draw the belief (the open line) as model.",
    },
    Dots: {
      props: z.object({
        title: t(60),
        total: z.number().int().min(10).max(1000).describe("how many dots in all (100 or 1000 read best)"),
        groups: z.array(z.object({ label: t(32), count: z.number().int().min(0), accent: z.boolean().optional() })).min(1).max(4).describe("colored groups; the rest of the dots stay grey"),
        model: z.object({ label: t(32), count: z.number().int().min(0) }).optional().describe("what the learner expected, drawn first as a count of lit dots"),
        caption: t(160).optional(),
      }),
      description: "A grid of dots where each dot is one case. Use for chance, risk and base rates: how many positives are false, how rare something is, what 1% of a group looks like. Counts, not percentages.",
    },
    Trace: {
      props: z.object({
        title: t(60),
        code: t(600).describe("under 14 lines"),
        steps: z
          .array(z.object({ line: z.number().int().min(1).describe("1-based line being run"), vars: z.array(z.object({ name: t(16), value: t(24) })).max(6), note: t(120).optional() }))
          .min(2)
          .max(12),
      }),
      description: "Step through code one line at a time and watch variables change. Use for programming misconceptions: copy versus reference, loop variables, async order, scope.",
    },
    Compare: {
      props: z.object({
        title: t(60),
        a: z.object({ label: t(32), note: t(80).optional().describe("one line that sets the case up") }).describe("the first case, named the way the learner would say it (\"First visit\")"),
        b: z.object({ label: t(32), note: t(80).optional() }).describe("the second case (\"Repeat visit\")"),
        rows: z
          .array(z.object({ label: t(28), a: t(60), b: t(60), accent: z.boolean().optional() }))
          .min(2)
          .max(5)
          .describe("what to compare, with its value in each case (\"What downloads\": \"Every file\" / \"Only uncached files\"). Accent the row that matters most; a row that is the same in both shows muted, so keep one for contrast"),
        model: z
          .object({ label: t(32), rows: z.array(t(60)) })
          .optional()
          .describe("the learner's belief that one answer fits both: a label (\"One plan for both\") and one value per row, in the rows' order. The beat opens on it, then flips to the two cases"),
        caption: t(160).optional(),
      }),
      description: "Two named cases and 2-5 rows. On a wide pane the cases sit side by side; on a narrow one a toggle flips between them and the rows change in place. Use when the misconception treats two situations as the same: one plan for two customers, one rule across two regimes, one fix for two failures. Draw the belief (one answer for both) as model.",
    },
    Interactive: {
      props: z.object({
        title: t(60),
        html: t(24_000).describe("a fragment: markup, one <style>, one <script>. No <html> or <head>. See \"Writing an Interactive\""),
        alt: t(300).describe("what the drawing shows and what working it reveals, in words. A screen reader gets it, and everyone does if the script fails"),
        height: z.number().int().min(80).max(720).optional().describe("the height to hold before the drawing reports its own, in px at a 440px pane; default 320"),
        steps: steps.optional().describe("a worked explanation on this same drawing: chips the learner steps through before it is theirs to play with. The script moves the drawing in cards.onStep. Use it when the card is the learner's first meeting with the idea; reviews skip it"),
        caption: t(160).optional().describe("one line under the drawing: what to try, or what to notice"),
      }),
      description: "A drawing you program yourself, for an idea whose behavior no other drawing can show: a stock that builds up over time, a rule played out over many rounds, two things that push on each other. Runs alone in a sandbox. Use it at most once in a card, and only when the learner has to work it to see the point. If Scrubber, Plot or Scene can show the idea, use that.",
    },
    Choice: {
      props: z.object({
        role: z.enum(["predict", "check"]),
        question: t(200),
        options: z.array(choiceOption).min(2).max(4),
        explain: z.boolean().optional().describe("after the pick, ask the learner to say the idea in their own words (one or two sentences, checked by their model when one is set up). Use on a high-stakes check"),
      }),
      description:
        "Multiple choice. role \"predict\": a guess before the reveal, mid-card. role \"check\": the retrieval test, exactly one, last; tests the idea in a NEW case and every wrong option names a misconception. Exactly one correct option.",
    },
};

export const catalog = defineCatalog(schema, { components, actions: {} });

type JS = { type?: string; properties?: Record<string, JS>; required?: string[]; items?: JS; enum?: string[]; maxLength?: number; minimum?: number; exclusiveMinimum?: number; maximum?: number; minItems?: number; maxItems?: number; description?: string; anyOf?: JS[] };
export function reference(): string {
  const notes = new Map<string, string[]>();
  // The number format and the slider shape repeat across components, so each is spelled out once.
  const json = (x: z.ZodType) => z.toJSONSchema(x, { io: "input" }) as JS;
  const shared = new Map<string, string>();
  const shape = (s: JS) => JSON.stringify(s, (k, v) => (k === "description" || k === "$schema" ? undefined : v));
  const ty = (s: JS, path: string): string => {
    if (s.anyOf) s = s.anyOf.find((x) => x.type !== "null") ?? s;
    if (s.description) notes.set(s.description, [...(notes.get(s.description) ?? []), path]);
    const name = shared.get(shape(s));
    if (name) return name;
    if (s.enum) return s.enum.join("|");
    if (s.type === "string") return s.maxLength ? `str≤${s.maxLength}` : "str";
    if (s.type === "number" || s.type === "integer") {
      const base = s.type === "integer" ? "int" : "num";
      const lo = s.exclusiveMinimum !== undefined ? `>${s.exclusiveMinimum}` : s.minimum !== undefined && s.minimum > Number.MIN_SAFE_INTEGER ? `≥${s.minimum}` : "";
      const hi = s.maximum !== undefined && s.maximum < Number.MAX_SAFE_INTEGER ? `≤${s.maximum}` : "";
      return base + lo + hi;
    }
    if (s.type === "boolean") return "bool";
    if (s.type === "array") return `[${ty(s.items!, path + "[]")}]${s.minItems !== undefined || s.maxItems !== undefined ? `{${s.minItems ?? 0},${s.maxItems ?? ""}}` : ""}`;
    if (s.type === "object") {
      const req = new Set(s.required ?? []);
      return `{ ${Object.entries(s.properties ?? {}).map(([k, v]) => `${k}${req.has(k) ? "" : "?"}: ${ty(v, path ? `${path}.${k}` : k)}`).join(", ")} }`;
    }
    return "any";
  };
  const types = [["format", format.unwrap()], ["Param", param]] as const;
  const defined = types.map(([name, x]) => {
    const def = `${name} = ${ty(json(x), name)}`;
    shared.set(shape(json(x)), name);
    return def;
  });
  const lines = Object.entries(components).map(([name, c]) => `- ${name}: ${ty(json(c.props), name)}\n  ${c.description}`);
  const fieldNotes = [...notes].map(([d, paths]) => `- ${paths.length > 2 ? `${paths[0]} (and ${paths.length - 1} more)` : paths.join(", ")}: ${d}`);
  return `## Components\n\n${defined.join("\n")}\n\n${lines.join("\n")}\n\n## Field notes\n\n${fieldNotes.join("\n")}`;
}

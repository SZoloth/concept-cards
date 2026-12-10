import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { z } from "zod";

// A card is a sequence of beats, one per screen. Each beat is one visual primitive and asks
// for at most one act. Text limits are hard caps: the model draws the idea, it doesn't write an essay.
const t = (max: number) => z.string().min(1).max(max);
const expr = t(120).describe("arithmetic in x: + - * / ^ ( ), numbers, min max abs sqrt log log2 log10 exp round floor ceil; a constant like \"40\" is fine");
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
          .describe("the learner's belief: in the \"Your model\" view only this part shows, full width, labeled with their word (e.g. \"Revenue\")"),
        param: param.optional().describe("a slider for x; parts and totals recompute live"),
        totals: z.array(z.object({ label: t(40), expr, accent: z.boolean().optional() })).max(2).optional().describe("big numbers under the bar, e.g. scaled to the whole company"),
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
            focus: z.string().optional().describe("node to outline in the Your model view; defaults to focus"),
            note: t(18).optional().describe("note on that node in the Your model view (e.g. \"$10M revenue?\", \"runs agents?\")"),
            edges: z.array(z.object({ from: z.string(), to: z.string(), label: t(22).describe("18 characters at most in new cards"), holds: z.boolean().optional().describe("true when this part of the belief is right; it is drawn plain, not as a mistake") })).max(5).optional().describe("required (at least one) for new cards: the learner's wiring, drawn instead of the real edges in the Your model view (e.g. app → agent: \"runs\"). Mark the parts that are true with holds: true"),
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
    Choice: {
      props: z.object({ role: z.enum(["predict", "check"]), question: t(200), options: z.array(choiceOption).min(2).max(4) }),
      description:
        "Multiple choice. role \"predict\": a guess before the reveal, mid-card. role \"check\": the retrieval test, exactly one, last; tests the idea in a NEW case and every wrong option names a misconception. Exactly one correct option.",
    },
};

export const catalog = defineCatalog(schema, { components, actions: {} });

type JS = { type?: string; properties?: Record<string, JS>; required?: string[]; items?: JS; enum?: string[]; maxLength?: number; minimum?: number; exclusiveMinimum?: number; maximum?: number; minItems?: number; maxItems?: number; description?: string; anyOf?: JS[] };
export function reference(): string {
  const notes = new Map<string, string[]>();
  const ty = (s: JS, path: string): string => {
    if (s.anyOf) s = s.anyOf.find((x) => x.type !== "null") ?? s;
    if (s.description) notes.set(s.description, [...(notes.get(s.description) ?? []), path]);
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
  const lines = Object.entries(components).map(([name, c]) => `- ${name}: ${ty(z.toJSONSchema(c.props, { io: "input" }) as JS, name)}\n  ${c.description}`);
  const fieldNotes = [...notes].map(([d, paths]) => `- ${paths.length > 2 ? `${paths[0]} (and ${paths.length - 1} more)` : paths.join(", ")}: ${d}`);
  return `## Components\n\n${lines.join("\n")}\n\n## Field notes\n\n${fieldNotes.join("\n")}`;
}

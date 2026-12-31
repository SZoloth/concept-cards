import { z } from "zod";

// A code check asks a developer one open question about a change they shipped: what happens, and why. The answer is
// proved by the recorded output of a real run. Files are code/<id>.json in the data folder, written only by `cards code`.
const t = (max: number) => z.string().min(1).max(max);
const sha = z.string().regex(/^[0-9a-f]{40}$/);

/** How a probe is started. The file is written into a throwaway checkout, run, and thrown away. */
export const RUNNERS = ["python", "node", "tsx", "go-test", "cargo-test", "ruby"] as const;
export const probe = z.object({
  runner: z.enum(RUNNERS),
  path: t(200).describe("where the probe file goes, relative to the repo root; a new file, never one the repo has"),
  source: t(6000).describe("the whole probe. It must print exactly one line that starts with CHECK: and then the answer"),
});
export type Probe = z.infer<typeof probe>;

/** What one run printed after "CHECK:", or why there is no answer. */
export const run = z.object({
  side: z.enum(["before", "after"]),
  ok: z.boolean(),
  output: z.string().max(2000),
  error: z.string().max(2000).optional(),
  ms: z.number().int().min(0),
});
export type Run = z.infer<typeof run>;

/** One open question with its evidence. The developer answers in their own words; the run is what proves the answer. */
export const question = z.object({
  ask: t(600).describe("a concrete situation a user or caller gets into, in plain words, then what happens and why"),
  answer: t(700).describe("what happens and what it means, written after the run; it says nothing the run or the changed lines don't show"),
  why: t(500).describe("the decision, condition or line that causes it, in one or two sentences"),
  code: t(1200).describe("the call that was run, as real code, shown beside the answer"),
  line: z.object({ file: t(300), start: z.number().int().min(1), text: t(600) }).describe("the lines that cause it, copied from the changed file"),
  probe,
  before: probe.optional().describe("the probe the old code ran, when a name or signature it uses changed"),
  runs: z.array(run).min(2),
}).refine((q) => { const a = q.runs.filter((r) => r.side === "after"); return a.length === 2 && a.every((r) => r.ok && r.output === a[0]!.output); }, "both runs on the changed code must print the same");
export type Question = z.infer<typeof question>;

export const codeCheck = z.object({
  id: z.string().regex(/^code--[a-z0-9]+(?:-[a-z0-9]+)*--[0-9a-f]{12}$/),
  repo: t(120).describe("the repository's folder name; no URL, because private code has none to share"),
  commit: sha,
  base: sha,
  title: t(200),
  area: z.object({ file: t(300), symbol: t(120).optional() }).describe("the changed code the check is about; the team map groups by it"),
  questions: z.union([z.tuple([question]), z.tuple([question, question])]).describe("the first is asked now; the second, about another behavior of the same change, after a miss. With no second, the first is asked again"),
  isolation: z.enum(["sandbox", "none"]).describe("whether the runs had no network and no access to the home folder"),
  createdAt: z.iso.datetime(),
});
export type CodeCheck = z.infer<typeof codeCheck>;

/** Which of a check's questions: 0 is asked first, 1 after a miss. */
export const variant = z.union([z.literal(0), z.literal(1)]);

/** What the app gets for the one screen of a code check. The app draws it; it never sees the probe. */
export type RunCheckProps = {
  title: string;
  file: string;
  symbol?: string;
  ask: string;
  /** Everything from here on is shown only after the answer. */
  answer: string;
  why: string;
  code: string;
  printed: string;
  line: { file: string; start: number; text: string };
  /** What the old code printed for the same call, when it differs; null when it gave nothing that can be compared. */
  before?: string | null;
  /** How the old code was called, when that is not the call on screen: a name or signature changed. */
  beforeCall?: string;
  /** True when the runs had no sandbox, so the screen can say so. */
  unsandboxed: boolean;
  /** True when this is the second question, asked about a week after a miss. */
  again: boolean;
};

/** How an answer in someone's own words compares with the proved one. Only "right" finishes a check. */
export const VERDICTS = ["right", "partly", "wrong"] as const;
export type Verdict = (typeof VERDICTS)[number];
/** What POST /api/code-answer returns. grade is null when no model could grade it, and the developer marks it themselves. */
export type CodeGrade = { verdict: Verdict; got: string; missed: string } | null;

/** What the learner said about a question after seeing its answer (code/flags.jsonl). The latest per question wins; null takes it back. */
export const FLAG_REASONS = ["unfair", "trivial", "wrong"] as const;
export const codeFlag = z.object({
  id: z.string().regex(/^code--[a-z0-9-]{1,80}$/),
  variant,
  reason: z.enum(FLAG_REASONS).nullable(),
  at: z.iso.datetime(),
});
export type CodeFlag = z.infer<typeof codeFlag>;

/** One row of the team map: names no one, and never says who missed or who has not answered. */
export type MapRow = { file: string; checks: number; explained: number };

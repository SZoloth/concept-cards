import { z } from "zod";

const t = (max: number) => z.string().trim().min(1).max(max);
/** One step of a worked explanation. The drawing stays put; each step moves it on and says why. */
export const step = z.object({
  label: t(24).describe("names the step (\"Orders pile up\")"),
  body: t(480).describe("two or three full sentences: what just changed in the drawing, and why"),
});
export const steps = z.array(step).min(2).max(5);
export type Step = z.infer<typeof step>;

/** What the learner did in a turn's drawing before answering. */
export const explored = z.object({
  moves: z.array(z.object({ control: t(60), value: z.string().max(60), at: z.number().int().min(0).describe("seconds after the turn opened") })).max(40),
  state: z.record(z.string().max(40), z.union([z.string().max(80), z.number(), z.boolean()])).optional().describe("where they left it, when the drawing says"),
});
export type Explored = z.infer<typeof explored>;

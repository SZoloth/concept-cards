import { z } from "zod";

const t = (max: number) => z.string().trim().min(1).max(max);
/** The long explanation, closed until the learner asks for it: a card's after its reveal, a tutor turn's beside the feedback. */
export const deeper = z.object({
  title: t(70).describe("the question it answers (\"Why does ordering more make it worse?\")"),
  sections: z.array(z.object({
    label: t(40).describe("what this part does: \"Why it swings\", \"Worked by hand\", \"Where it breaks\""),
    body: t(1200).describe("full sentences; a blank line starts a paragraph; **bold** and `code` work"),
    table: z.object({
      head: z.array(t(18)).min(2).max(5),
      rows: z.array(z.array(z.string().max(24))).min(1).max(10),
      caption: t(120).optional(),
    }).optional().describe("numbers worked step by step, one cell per column in head"),
  })).min(1).max(5),
}).superRefine((d, ctx) => d.sections.forEach((s, i) => s.table?.rows.forEach((r, n) => {
  if (r.length !== s.table!.head.length) ctx.addIssue({ code: "custom", path: ["sections", i, "table", "rows", n], message: `needs one cell per column in head (${s.table!.head.length})` });
})));
export type Deeper = z.infer<typeof deeper>;

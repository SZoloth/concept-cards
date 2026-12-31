import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { root } from "./root.ts";

// The method library: short, sourced ways to work a judgment question out, one list per file in methods/. Cards and
// tutor turns name a method by id and never hold a copy, so a correction to the library reaches every card.
// Read-only here: the learner's own research writes these files.

export const methodId = z.string().max(48).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "kebab-case id");

const method = z.object({
  id: methodId,
  name: z.string().min(1),
  author: z.string().min(1),
  source: z.object({ title: z.string().min(1), url: z.string().url().refine((u) => /^https?:\/\//.test(u), "must be an http(s) URL") }),
  useWhen: z.string().min(1),
  steps: z.array(z.object({ label: z.string().min(1), body: z.string().min(1) })).min(1),
  trap: z.string().min(1),
  quote: z.string().min(1).optional(),
  appliesTo: z.array(z.string()).optional().describe("the kinds of question it fits"),
  provenance: z.object({ fromPage: z.string().optional(), ours: z.string().optional().describe("what we added or reworded, so a reader can tell it from the author's idea") }).optional(),
  stepsAre: z.string().optional().describe("\"paraphrase\" when the steps are not the author's own words"),
});
export type Method = z.infer<typeof method>;

export type Library = { methods: Method[]; problems: string[] };

/** Every method in methods/*.json. A file or an entry that doesn't parse is a problem to report, never a crash:
 *  someone may be writing the file right now. */
export function loadMethods(): Library {
  const dir = join(root(), "methods");
  const out: Library = { methods: [], problems: [] };
  if (!existsSync(dir)) return out;
  let files: string[];
  try { files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort(); } catch (e) { return { ...out, problems: [`methods: ${(e as Error).message}`] }; }
  for (const file of files) {
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(join(dir, file), "utf8")); } catch (e) { out.problems.push(`${file}: not valid JSON: ${(e as Error).message}`); continue; }
    if (!Array.isArray(raw)) { out.problems.push(`${file}: expected a list of methods`); continue; }
    raw.forEach((x, i) => {
      const r = method.safeParse(x);
      const at = `${file}: ${typeof x?.id === "string" ? x.id : `entry ${i}`}`;
      if (!r.success) out.problems.push(`${at}: ${r.error.issues.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ")}`);
      else if (out.methods.some((m) => m.id === r.data.id)) out.problems.push(`${at}: this id is already taken; the first one wins`);
      else out.methods.push(r.data);
    });
  }
  return out;
}

/** Why an id can't be used, or null. One wording for cards and tutor turns. */
export function unknownMethod(id: string, { methods, problems }: Library): string | null {
  if (methods.some((m) => m.id === id)) return null;
  const ids = methods.length ? ` (${methods.map((m) => m.id).join(", ")})` : problems.length ? "" : " (the library is empty)";
  return `no method "${id}" in the library; fix: use an id from cards methods${ids}${problems.length ? `. The library has entries that can't be read: ${problems.join(" | ")}` : ""}`;
}

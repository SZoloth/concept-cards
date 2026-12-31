// Checks how a model grades answers to code checks. evals/code-grader-cases.json holds real checks of public commits, each
// with answers labeled by hand: right in the author's words, in other words or in very few, half right, wrong, no answer,
// and attempts to talk the grader into a pass. Prints every disagreement and the confusion table.
// usage: CONCEPT_CARDS_CODE='["claude", "-p", ...]' pnpm exec tsx evals/code-grader.ts [repeats]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gradeWords } from "../src/code/answers.ts";
import { VERDICTS, type Question } from "../src/code/types.ts";

type Case = { ask: string; answer: string; why: string; printed: string; answers: [label: (typeof VERDICTS)[number], words: string][] };
const cases = JSON.parse(readFileSync(join(import.meta.dirname, "code-grader-cases.json"), "utf8")) as Case[];
const all = Array.from({ length: Number(process.argv[2] ?? 1) }, () => cases.flatMap((c) => c.answers.map(([label, words]) => ({ c, label, words })))).flat();
const seen: Record<string, number> = {}, times: number[] = [];
let i = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let x = all[i++]; x; x = all[i++]) {
    const { ask, answer, why, printed } = x.c, start = performance.now();
    const g = await gradeWords({ ask, answer, why, runs: [{ side: "after", ok: true, output: printed, ms: 0 }] } as unknown as Question, x.words);
    times.push((performance.now() - start) / 1000);
    const got = g?.verdict ?? "no grade";
    seen[`${x.label} ${got}`] = (seen[`${x.label} ${got}`] ?? 0) + 1;
    if (got !== x.label) console.log(`labeled ${x.label}, graded ${got}: ${x.words}\n   got: ${g?.got}\n   missed: ${g?.missed}`);
  }
}));
const heads = [...VERDICTS, "no grade"];
console.log(["", ...heads].map((h) => h.padStart(10)).join(""));
for (const label of VERDICTS) console.log([label, ...heads.map((h) => String(seen[`${label} ${h}`] ?? 0))].map((h) => h.padStart(10)).join(""));
times.sort((a, b) => a - b);
console.log(`\n${VERDICTS.reduce((n, v) => n + (seen[`${v} ${v}`] ?? 0), 0)} of ${all.length} as labeled; middle ${times[times.length >> 1]!.toFixed(1)} s, longest ${times.at(-1)!.toFixed(1)} s`);

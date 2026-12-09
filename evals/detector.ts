// Runs skills/concept-cards/detector.md over the golden moments in fixtures/private (gitignored: real transcript excerpts) (label hidden) and judges each
// prediction against the label. Pass bar: 7 of 10.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const MODE = process.env.EVAL_MODE === "handoff" ? "handoff" : "cold";
const rubric = readFileSync(join(root, "skills/concept-cards/detector.md"), "utf8");
const golden: { id: string; concept: string; misconception: string; correct_model: string; context: string; kind: string; prompt_context?: string }[] =
  JSON.parse(readFileSync(join(root, "fixtures/private/golden.json"), "utf8"));

function claude(prompt: string): Promise<string> {
  return new Promise((ok, fail) => {
    const p = spawn("claude", ["-p", "--model", process.env.EVAL_MODEL ?? "sonnet", "--output-format", "text"], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => (code === 0 ? ok(out) : fail(new Error(err || `exit ${code}`))));
    p.stdin.end(prompt);
  });
}
// Models sometimes correct themselves mid-answer; the last complete flat object wins.
function lastJson(s: string) {
  for (let i = s.lastIndexOf("{"); i >= 0; i = s.lastIndexOf("{", i - 1)) {
    try { return JSON.parse(s.slice(i, s.indexOf("}", i) + 1)); } catch {}
    if (i === 0) break;
  }
  throw new Error(`no JSON in: ${s.slice(0, 200)}`);
}

async function one(g: (typeof golden)[number]) {
  // cold: what a passive scanner sees. handoff: what socratic-tutor knows, i.e. also the answer it expected (never the misconception label).
  const expected = MODE === "handoff" ? `\n\nThe answer the tutor expected:\n${g.correct_model}` : "";
  const pred = lastJson(await claude(`${rubric}\n\n---\nWhat the assistant said just before:\n${g.prompt_context ?? "(nothing)"}${expected}\n\nThe learner's words:\n${g.context}`));
  const verdict = lastJson(
    await claude(`You grade a misconception detector. Answer with JSON only: {"match": true|false, "reason": "..."}.
match is true when the predicted concept and misconception point at the same underlying idea as the label, even if worded differently. A prediction that names a broader or adjacent idea, or a verdict of "none", is false.

Label concept: ${g.concept}
Label misconception: ${g.misconception}

Predicted verdict: ${pred.verdict}
Predicted concept: ${pred.concept}
Predicted misconception: ${pred.misconception}`),
  );
  return { id: g.id, kind: g.kind, pred, match: verdict.match === true, reason: verdict.reason };
}

const results = [];
for (let i = 0; i < golden.length; i += 5) results.push(...(await Promise.all(golden.slice(i, i + 5).map(one))));
mkdirSync(join(root, "evals/out"), { recursive: true });
writeFileSync(join(root, `evals/out/detector-${MODE}.json`), JSON.stringify(results, null, 2));
for (const r of results) console.log(`${r.match ? "✓" : "✗"} ${r.id.padEnd(48)} ${r.pred.verdict}/${r.pred.confidence}  ${r.pred.concept}`);
const score = results.filter((r) => r.match).length;
console.log(`\n${MODE}: ${score}/${results.length} matched (bar: 7)`);
process.exit(score >= 7 ? 0 : 1);

// Checks the own-words grader against a real model: three known-good and three known-bad answers on the public
// example cards (evals/grader-cases.json) go through the explainer command, and each verdict is compared with the
// expected one. An exact match passes; "partly" is a soft result either way; the opposite verdict fails.
// usage: CONCEPT_CARDS_EXPLAIN='["ask", "fast"]' ASK_CALLER=concept-cards-grader-eval pnpm exec tsx evals/grader.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCard } from "../src/card.ts";
import { explainer, gradePrompt, parseGrade, runExplainer } from "../src/explain.ts";

const here = import.meta.dirname;
const cmd = explainer();
if (!cmd) {
  console.error("set CONCEPT_CARDS_EXPLAIN to the grader command, as JSON, e.g. '[\"ask\", \"fast\"]'");
  process.exit(2);
}
const { cases } = JSON.parse(readFileSync(join(here, "grader-cases.json"), "utf8")) as { cases: { cardId: string; expect: "right" | "wrong"; answer: string }[] };
let hard = 0, soft = 0;
for (const c of cases) {
  const r = parseCard(JSON.parse(readFileSync(join(here, `../examples/${c.cardId}.json`), "utf8")));
  if (!r.ok) throw new Error(`${c.cardId}: ${r.errors.join("; ")}`);
  const card = r.card;
  const t0 = Date.now();
  let verdict = "error", note = "";
  try {
    const g = parseGrade(await runExplainer(cmd, gradePrompt({ concept: card.concept, correct: card.correct, misconceptions: card.misconceptions.map((m) => m.statement), question: "Say the idea in your own words.", answer: c.answer }), 90_000));
    verdict = g.verdict;
    note = g.missed || g.got;
  } catch (e) {
    note = (e as Error).message;
  }
  const pass = verdict === c.expect;
  const partial = verdict === "partly";
  if (pass) hard++;
  else if (partial) soft++;
  console.log(`${pass ? "PASS" : partial ? "SOFT" : "FAIL"}  ${c.cardId.padEnd(28)} expect ${c.expect.padEnd(5)} got ${verdict.padEnd(6)} ${((Date.now() - t0) / 1000).toFixed(1)}s  ${note}`);
}
console.log(`\n${hard}/${cases.length} as expected${soft ? `, ${soft} called partly` : ""}`);
process.exit(hard + soft === cases.length ? 0 : 1);

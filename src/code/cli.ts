import { CODE_USAGE } from "../args.ts";
import { loadReviews, type Review } from "../store.ts";
import { plain } from "../format.ts";
import { changedFiles, commitsIn, isAncestor, resolveChange } from "./git.ts";
import { agentPrompt } from "./prompts.ts";
import { loadRunConfig, NoSandbox, openBench } from "./run.ts";
import { bare, BARE, beforeText, build, fateOf, lineOf, make, newWords, seal, tryProbe, unvouched, UNSANDBOXED, type Entry, type Made } from "./make.ts";
import { codeMap, loadCodeChecks, logFate, repoPaths, report, restoreCheck, retireCheck, retiredIds, shareExplained, storedIds, writeCheck } from "./store.ts";
import { doneAt, oldCall, printedBy } from "./schedule.ts";
import { probe, question, type CodeCheck, type Question } from "./types.ts";
import { z } from "zod";

type Cli = { args: string[]; flag: (n: string) => boolean; opt: (n: string) => string | undefined; die: (msg: string, code?: number) => never; readInput: (src: string) => string };
// Titles, paths and outputs come from other people's commits and programs, so nothing here prints without plain().
const err = (s: string) => void process.stderr.write(`${plain(s)}\n`);
const out = (s: string) => console.log(plain(s));
const print = (v: unknown) => out(JSON.stringify(v, null, 2));

export async function code(given: Cli) {
  const cli: Cli = { ...given, die: (msg, exit) => given.die(plain(msg), exit) };
  const [sub, ...args] = cli.args;
  const dir = cli.opt("repo") ?? process.cwd();
  const json = cli.flag("json");
  const only = (n: number, usage: string) => { if (args.length > n) cli.die(`usage: cards code ${usage}`, 2); };
  const attempt = <T>(f: () => T, exit = 3): T => { try { return f(); } catch (e) { return cli.die(`✗ ${(e as Error).message}`, exit); } };
  switch (sub) {
    case "make": {
      only(1, "make [rev]");
      attempt(() => resolveChange(dir, args[0]), 2);
      let m: Made;
      try { m = await make({ dir, rev: args[0], dry: cli.flag("dry"), envFile: cli.opt("env"), unsandboxed: cli.flag("unsandboxed"), say: err }); } catch (e) { return cli.die(`✗ ${(e as Error).message}`, 3); }
      if (json) return print({ check: m.check, reason: m.reason ?? null, note: m.note ?? null, isolation: m.isolation, ...m.usage, seconds: m.seconds, candidates: m.entries.map(brief) });
      if (!m.check) return out(`No check for ${m.change.commit.slice(0, 7)} ${m.change.title}\n  ${m.note}`);
      out(show(m.check));
      out(cli.flag("dry") ? "\nNot saved (--dry)." : `\n${m.stored} ${m.check.id}\nAnswer it: cards open ${m.check.id}`);
      return;
    }
    case "prompt": return out(agentPrompt());
    case "add": {
      if (args.length !== 1) cli.die("usage: cards code add <file.json|->", 2);
      return add(cli, args[0]!, dir, json);
    }
    case "list": {
      const { checks, invalid } = loadCodeChecks();
      const reviews = loadReviews();
      const rows = checks.map((c) => ({ id: c.id, repo: c.repo, commit: c.commit.slice(0, 7), title: c.title, file: c.area.file, symbol: c.area.symbol ?? null, questions: c.questions.length, state: stateOf(c, reviews) }));
      const retired = retiredIds();
      if (json) return print({ checks: rows, invalid, retired });
      if (!rows.length && !invalid.length && !retired.length) return out("No code checks yet. Make one: cards code make");
      for (const r of rows) out(`${r.id}  ${r.state}\n  ${r.repo} ${r.commit} ${r.title}\n  ${r.file}${r.symbol ? ` · ${r.symbol}` : ""}`);
      for (const i of invalid) out(`✗ ${i.file}: ${i.errors.join("; ")}`);
      if (retired.length) out(`Retired (cards code restore <id> brings one back):\n${retired.map((id) => `  ${id}`).join("\n")}`);
      if (invalid.length) process.exitCode = 1;
      return;
    }
    case "retire": {
      if (!args.length) cli.die("usage: cards code retire <id>...", 2);
      const stored = storedIds();
      for (const id of args) if (!stored.includes(id)) cli.die(`✗ no code check "${id}"; see cards code list. Nothing was changed`);
      for (const id of args) { retireCheck(id); out(`retired ${id}`); }
      return;
    }
    case "restore": {
      if (!args.length) cli.die("usage: cards code restore <id>...", 2);
      const retired = retiredIds();
      for (const id of args) if (!retired.includes(id)) cli.die(`✗ no retired check "${id}"; see cards code list. Nothing was changed`);
      for (const id of args) { attempt(() => restoreCheck(id), 1); out(`restored ${id}`); }
      return;
    }
    case "recheck": { only(0, "recheck"); return recheck(cli, dir, json); }
    case "share": {
      only(0, "share");
      const c = attempt(() => resolveChange(dir), 2);
      const s = attempt(() => shareExplained(c.repo), 1);
      if (json) return print(s);
      if (!s.shared) out("Nothing to share yet: no check in this repo is explained.");
      else out(`${s.path}\nLists ${s.shared} explained check${s.shared === 1 ? "" : "s"}. No misses, no unanswered checks, no name. Commit it when you're ready; git records who committed it.`);
      if (s.held) out(`${s.held} answered in the last hour ${s.held === 1 ? "waits" : "wait"}: you can still mark ${s.held === 1 ? "it" : "them"} differently.`);
      return;
    }
    case "map": {
      only(0, "map");
      const rows = codeMap(cli.opt("repo") ? attempt(() => resolveChange(dir), 2).repo : undefined);
      if (json) return print({ rows });
      if (!rows.length) return out("No checks yet. Make one: cards code make");
      for (const r of rows) out(`${r.file}  ${r.explained ? `${r.explained} of ${r.checks} explained` : "No one yet"}`);
      return;
    }
    case "report": {
      only(0, "report");
      const r = report();
      if (json) return print(r);
      const tally = (t: typeof r.first) => (t.wrongShare === null ? "no answers yet" : `${t.right} right, ${t.partly} partly, ${t.wrong} wrong (${Math.round(t.wrongShare * 100)}% wrong)`);
      out([
        `Checks made: ${r.checks}`, `Answered: ${r.answered}`,
        `First answers: ${tally(r.first)}`, `  leaving out flagged questions: ${tally(r.firstWithoutFlagged)}`,
        `Answers after a miss: ${tally(r.second)}`, `Answers after the first week: ${r.afterWeekOne}`,
        `Marked by yourself, not by a model: ${r.selfMarked}`,
        `Middle answer time: ${r.medianMs === null ? "none yet" : `${(r.medianMs / 1000).toFixed(1)} s`}`,
        `Flagged: ${r.flagged.unfair} unfair, ${r.flagged.trivial} trivial, ${r.flagged.wrong} wrong`,
        `Candidates dropped: ${Object.entries(r.dropped).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ") || "none"}`,
      ].join("\n"));
      return;
    }
    default: cli.die(sub ? `unknown command "${sub}"\n\n${CODE_USAGE}` : CODE_USAGE, 2);
  }
}

/** Where a check stands. */
const stateOf = (c: CodeCheck, reviews: Review[]) => (doneAt(c.id, reviews) ? "explained" : reviews.some((r) => r.cardId === c.id) ? "comes back" : "new");

const brief = ({ id, c, t, guess, verdict }: Entry) => ({ id, ask: c.question, output: t.output ?? null, before: t.before?.ok ? t.before.output : null, beforeError: t.before && !t.before.ok ? (t.before.error ?? "").slice(-300) : null, adapted: !!t.oldProbe, guess: guess ?? null, central: verdict?.central ?? null, note: verdict?.note ?? null, drop: t.drop ?? null, detail: t.detail ?? null });

export function show(c: CodeCheck): string {
  const one = (q: Question) => {
    const before = q.runs.find((r) => r.side === "before" && r.ok)?.output, printed = printedBy(q);
    return [`  ${q.ask}`, "", `  ${q.answer}`, `  ${q.why}`, "", ...q.code.split("\n").map((l) => `    ${l}`), `  It printed: ${printed}`,
      before === undefined ? "  Before this change: this check can't say what the old code did" : `  Before this change: ${before === printed ? "the same" : before}${oldCall(q) ? `, called as ${oldCall(q)!.replaceAll("\n", " ")}` : ""}`,
      "", `  ${q.line.file}:${q.line.start}`, ...q.line.text.split("\n").map((l) => `    ${l}`)].join("\n");
  };
  return [`${c.title}`, `${c.area.file}${c.area.symbol ? ` · ${c.area.symbol}` : ""}`, "", one(c.questions[0]), ...c.questions.slice(1).flatMap((q) => ["", "After a miss:", "", one(q)])].join("\n");
}

const { ask, answer, why } = question.shape;
const added = z.object({
  rev: z.string().optional(), file: z.string(), symbol: z.string().min(1).max(120).optional(),
  questions: z.array(z.object({ ask, probe, answer: answer.optional(), why: why.optional(), line: z.object({ file: z.string(), start: z.number().int().min(1), end: z.number().int().min(1) }).optional(), saw: z.string().optional() })).min(1).max(2),
});

/** An agent's own question. The first time, it only learns what its probe printed. It writes the answer from that, and the
 *  question is stored when a new run still prints what the answer was written from. */
async function add(cli: Cli, src: string, dir: string, json: boolean) {
  let raw: unknown;
  try { raw = JSON.parse(cli.readInput(src)); } catch (e) { return cli.die(`✗ ${(e as Error).message}`); }
  const r = added.safeParse(raw);
  if (!r.success) return cli.die(`✗ ${r.error.issues.map((i) => `${i.path.join(".") || "check"}: ${i.message}`).join("\n  ")}`);
  const given = r.data, problems: string[] = [], ran: { printed: string; before: string }[] = [], questions: Question[] = [];
  let result: { check: CodeCheck; outcome: string } | undefined;
  try {
    const change = resolveChange(dir, given.rev), files = changedFiles(change);
    const bench = openBench(change, loadRunConfig(change.repo, cli.opt("env")), cli.flag("unsandboxed")), fresh = newWords(change, files);
    try {
      if (bench.isolation === "none") err(UNSANDBOXED);
      if (!files.some((f) => f.path === given.file)) problems.push(`file "${given.file}" is not a file this change touched; it touched ${files.map((f) => f.path).join(", ") || "none it can show"}`);
      const tried = [];
      for (const [i, q] of given.questions.entries()) {
        const t = unvouched(await tryProbe(bench, q.probe, fresh)), no = (why: string) => void problems.push(`question ${i + 1}: ${why}`);
        if (!t.drop && bare(t)) Object.assign(t, { drop: "empty", detail: BARE });
        tried.push(t);
        if (t.drop) { no(t.detail ?? t.drop); continue; }
        ran.push({ printed: t.output!, before: beforeText(t) });
        const said = `it printed ${t.output}\n    the code before the change: ${beforeText(t)}`;
        if (!q.answer || !q.why || !q.line || q.saw === undefined) { no(`${said}\n    Write answer, why and line from that, put what it printed in saw, and add it again`); continue; }
        if (q.saw.trim() !== t.output) { no(`${said}\n    but the answer was written from ${q.saw}. Write it from what was printed`); continue; }
        const at = lineOf(change, files, q.line);
        if ("error" in at) no(at.error); else questions.push(build(t, { ask: q.ask, answer: q.answer, why: q.why, line: at.line }));
      }
      const kept = !problems.length;
      tried.forEach((t, i) => logFate(fateOf(change, "add", `agent ${i + 1}`, given.questions[i]!.ask, t, kept)));
      if (kept) { const [q1, q2] = questions; const check = seal(change, { file: given.file, ...(given.symbol ? { symbol: given.symbol } : {}) }, q2 ? [q1!, q2] : [q1!], bench.isolation); result = { check, outcome: writeCheck(check, change.repo) }; }
    } finally { bench.close(); }
  } catch (e) { return cli.die(`✗ ${(e as Error).message}`, 3); }
  if (json) print({ ok: !!result, id: result?.check.id ?? null, outcome: result?.outcome ?? null, ran, problems });
  else if (result) out(`${show(result.check)}\n\n${result.outcome} ${result.check.id}`);
  else err(`✗ not added\n${problems.map((p) => `  ${p}`).join("\n")}`);
  if (!result) process.exitCode = 1;
}

/** Runs stored probes on today's code. An answer that changed, or a probe that only the new code breaks, retires the check.
 *  A check whose change is not in the branch checked out now is not run: other code there says nothing about it. */
async function recheck(cli: Cli, dir: string, json: boolean) {
  const all = loadCodeChecks().checks, here = cli.opt("repo") !== undefined;
  const repos = (here ? [resolveChange(dir).repo] : repoPaths().map((r) => r.path)).map((path) => ({ path, has: commitsIn(path, all.map((c) => c.commit)) }));
  const checks = here ? all.filter((c) => repos[0]!.has.has(c.commit)) : all;
  const rows: { id: string; result: "same" | "retired" | "not run" | "could not run"; detail?: string }[] = [];
  for (const c of checks) {
    const homes = repos.filter((r) => r.has.has(c.commit)).map((r) => r.path);
    if (!homes.length) { rows.push({ id: c.id, result: "could not run", detail: `no repo here has its commit ${c.commit.slice(0, 7)} (${c.repo}); pass --repo` }); continue; }
    const path = homes.find((p) => isAncestor(p, c.commit, "HEAD"));
    if (!path) { rows.push({ id: c.id, result: "not run", detail: `the branch checked out in ${homes[0]} does not have this change` }); continue; }
    try {
      const row = await rerun(cli, c, path);
      if (row.result === "retired") retireCheck(c.id);
      rows.push({ id: c.id, ...row });
    } catch (e) {
      if (e instanceof NoSandbox) return cli.die(`✗ ${e.message}`, 3);
      rows.push({ id: c.id, result: "could not run", detail: (e as Error).message });
    }
  }
  if (json) print(rows);
  else if (!rows.length) out("No code checks to run.");
  else for (const r of rows) out(`${r.result.padEnd(14)} ${r.id}${r.detail ? `  (${r.detail})` : ""}`);
  if (rows.some((r) => r.result === "could not run")) process.exitCode = 1;
}

async function rerun(cli: Cli, c: CodeCheck, path: string): Promise<{ result: "same" | "retired" | "could not run"; detail?: string }> {
  const bench = openBench({ repo: path, commit: resolveChange(path).commit, base: c.commit }, loadRunConfig(path, cli.opt("env")), cli.flag("unsandboxed"));
  try {
    for (const q of c.questions) {
      const answer = printedBy(q);
      const now = await bench.run(q.probe, "after");
      if (now.ok && now.output === answer) continue;
      // If the original commit no longer runs either, the machine changed, not the code.
      const then = await bench.run(q.probe, "before");
      if (!then.ok || then.output !== answer) return { result: "could not run", detail: (then.error ?? now.error ?? "").split("\n")[0] };
      const again = await bench.run(q.probe, "after", 1);
      if (again.ok !== now.ok || again.output !== now.output) return { result: "could not run", detail: "today's code gives a different answer each time" };
      return { result: "retired", detail: now.ok ? `it was ${answer}, now ${now.output}` : "the code it asks about no longer runs this way" };
    }
    return { result: "same" };
  } finally { bench.close(); }
}

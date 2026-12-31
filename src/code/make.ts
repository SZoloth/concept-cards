import { dirname, extname, join } from "node:path";
import { errorsIn } from "./caught.ts";
import { changedFiles, fileAt, hasCode, LANGS, oldFiles, resolveChange, surroundings, usesRepo, type Change, type FileView } from "./git.ts";
import { MAX_CALLS, ModelError, openModel, orNull, Spent, UnreadableReply, type Model, type Usage } from "./model.ts";
import { adaptPrompt, factPrompt, facts, final, finalPrompt, guesses, guessPrompt, judgePrompt, judgment, probes, proposal, proposePrompt, repairPrompt, sharperPrompt, SIDES, type Candidate, type Checked, type Evidence, type Item, type Judged, type Material } from "./prompts.ts";
import { loadRunConfig, openBench, type Bench, type RunResult } from "./run.ts";
import { logFate, logMake, sealCheck, writeCheck, type Drop, type Fate } from "./store.ts";
import { question, type CodeCheck, type Probe, type Question, type Run } from "./types.ts";

export type Say = (line: string) => void;

/** One probe, with everything its runs showed. A drop reason ends it; nothing is thrown away silently.
 *  `before` is what the old code did, and is not ok while that is unknown; `oldProbe` is the probe it needed, when it needed its own. */
export type Tried = { probe: Probe; code: string; runs: RunResult[]; output?: string; before?: RunResult; oldProbe?: Probe; drop?: Drop; detail?: string };
export type Entry = { id: string; c: Candidate; t: Tried; guess?: string; verdict?: Judged };
const CODE_MAX = 1200;

/** The lines between show:start and show:end, with their common indent removed. They are cut from the probe, never written apart from it, so the code on screen is the code that ran. */
export function shown(source: string): { code: string } | { error: string } {
  const out: string[] = [];
  let on = false, marks = 0;
  for (const line of source.split("\n")) {
    const m = /^\s*(?:#|\/\/)\s*show:(start|end)\s*$/.exec(line);
    if (m) { if ((m[1] === "start") === on) return { error: "show:start and show:end must come in pairs" }; on = !on; marks++; continue; }
    if (on) out.push(line.replace(/\s+$/, "").replaceAll("\t", "    "));
  }
  if (on || !marks) return { error: "mark the shown lines with show:start and show:end comments" };
  while (out.length && !out[0]!.trim()) out.shift();
  while (out.length && !out.at(-1)!.trim()) out.pop();
  const indent = Math.min(...out.filter((l) => l.trim()).map((l) => /^ */.exec(l)![0].length));
  const code = out.map((l) => l.slice(indent)).join("\n");
  if (!code.trim()) return { error: "no code between show:start and show:end" };
  if (code.length > CODE_MAX) return { error: `the shown code is ${code.length} characters; at most ${CODE_MAX}` };
  if (/CHECK:/.test(code)) return { error: "keep the CHECK: line outside the shown lines" };
  return { code };
}

export async function tryProbe(bench: Bench, probe: Probe, fresh = new Set<string>()): Promise<Tried> {
  const s = shown(probe.source);
  const t: Tried = { probe, code: "code" in s ? s.code : "", runs: [] };
  const problem = "error" in s ? s.error : bench.problem(probe);
  if (problem) return { ...t, drop: "bad-candidate", detail: problem };
  const one = await bench.run(probe, "after", 0);
  t.runs.push(one);
  if (!one.ok) return { ...t, output: one.output || undefined, drop: one.reason, detail: one.error };
  const [two, before] = await Promise.all([bench.run(probe, "after", 1), runOld(bench, probe, fresh)]);
  t.runs.push(two);
  if (!two.ok || two.output !== one.output) return { ...t, drop: "flaky", detail: two.ok ? `first ${one.output}, then ${two.output}` : `worked once, then: ${two.error}` };
  return withOld({ ...t, output: one.output }, before);
}

const withOld = (t: Tried, before: RunResult, oldProbe?: Probe): Tried => ({ ...t, before, runs: [...t.runs.filter((r) => r.side === "after"), before], ...(oldProbe ? { oldProbe } : {}) });
const unknown = (r: RunResult, why: string): RunResult => ({ side: r.side, ok: false, output: "", error: why, ms: r.ms });
const UNFAIR = "the old code did not get the same question";
const oldError = (t: Tried) => !!t.before?.ok && errorsIn(t.before.output, (t.oldProbe ?? t.probe).source).length > 0;
/** An error of the old code can come from a call it never knew, so it counts only when someone vouches for the comparison. */
export const unvouched = (t: Tried): Tried => (oldError(t) ? withOld(t, unknown(t.before!, UNFAIR)) : t);

/** The old result, with a checker's word on the comparison. A value that the very same probe printed stands until the checker
 *  names what the two sides got that differs. An error, or a probe written again for the old code, stands only on a yes. */
const compared = (t: Tried, j: Checked): Tried =>
  t.before?.ok && (t.oldProbe || oldError(t) ? j.old_run_fair !== true : j.old_run_fair === false && !!j.old_run_differs) ? withOld(t, unknown(t.before, UNFAIR)) : t;

const EMPTY = /^(\[\]|\{\}|""|''|null|None|nil|<nil>|undefined|0|\(\))$/;
/** An empty answer is also what a probe prints when its own setup never worked, unless the old code got something out of it. */
export const bare = (t: Tried) => EMPTY.test(t.output!) && !(t.before?.ok && !EMPTY.test(t.before.output) && !oldError(t));
export const BARE = "the answer is empty, and so is what the old code gave, so nothing shows that the setup worked; print the other case beside it";

/** Every word the change brought into the code: names, options and fields the old code never had. */
export function newWords(change: Change, files: FileView[]): Set<string> {
  const words = (s: string) => s.match(/[A-Za-z_$][\w$]{3,}/g) ?? [];
  const had = new Set(oldFiles(change).flatMap((f) => words(f.text)));
  return new Set(files.filter((f) => f.role === "source").flatMap((f) => words(fileAt(change, f.path) ?? "")).filter((w) => !had.has(w)));
}
const BRANCHES = /\b(if|elif|unless|when|case|match|switch|and|or)\b|\s\?\s|&&|\|\|/;
/** The probe without the lines on screen: its stubs and helpers. */
const offScreen = (source: string) => { let on = false; return source.split("\n").filter((l) => { const m = /show:(start|end)\s*$/.exec(l); if (m) on = m[1] === "start"; return !m && !on; }); };

/** What the old code printed, twice, or "unknown" when it says something about the probe and not about what the old code did. */
async function runOld(bench: Bench, probe: Probe, fresh: Set<string>): Promise<RunResult> {
  const one = await bench.run(probe, "before", 0);
  if (!one.ok) return one;
  const two = await bench.run(probe, "before", 1);
  if (two.output !== one.output) return unknown(one, "the old code gives another answer each time");
  // A stub that picks its answer by a word only the new code knows gave the old code an answer it would never have had.
  const own = new Set([...probe.source.matchAll(/^\s*(?:(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*:?=(?!=)/gm)].map((m) => m[1]!));
  const word = offScreen(probe.source).filter((l) => BRANCHES.test(l)).flatMap((l) => l.match(/[A-Za-z_$][\w$]{3,}/g) ?? []).find((w) => fresh.has(w) && !own.has(w) && !BRANCHES.test(w));
  return word === undefined ? one : unknown(one, `the probe takes another path depending on "${word}", which only the new code has`);
}

/** Whether a probe rewritten for the old code still asks the same: it prints its answer the same way, passes the same values
 *  on screen, and calls the repo's code instead of its own. */
export function sameQuestion(change: Change, source: string, old: string): boolean {
  const values = (s: string) => { const c = shown(s); return "error" in c ? null : JSON.stringify((c.code.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?<![\w.])\d[\w.]*/g) ?? []).sort()); };
  return printed(old) === printed(source) && values(old) !== null && values(old) === values(source) && usesRepo(change, change.base, old);
}

const printed = (source: string) => source.split("\n").filter((l) => l.includes("CHECK:")).map((l) => l.trim()).join(" or ").slice(0, 400);

const reason = (r: RunResult) => (r.error ?? "").trim().split("\n").filter((l) => !l.startsWith("(exit")).at(-1)?.trim().slice(0, 200) ?? "";
export const beforeText = (t: Tried) => (!t.before ? "unknown: not run" : t.before.ok ? (t.before.output === t.output ? `the same result, ${t.before.output}` : t.before.output) : `unknown: ${reason(t.before) || "it did not run"}`);

/** The lines that cause an answer, copied from git rather than from a reply. At least one of them has to be the change's,
 *  unless a checker found the cause in code the change left alone. */
export function lineOf(change: Change, files: FileView[], at: { file: string; start: number; end: number }, anywhere = false): { line: Question["line"] } | { error: string } {
  const view = files.find((f) => f.path === at.file);
  if (!view) return { error: `line.file "${at.file}" is not a file this change touched` };
  const src = (fileAt(change, at.file) ?? "").replace(/\n$/, "").split("\n");
  const start = Math.max(1, Math.min(at.start, at.end)), end = Math.min(src.length, Math.max(at.start, at.end), start + 11);
  if (start > src.length) return { error: `line ${start} is past the end of ${at.file}` };
  if (!anywhere && !Array.from({ length: end - start + 1 }, (_, i) => start + i).some((n) => view.touched.has(n))) return { error: `lines ${start}-${end} of ${at.file} are not lines this change touched` };
  const kept: string[] = [];
  for (const l of src.slice(start - 1, end)) { if ([...kept, l].join("\n").length > 600) break; kept.push(l.replace(/\s+$/, "")); }
  if (!kept.join("").trim()) return { error: `lines ${start}-${end} of ${at.file} are blank or too long to show` };
  return { line: { file: at.file, start, text: kept.join("\n") } };
}

export function build(t: Tried, x: Pick<Question, "ask" | "answer" | "why" | "line">): Question {
  const run = ({ side, ok, output, error, ms }: RunResult): Run => ({ side, ok, output: ok ? output : "", ...(error ? { error: error.slice(-500) } : {}), ms });
  return question.parse({ ...x, code: t.code, probe: t.probe, ...(t.oldProbe && t.before?.ok ? { before: t.oldProbe } : {}), runs: t.runs.map(run) });
}

export function seal(change: Change, area: CodeCheck["area"], questions: CodeCheck["questions"], isolation: Bench["isolation"]): CodeCheck {
  return sealCheck({ repo: change.name, commit: change.commit, base: change.base, title: change.title, area, questions, isolation, createdAt: new Date().toISOString() });
}

export const fateOf = (change: Change, via: Fate["via"], id: string, ask: string, t: Tried, kept: boolean, more: Partial<Fate> = {}): Fate => ({
  type: "candidate", at: new Date().toISOString(), via, commit: change.commit, repo: change.name, candidate: id, ask,
  ...(t.code ? { code: t.code } : {}), ...(t.output !== undefined ? { printed: t.output } : {}), ...(t.before?.ok ? { before: t.before.output } : {}), ...more,
  kept, ...(kept ? {} : { drop: t.drop ?? "not-picked" }), ...(t.detail ? { detail: t.detail.slice(-600) } : {}),
});

const RUNNER_FOR = { python: ["python"], js: ["node", "tsx"], go: ["go-test"], rust: ["cargo-test"], ruby: ["ruby"] } as const;
function runnersFor(files: FileView[]): string {
  const langs = [...new Set(files.filter((f) => f.role === "source").map((f) => LANGS[extname(f.path).toLowerCase()]!))];
  const ts = files.some((f) => /\.[mc]?tsx?$/.test(f.path));
  return `Runners that fit this change: ${langs.flatMap((l) => (l === "js" && ts ? ["tsx"] : RUNNER_FOR[l])).join(", ")}.`;
}

/** The packages the changed files import that are not installed here, so no candidate is spent on finding out. */
async function missingHere(bench: Bench, change: Change, files: FileView[]): Promise<string[]> {
  const of = (ext: RegExp, ...forms: RegExp[]) => [...new Set(files.filter((f) => f.role === "source" && ext.test(f.path)).flatMap((f) => { const text = fileAt(change, f.path) ?? ""; return forms.flatMap((r) => [...text.matchAll(r)].map((m) => m[1]!)); }))].slice(0, 60);
  const say = async (p: Probe) => { if (bench.problem(p)) return []; const r = await bench.run(p, "after"); return r.ok && r.output !== "none" ? r.output.split(" ") : []; };
  const py = of(/\.py$/, /^[ \t]*import[ \t]+([A-Za-z_]\w*)/gm, /^[ \t]*from[ \t]+([A-Za-z_]\w*)[\w.]*[ \t]+import\b/gm), js = of(/\.[mc]?[jt]sx?$/, /\bfrom\s*["']([^."'/][^"']*)["']/g, /\b(?:require|import)\(\s*["']([^."'/][^"']*)["']\s*\)/g).filter((n) => /^[@\w][\w@./:-]*$/.test(n));
  return [
    ...(py.length ? await say({ runner: "python", path: "concept_check_packages.py", source: `import importlib.util as u\ndef gone(n):\n    try: return u.find_spec(n) is None\n    except Exception: return False\nout = ""\nfor n in ${JSON.stringify(py)}:\n    if gone(n) and len(out) + len(n) < 150: out += " " + n\nprint("CHECK:", out.strip() or "none")\n` }) : []),
    ...(js.length ? await say({ runner: "node", path: "concept_check_packages.mjs", source: `import { createRequire } from "node:module";\nconst r = createRequire(import.meta.url); let out = "";\nfor (const n of ${JSON.stringify(js)}) { let gone = false; try { r.resolve(n); } catch (e) { gone = e.code === "MODULE_NOT_FOUND" && !r.resolve.paths(n)?.some((p) => r("node:fs").existsSync(p + "/" + n.split("/").slice(0, n[0] === "@" ? 2 : 1).join("/"))); } if (gone && out.length + n.length < 150) out += " " + n; }\nconsole.log("CHECK:", out.trim() || "none");\n` }) : []),
  ];
}

/** A run that does nothing but build, so the first answer doesn't wait for every dependency to compile. */
function warm(bench: Bench, change: Change, files: FileView[]) {
  const main = files.find((f) => f.role === "source")!, dir = dirname(main.path);
  const pkg = /^package (\w+)/m.exec(fileAt(change, main.path) ?? "")?.[1];
  let crate = dir;
  while (crate !== "." && fileAt(change, join(crate, "Cargo.toml")) === null) crate = dirname(crate);
  const p: Probe | null = main.path.endsWith(".go") && pkg ? { runner: "go-test", path: join(dir, "concept_check_warm_test.go"), source: `package ${pkg}\nimport "testing"\nfunc TestConceptCheckWarm(t *testing.T) { println("CHECK: 1") }\n` }
    : main.path.endsWith(".rs") ? { runner: "cargo-test", path: join(crate, "tests/concept_check_warm.rs"), source: `#[test]\nfn concept_check_warm() { println!("CHECK: 1"); }\n` } : null;
  if (p && !bench.problem(p)) for (const side of ["after", "before"] as const) void bench.run(p, side).catch(() => {});
}

export type Made = { change: Change; check: CodeCheck | null; reason?: string; note?: string; entries: Entry[]; usage: Usage; seconds: number; isolation: Bench["isolation"] | null; stored?: "created" | "unchanged" };
/** How central a behavior must be to be worth a second question, on the judge's scale of 10. */
const CENTRAL = 5;
/** Seconds into a run after which no optional step starts: sharper questions, or the next best one. */
const ROUND_UNTIL = 240, NEXT_UNTIL = 420;
/** Seconds after which the second round is given up, and after which everything is. A first build may take 240 of them. */
const ROUND_ENDS = 420, ENDS = 600;
/** Calls the second round leaves for wording and checking the question it already has, each with one reply to correct. */
const TO_FINISH = 4;
export const UNSANDBOXED = "⚠ --unsandboxed: probes run with your account's access to files and the network";

export async function make(opts: { rev?: string; dir: string; dry?: boolean; envFile?: string; unsandboxed?: boolean; say?: Say }): Promise<Made> {
  const say = opts.say ?? (() => {});
  const started = performance.now(), spent = () => (performance.now() - started) / 1000;
  const change = resolveChange(opts.dir, opts.rev);
  const files = changedFiles(change);
  const entries: Entry[] = [], asked: Entry[] = [];
  let model: Model | undefined, isolation: Bench["isolation"] | null = null;
  const finish = (m: Pick<Made, "check" | "reason" | "note" | "stored">): Made => {
    const usage = model?.usage ?? { calls: 0, tokensIn: 0, tokensOut: 0, seconds: 0 };
    const seconds = Math.round(spent() * 10) / 10;
    if (!opts.dry) {
      for (const e of entries) logFate(fateOf(change, "make", e.id, e.c.question, e.t, asked.includes(e), { ...(e.guess !== undefined ? { guess: e.guess } : {}), ...(e.verdict ? { central: e.verdict.central } : {}) }));
      logMake({ repo: change.name, commit: change.commit, check: m.check?.id ?? null, ...(m.reason ? { reason: m.reason } : {}), ...(m.note ? { note: m.note } : {}), ...usage, seconds, modelSeconds: Math.round(usage.seconds * 10) / 10, isolation });
    }
    return { change, entries, isolation, ...m, usage, seconds };
  };
  const none = (reason: string, note: string) => finish({ check: null, reason, note });
  if (!files.some((f) => f.role === "source")) return none("no-code", "this change touches no Python, JavaScript, TypeScript, Go, Rust or Ruby source");
  if (!hasCode(files)) return none("no-code", "this change edits only comments and blank lines");

  const config = loadRunConfig(change.repo, opts.envFile);
  let until = ENDS;
  const budget = { calls: MAX_CALLS, left: () => (until - spent()) * 1000 };
  const bench = openBench(change, config, opts.unsandboxed, budget.left);
  isolation = bench.isolation;
  try {
    if (isolation === "none") say(UNSANDBOXED);
    model = openModel(bench, budget);
    const ask = model.ask;
    /** Once there is a question to ask, a model call that fails takes only its own step with it. */
    let lost: unknown;
    const spare = <T>(p: Promise<T>) => p.catch((e: unknown) => { if (!(e instanceof ModelError)) throw e; if (!(e instanceof UnreadableReply)) lost ??= e; return null; });
    say(`reading ${change.commit.slice(0, 7)} ${change.title}`);
    const material: Material = { change, files, ...surroundings(change, files), runners: runnersFor(files), gone: await missingHere(bench, change, files) };
    const fresh = newWords(change, files);
    warm(bench, change, files);
    const replies = await Promise.allSettled(SIDES.map((side) => ask(proposePrompt(material, side), proposal)));
    const failed = replies.find((r) => r.status === "rejected"), first = replies.flatMap((r) => (r.status === "fulfilled" ? r.value.candidates.slice(0, 3) : []));
    if (failed && (!first.length || !(failed.reason instanceof UnreadableReply))) throw failed.reason;
    if (!first.length) return none("nothing-to-ask", "nothing in this change is worth asking about");

    const evidence = (e: Entry): Evidence => ({ id: e.id, c: e.c, output: e.t.output!, before: beforeText(e.t), ...(e.t.oldProbe ? { oldSource: e.t.oldProbe.source } : {}), guess: e.guess, v: e.verdict });
    const known = (c: Candidate) => files.some((f) => f.path === c.file);
    const run = async (cs: Candidate[]): Promise<Entry[]> => {
      const from = entries.length;
      const tried = await Promise.all(cs.map(async (c, i): Promise<Entry> => {
        const probe: Probe = { runner: c.runner, path: c.path, source: c.source };
        // The map and the team's shared file repeat this name, so it is a file of the change and never a model's own words.
        return { id: String(from + i + 1), c, t: known(c) ? await tryProbe(bench, probe, fresh) : { probe, code: "", runs: [], drop: "bad-candidate", detail: `file "${c.file}" is not a file this change touched` } };
      }));
      entries.push(...tried);
      return tried;
    };
    /** One try at asking the old code the same thing, for probes it failed on because a name or a signature was different then. */
    const adapt = async (all: Entry[]) => {
      const broken = all.filter((e) => e.t.before?.reason === "probe-failed");
      if (!broken.length) return;
      const old = await orNull(ask(adaptPrompt(oldFiles(change), broken.map((e) => ({ id: e.id, source: e.c.source, error: (e.t.before!.error ?? "").slice(-900) }))), probes));
      await Promise.all(broken.map(async (e) => {
        const source = old?.probes.find((x) => x.id === e.id)?.source;
        if (!source || !sameQuestion(change, e.c.source, source)) return;
        const probe: Probe = { ...e.t.probe, source }, was = await runOld(bench, probe, fresh);
        if (was.ok) e.t = withOld(e.t, was, probe);
      }));
    };
    /** Runs candidates, gives a probe that broke one more try, and has what ran answered by someone who read only the description. */
    const round = async (cs: Candidate[]): Promise<Entry[]> => {
      say(`running ${cs.length} candidate${cs.length === 1 ? "" : "s"}`);
      const tried = await run(cs), broken = tried.filter((e) => e.t.drop && known(e.c));
      if (broken.length) {
        const r = await orNull(ask(repairPrompt(material, broken.map((e) => ({ id: e.id, c: e.c, error: `${e.t.drop}: ${(e.t.detail ?? "").slice(-900)}` }))), probes));
        tried.push(...await run(broken.flatMap((e) => { const source = r?.probes.find((p) => p.id === e.id)?.source; return source ? [{ ...e.c, source }] : []; })));
      }
      const ran = tried.filter((e) => !e.t.drop);
      if (!ran.length) return [];
      const [g] = await Promise.all([orNull(ask(guessPrompt(change, ran), guesses)), adapt(ran)]);
      for (const e of ran) {
        e.guess = g?.answers.find((a) => a.id === e.id)?.answer;
        if (bare(e.t)) Object.assign(e.t, { drop: "empty", detail: BARE });
      }
      return ran.filter((e) => !e.t.drop);
    };
    /** The judge's order, best first, without what the runs did not prove. */
    const judged = async (found: Entry[]): Promise<Entry[]> => {
      if (!found.length) return [];
      say("judging them");
      const r = await ask(judgePrompt(material, found.map(evidence)), judgment);
      for (const e of found) {
        e.verdict = r.verdicts.find((x) => x.id === e.id);
        if (!e.verdict?.proved) Object.assign(e.t, { drop: "not-proved", detail: e.verdict?.note });
      }
      const at = (e: Entry) => { const i = r.order.indexOf(e.id); return i < 0 ? 99 : i; };
      return found.filter((e) => !e.t.drop).sort((a, b) => at(a) - at(b));
    };

    let best = await judged(await round(first));
    if (spent() < ROUND_UNTIL) {
      say("asking for sharper ones");
      until = ROUND_ENDS; budget.calls = MAX_CALLS - TO_FINISH;
      const ran = entries.filter((e) => e.t.output !== undefined && e.t.runs.length > 1), broke = entries.filter((e) => !ran.includes(e)).map((e) => `${e.t.drop}: ${(e.t.detail ?? "").slice(-300)}`);
      const again = await spare((async () => {
        const two = await round((await orNull(ask(sharperPrompt(material, ran.map(evidence), broke), proposal)))?.candidates.slice(0, 2) ?? []);
        return two.length ? judged([...best.slice(0, 2), ...two]) : [] as Entry[];
      })());
      best = [...(again ?? []), ...best.filter((e) => !e.t.drop && !again?.includes(e))];
      until = ENDS; budget.calls = MAX_CALLS;
    }
    if (lost && !(lost instanceof Spent) && !best.length) throw lost;
    if (!entries.some((e) => e.t.output !== undefined)) return none("no-clean-run", "no candidate ran cleanly");

    for (const [i, e] of best.entries()) {
      if (i > 0 && (spent() > NEXT_UNTIL || model.usage.calls >= MAX_CALLS || (lost && !(lost instanceof Spent)))) break;
      say(`wording and checking: ${e.c.question}`);
      const check = await word(e, best.slice(i + 1).filter((o) => o.verdict!.central >= CENTRAL && o.t.output !== e.t.output).slice(0, 3));
      if (check) return finish({ check, ...(opts.dry ? {} : { stored: writeCheck(check, change.repo) }) });
    }
    if (lost && !(lost instanceof Spent)) throw lost;
    const drops = entries.filter((e) => e.t.drop && e.t.output !== undefined).map((e) => `${e.t.drop}: ${e.t.detail ?? ""}`).join(" / ").slice(0, 900);
    return none("no-good-question", [...(lost ? [(lost as Error).message] : []), drops || "no candidate was good enough"].join(": "));

    /** Has the question worded from what its run showed, with one about another behavior for a week later, and has every statement checked. */
    async function word(e: Entry, others: Entry[]): Promise<CodeCheck | null> {
      const drop = (reason: Drop, detail: string) => { Object.assign(e.t, { drop: reason, detail }); return null; };
      const placed = final.superRefine((r, ctx) => { const l = lineOf(change, files, r.first); if ("error" in l) ctx.addIssue({ code: "custom", message: l.error, path: ["first"] }); });
      const f = await spare(ask(finalPrompt(material, evidence(e), others.map(evidence)), placed));
      if (!f) return drop("unchecked", "nobody could word it: the model call failed");
      const later = f.second && !("error" in lineOf(change, files, f.second)) ? others.find((o) => o.id === f.second!.id) : undefined;
      const quoted = (x: Item) => { const l = lineOf(change, files, x); return "error" in l ? "" : l.line.text; };
      const r = await spare(ask(factPrompt(material, [f.first, evidence(e), quoted(f.first)], later && [f.second!, evidence(later), quoted(f.second!)]), facts));
      if (!r) return drop("unchecked", "nobody could check it: the model call failed");
      const settle = (o: Entry, x: Item, j: Checked): Question | null => {
        const wrong = j.statements.filter((s) => !s.ok);
        if (wrong.length && !j.fixed) { Object.assign(o.t, { drop: "wrong-answer", detail: wrong.map((s) => `${s.text} (${s.backed_by})`).join("; ") }); return null; }
        const l = j.lines === "ok" ? lineOf(change, files, x) : j.lines ? lineOf(change, files, j.lines, true) : { error: "no changed file holds what causes it" }, { question: ask, answer, why } = j.fixed ?? x;
        if ("error" in l) { Object.assign(o.t, { drop: "wrong-answer", detail: l.error }); return null; }
        return build(compared(o.t, j), { ask, answer, why, line: l.line });
      };
      const q1 = settle(e, f.first, r.first);
      if (!q1) return null;
      const q2 = later && r.second && !r.second.repeats ? settle(later, f.second!, r.second) : null;
      asked.push(e, ...(q2 ? [later!] : []));
      return seal(change, { file: e.c.file, ...(e.c.symbol ? { symbol: e.c.symbol } : {}) }, q2 ? [q1, q2] : [q1], bench.isolation);
    }
  } catch (e) {
    if (!opts.dry && model) logMake({ repo: change.name, commit: change.commit, check: null, reason: "error", note: (e as Error).message.slice(0, 300), ...model.usage });
    throw e;
  } finally { bench.close(); }
}

import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, closeSync, constants, existsSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { root } from "../root.ts";
import { loadReviews, type Review } from "../store.ts";
import { commitsIn, mainCheckout } from "./git.ts";
import { doneAt, isCodeId } from "./schedule.ts";
import { codeCheck, codeFlag, type CodeCheck, type CodeFlag, type MapRow, type Verdict } from "./types.ts";

// code/<id>.json: one finished check. code/log.jsonl: what became of every candidate. code/flags.jsonl: questions a
// learner called unfair, trivial or wrong. code/repos/: where each repo is on this machine; it never leaves it.
const dir = () => join(root(), "code");
const checkPath = (id: string) => join(dir(), `${id}.json`);

/** The id ends in a digest of the questions, their answers, what the runs printed and that they had no sandbox, so a file edited by hand
 *  no longer matches its name. It leaves out the date, so the same question made twice is one check. It has no key: it
 *  catches an edit, not someone who works the digest out again. */
export function digest(c: Omit<CodeCheck, "id">): string {
  const { createdAt: _, isolation, questions, ...rest } = c;
  return createHash("sha256").update(JSON.stringify({ ...rest, ...(isolation === "none" ? { isolation } : {}), questions: questions.map((q) => ({ ...q, runs: q.runs.map(({ side, ok, output }) => ({ side, ok, output })) })) }, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v))).digest("hex").slice(0, 12);
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "change";

export function sealCheck(c: Omit<CodeCheck, "id">): CodeCheck {
  const parsed = codeCheck.omit({ id: true }).parse(c);
  // Named for the file and not the symbol: ids go into the team's shared file, and a model wrote the symbol.
  return { id: `code--${slug(basename(parsed.area.file))}--${digest(parsed)}`, ...parsed };
}

const squeeze = (s: string) => s.split("\n").map((l) => l.trim().replaceAll("\t", "    ")).filter(Boolean); // tabs as shown() writes them
/** Whether the lines on screen are lines the probe ran, in order. */
export const shownInProbe = (code: string, source: string) => {
  const src = squeeze(source);
  let at = 0;
  return squeeze(code).every((l) => { at = src.indexOf(l, at) + 1; return at > 0; });
};

/** A stored file is trusted only when it still says what the run said. */
export function parseCheck(raw: unknown): { ok: true; check: CodeCheck } | { ok: false; errors: string[] } {
  const r = codeCheck.safeParse(raw);
  if (!r.success) return { ok: false, errors: r.error.issues.map((i) => `${i.path.join(".") || "check"}: ${i.message}`) };
  const { id, ...rest } = r.data;
  const errors = r.data.questions.flatMap((q, i) => (shownInProbe(q.code, q.probe.source) ? [] : [`questions.${i}.code: not the lines the probe ran`]));
  if (!id.endsWith(`--${digest(rest)}`)) errors.push("the file was changed after its run; make the check again, or take it out with cards code retire");
  return errors.length ? { ok: false, errors } : { ok: true, check: r.data };
}

function readCheck(path: string): ReturnType<typeof parseCheck> {
  let r: ReturnType<typeof parseCheck>;
  try { r = parseCheck(JSON.parse(readFileSync(path, "utf8"))); } catch (e) { return { ok: false, errors: [`not JSON: ${(e as Error).message}`] }; }
  return r.ok && `${r.check.id}.json` !== basename(path) ? { ok: false, errors: ["the file name is not the check's id"] } : r;
}

export function loadCodeChecks(): { checks: CodeCheck[]; invalid: { file: string; errors: string[] }[] } {
  const out: ReturnType<typeof loadCodeChecks> = { checks: [], invalid: [] };
  if (!existsSync(dir())) return out;
  for (const file of readdirSync(dir()).filter((f) => /^code--.*\.json$/.test(f)).sort()) {
    const r = readCheck(join(dir(), file));
    if (r.ok) out.checks.push(r.check); else out.invalid.push({ file: `code/${file}`, errors: r.errors });
  }
  return out;
}

const write = (path: string, body: string) => { const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, body); renameSync(tmp, path); };

export function writeCheck(c: CodeCheck, repo: string): "created" | "unchanged" {
  // The stored form must read back, or the command reports a check the deck will never show.
  const r = parseCheck(JSON.parse(JSON.stringify(c)));
  if (!r.ok) throw new Error(`the check can't be stored: ${r.errors.join("; ")}`);
  mkdirSync(dir(), { recursive: true });
  remember(repo);
  if (existsSync(checkPath(c.id)) && readCheck(checkPath(c.id)).ok) return "unchanged";
  write(checkPath(c.id), JSON.stringify(c, null, 2) + "\n");
  return "created";
}

const retiredPath = (id: string) => join(dir(), "retired", `${id}.json`);
const ids = (d: string) => (existsSync(d) ? readdirSync(d) : []).flatMap((f) => /^(code--[a-z0-9-]+)\.json$/.exec(f)?.[1] ?? []).sort();
/** By file name, so a damaged check can be retired too. */
export const storedIds = () => ids(dir());
export const retiredIds = () => ids(join(dir(), "retired"));
export function retireCheck(id: string) {
  mkdirSync(dirname(retiredPath(id)), { recursive: true });
  renameSync(checkPath(id), retiredPath(id));
}
export function restoreCheck(id: string) {
  const r = readCheck(retiredPath(id));
  if (!r.ok) throw new Error(`${id} can't be read: ${r.errors.join("; ")}`);
  renameSync(retiredPath(id), checkPath(id));
}

function append(file: string, record: unknown) {
  mkdirSync(dir(), { recursive: true });
  const path = join(dir(), file);
  const torn = existsSync(path) && !/(^|\n)$/.test(readFileSync(path, "utf8"));
  appendFileSync(path, `${torn ? "\n" : ""}${JSON.stringify(record)}\n`);
}
function lines<T>(file: string, schema: z.ZodType<T>): T[] {
  const path = join(dir(), file);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").flatMap((l) => { try { const r = schema.safeParse(JSON.parse(l)); return r.success ? [r.data] : []; } catch { return []; } });
}

// Every reason a candidate can be dropped. A fixed list, because the report sends these words and counts to other people.
export const DROPS = ["bad-candidate", "probe-failed", "timeout", "no-answer", "too-long", "machine-specific", "flaky", "empty", "not-proved", "wrong-answer", "unchecked", "not-picked"] as const;
export type Drop = (typeof DROPS)[number];
const fate = z.object({
  type: z.literal("candidate"), at: z.iso.datetime(), via: z.enum(["make", "add"]), commit: z.string(), repo: z.string(), candidate: z.string(),
  ask: z.string(), code: z.string().optional(), printed: z.string().optional(), before: z.string().optional(),
  guess: z.string().optional().describe("what someone who read only the description answered"), central: z.number().optional(),
  kept: z.boolean(), drop: z.enum(DROPS).optional(), detail: z.string().optional(),
});
export type Fate = z.infer<typeof fate>;
export const logFate = (f: Fate) => append("log.jsonl", fate.parse(f));
export const loadFates = () => lines("log.jsonl", fate);
export const logMake = (m: Record<string, unknown>) => append("log.jsonl", { type: "make", at: new Date().toISOString(), ...m });

export const appendFlag = (f: CodeFlag) => append("flags.jsonl", codeFlag.parse(f));
/** The latest word on each question; a flag taken back is gone. */
export function loadFlags(): CodeFlag[] {
  const last = new Map<string, CodeFlag>();
  for (const f of lines("flags.jsonl", codeFlag)) last.set(`${f.id}#${f.variant}`, f);
  return [...last.values()].filter((f) => f.reason !== null);
}

// ---- the team map ----

// One file per repo, so two commands at once can't lose each other's. An existing file is never replaced: its random
// name is the name of a file teammates already have.
const repoFile = z.object({ path: z.string(), name: z.string(), share: z.string().regex(/^[0-9a-f]{16}$/) });
const repoPath = (home: string) => join(dir(), "repos", `${createHash("sha256").update(home).digest("hex").slice(0, 16)}.json`);
/** Notes where a repo is, with the random name this person's shared file has in it. */
function remember(repo: string): string {
  const home = mainCheckout(repo), path = repoPath(home);
  if (existsSync(path)) return path;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ path: home, name: basename(home).slice(0, 120) || "repo", share: randomBytes(8).toString("hex") }) + "\n");
  // A link fails when the file is there, so of two first commands one wins and both read the same name.
  try { linkSync(tmp, path); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; } finally { rmSync(tmp, { force: true }); }
  return path;
}
function shareName(repo: string): string {
  const path = remember(repo);
  try { return repoFile.parse(JSON.parse(readFileSync(path, "utf8"))).share; } catch { throw new Error(`${path} can't be read. It holds the name of your shared file in this repo; repair it, or delete it and your old file in .concept-cards/explained`); }
}
export function repoPaths(): { path: string; name: string }[] {
  const d = join(dir(), "repos");
  return (existsSync(d) ? readdirSync(d) : []).filter((f) => f.endsWith(".json")).sort().flatMap((f) => { try { const r = repoFile.parse(JSON.parse(readFileSync(join(d, f), "utf8"))); return [{ path: r.path, name: r.name }]; } catch { return []; } });
}

const shared = z.strictObject({ version: z.literal(1), explained: z.array(z.strictObject({ id: z.string().max(80), file: z.string().min(1).max(300) })).max(10_000) });
const SHARED_DIR = join(".concept-cards", "explained");
const SHARED_MAX_BYTES = 2 * 1024 * 1024;
const SHARED_MAX_FILES = 500;

/** Reads a regular file safely without following symlinks and with a hard byte cap so a hostile repo cannot hang the server. */
function readBoundedFile(filePath: string, maxBytes: number): string | null {
  let fd: number;
  try {
    fd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) return null;
    const buf = Buffer.allocUnsafe(maxBytes + 1);
    let total = 0;
    while (total <= maxBytes) {
      const n = readSync(fd, buf, total, buf.length - total, null);
      if (n <= 0) break;
      total += n;
    }
    if (total > maxBytes) return null;
    return buf.subarray(0, total).toString("utf8");
  } catch {
    return null;
  } finally {
    try { closeSync(fd); } catch {}
  }
}
/** For an hour a developer can still mark an answer differently. Sharing it sooner could mean taking it back in public, which would show a miss. */
export const HOLD_MS = 3_600_000;

/** Writes the file a teammate's map reads. It lists what was explained and nothing else: no miss, no unanswered check, no time, no count of tries, no name. */
export function shareExplained(repo: string, now = new Date()): { path: string; shared: number; held: number } {
  const reviews = loadReviews();
  const { checks } = loadCodeChecks(), here = commitsIn(repo, checks.map((c) => c.commit));
  const mine = checks.filter((c) => here.has(c.commit)).map((c) => ({ c, done: doneAt(c.id, reviews) })).filter((x) => x.done);
  const ready = mine.filter((x) => now.getTime() - x.done!.getTime() >= HOLD_MS);
  const folder = join(repo, SHARED_DIR);
  for (const p of [join(repo, ".concept-cards"), folder]) if (lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${p} is a link; not writing through it`);
  const path = join(folder, `${shareName(repo)}.json`);
  // Sorted by content, so the order says nothing about when each was answered.
  const explained = ready.map(({ c }) => ({ id: c.id, file: c.area.file })).sort((a, b) => (a.file + a.id < b.file + b.id ? -1 : 1));
  if (explained.length || existsSync(path)) { mkdirSync(folder, { recursive: true }); write(path, JSON.stringify(shared.parse({ version: 1, explained }), null, 2) + "\n"); }
  return { path, shared: explained.length, held: mine.length - ready.length };
}

/** Files with checks and how many someone has explained: this person's own checks, plus what teammates shared in the repo. */
export function codeMap(only?: string): MapRow[] {
  const reviews = loadReviews(), { checks } = loadCodeChecks();
  const places = only ? [{ path: only, name: basename(mainCheckout(only)) }] : repoPaths();
  const byId = new Map<string, { repo: string; file: string; explained: boolean }>();
  const own = places.map((p) => commitsIn(p.path, checks.map((c) => c.commit)));
  for (const c of checks) {
    const at = own.findIndex((has) => has.has(c.commit));
    // A repo that was moved or deleted still has its rows, under the name it had.
    if (at >= 0 || !only) byId.set(c.id, { repo: places[at]?.path ?? c.repo, file: c.area.file, explained: !!doneAt(c.id, reviews) });
  }
  for (const { path } of places) {
    const ccDir = join(path, ".concept-cards");
    const folder = join(path, SHARED_DIR);
    if (!lstatSync(ccDir, { throwIfNoEntry: false })?.isDirectory()) continue;
    if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const f of readdirSync(folder).filter((x) => /^[0-9a-f]{16}\.json$/.test(x)).slice(0, SHARED_MAX_FILES)) {
      const filePath = join(folder, f);
      const st = lstatSync(filePath, { throwIfNoEntry: false });
      if (!st?.isFile() || st.size > SHARED_MAX_BYTES) continue;
      const text = readBoundedFile(filePath, SHARED_MAX_BYTES);
      if (text === null) continue;
      let r;
      try { r = shared.safeParse(JSON.parse(text)); } catch { continue; }
      if (r.success) for (const e of r.data.explained) byId.set(e.id, { repo: path, file: e.file, ...byId.get(e.id), explained: true });
    }
  }
  const repos = [...new Set([...byId.values()].map((v) => v.repo))];
  const label = (repo: string) => (repos.filter((r) => basename(r) === basename(repo)).length > 1 ? `${basename(repo)} (${basename(dirname(repo))})` : basename(repo));
  const rows = new Map<string, MapRow>();
  for (const v of byId.values()) {
    const file = repos.length > 1 ? `${label(v.repo)}: ${v.file}` : v.file;
    const row = rows.get(file) ?? { file, checks: 0, explained: 0 };
    rows.set(file, { file, checks: row.checks + 1, explained: row.explained + (v.explained ? 1 : 0) });
  }
  return [...rows.values()].sort((a, b) => Number(a.explained > 0) - Number(b.explained > 0) || (a.file < b.file ? -1 : 1));
}

// ---- the report ----

type Tally = { answers: number; right: number; partly: number; wrong: number; /** wrong of all answers */ wrongShare: number | null };
export type Report = {
  checks: number; answered: number;
  first: Tally; firstWithoutFlagged: Tally; second: Tally;
  /** Answers given more than seven days after the very first one: is this person still at it? */
  afterWeekOne: number;
  /** Answers whose verdict is the developer's own, because no model graded them or they disagreed with it. */
  selfMarked: number;
  medianMs: number | null;
  flagged: { unfair: number; trivial: number; wrong: number };
  dropped: Partial<Record<Drop, number>>;
};

/** Counts only. It is what a team in a trial would send, so nothing in it can name a repo, file, title or person, or quote an answer. */
export function report(): Report {
  const made = new Set([...storedIds(), ...retiredIds()]);
  const reviews = loadReviews().filter((r) => isCodeId(r.cardId));
  const flags = loadFlags(), flagged = new Set(flags.map((f) => `${f.id}#${f.variant}`));
  const firsts = new Map<string, Review>(), seconds: Review[] = [];
  for (const r of reviews) if (firsts.has(r.cardId)) seconds.push(r); else firsts.set(r.cardId, r);
  const tally = (rs: Review[]): Tally => { const n = (v: Verdict) => rs.filter((r) => r.verdict === v).length; return { answers: rs.length, right: n("right"), partly: n("partly"), wrong: n("wrong"), wrongShare: rs.length ? Math.round((n("wrong") / rs.length) * 1000) / 1000 : null }; };
  const times = reviews.flatMap((r) => (r.ms === undefined ? [] : [r.ms])).sort((a, b) => a - b);
  const mid = times.length >> 1;
  const dropped: Report["dropped"] = {};
  for (const f of loadFates()) if (f.drop) dropped[f.drop] = (dropped[f.drop] ?? 0) + 1;
  const first = [...firsts.values()];
  return {
    checks: made.size, answered: firsts.size,
    first: tally(first),
    firstWithoutFlagged: tally(first.filter((r) => !flagged.has(`${r.cardId}#${r.variant ?? 0}`))),
    second: tally(seconds),
    afterWeekOne: reviews.filter((r) => Date.parse(r.at) - Date.parse(reviews[0]!.at) > 7 * 86_400_000).length,
    selfMarked: reviews.filter((r) => r.by === "self").length,
    medianMs: times.length ? (times.length % 2 ? times[mid]! : Math.round((times[mid - 1]! + times[mid]!) / 2)) : null,
    flagged: { unfair: flags.filter((f) => f.reason === "unfair").length, trivial: flags.filter((f) => f.reason === "trivial").length, wrong: flags.filter((f) => f.reason === "wrong").length },
    dropped,
  };
}

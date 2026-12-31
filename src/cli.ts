import { readFileSync, existsSync, readdirSync, statSync, mkdirSync, renameSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkArgs, TUTOR_USAGE, VALUE_FLAGS } from "./args.ts";
import { plain } from "./format.ts";
import type { Signal } from "./signals.ts";
import type { Prompt, SessionEvent, State, Turn } from "./session.ts";

const [cmd, ...rest] = process.argv.slice(2);
checkArgs(cmd, rest); // exits for --help or a wrong call, before anything below loads

// Loaded only now: the validator (zod) is most of the CLI's startup time.
const { parseCard } = await import("./card.ts");
const { reference } = await import("./catalog.ts");
const { loadCards, loadReviews, writeCard, root, withdrawnGuesses } = await import("./store.ts");
const { queue, statusOf, codeAnsweredToday, DAILY_CAP } = await import("./schedule.ts");
const { loadMethods, unknownMethod } = await import("./methods.ts");
const { loadDeck } = await import("./deck.ts");
const { isTermId } = await import("./termcards.ts");
const { isCodeId } = await import("./code/schedule.ts");
const { loadCodeChecks } = await import("./code/store.ts");
const { serve, codeVersion } = await import("./server.ts");
const { loadSignals, standing, describe: describeSignal } = await import("./signals.ts");
const { inTopic } = await import("./order.ts");
const { styleIssues } = await import("./style.ts");
const { openInRexPane } = await import("./pane.ts");
const { mergeTerms } = await import("./terms.ts");
const { undrawn, repeatedGivens } = await import("./pictures.ts");
const { coach } = await import("./coach.ts");
const { append, loadEvents, state, slug, renderMap, listSessions, waitFor, vet, noted, flagged, owned, promptFields, LEVELS } = await import("./session.ts");

const PORT = Number(process.env.CONCEPT_CARDS_PORT ?? 4517);
const self = fileURLToPath(import.meta.url);
const here = dirname(self);
// From a checkout this runs as src/cli.ts under tsx; from the published package it is the bundle bin/cards.mjs.
const fromSource = self.endsWith(".ts");
const flag = (name: string) => rest.includes(`--${name}`);
const opt = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const positional = rest.filter((a, i) => !a.startsWith("--") && !VALUE_FLAGS.has(rest[i - 1] ?? ""));
// 1: the answer is no. 2: called wrong. 3: a server or browser failed.
const die = (msg: string, code = 1): never => {
  process.stderr.write(msg.endsWith("\n") ? msg : msg + "\n");
  process.exit(code);
};
const readInput = (src: string) => (src === "-" ? readFileSync(0, "utf8") : readFileSync(src, "utf8"));
// A missing file or bad JSON is a card error to report, not a crash.
function readCard(src: string): { ok: true; raw: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, raw: JSON.parse(readInput(src)) };
  } catch (e) {
    return { ok: false, error: (e as NodeJS.ErrnoException).code === "ENOENT" ? "no such file or card" : `not valid JSON: ${(e as Error).message}` };
  }
}

// Style warnings don't block a card: the 20% slack is the author's call, made on purpose.
const warn = (ws: string[]) => { for (const w of ws) console.log(`  ⚠ ${w}`); };

function add() {
  // The cards that ship with this version, so a first try can't meet a validator newer than the files.
  const demo = join(here, "../examples");
  const files = flag("examples") ? readdirSync(demo).filter((f) => f.endsWith(".json")).sort().map((f) => join(demo, f)) : [];
  const sources = [...files, ...positional];
  if (!sources.length) die("usage: cards add <file.json|-> [--replace], or cards add --examples", 2);
  let failed = false;
  const library = loadMethods();
  for (const src of sources) {
    const input = readCard(src);
    const r = input.ok ? parseCard(input.raw, { library }) : { ok: false as const, errors: [input.error] };
    if (!r.ok) {
      failed = true;
      process.stderr.write(`${failure(src, input, r.errors)}\n`);
      continue;
    }
    try {
      console.log(`${writeCard(r.card, flag("replace"))} ${r.card.id}`);
      warn(r.warnings);
    } catch (e) {
      failed = true;
      process.stderr.write(`✗ ${(e as Error).message}\n`);
    }
  }
  if (failed) process.exitCode = 1; // not process.exit: a long report must drain through the pipe
}

// The card's id goes beside the file name, so a report says which card even when the file is "-".
function failure(src: string, input: ReturnType<typeof readCard>, errors: string[]) {
  const id = input.ok ? (input.raw as { id?: unknown } | null)?.id : undefined;
  return `✗ ${src}${typeof id === "string" ? ` (${id})` : ""}: ${errors.length} error${errors.length === 1 ? "" : "s"}\n${errors.map((e) => `  ${e}`).join("\n")}`;
}

function validate() {
  // No args: check stored cards against today's authoring rules; the deck itself reads them leniently.
  const dir = join(root(), "cards");
  const sources: [name: string, path: string][] = positional.length
    ? positional.map((src) => [src, src === "-" || existsSync(src) ? src : join(dir, `${src}.json`)])
    : (existsSync(dir) ? readdirSync(dir).filter((x) => x.endsWith(".json")).sort() : []).map((f) => [f, join(dir, f)]);
  let bad = 0;
  const library = loadMethods();
  const report = sources.map(([file, path]) => {
    const input = readCard(path);
    const r = input.ok ? parseCard(input.raw, { library }) : { ok: false as const, errors: [input.error] };
    if (!r.ok) bad++;
    if (!flag("json")) {
      if (r.ok) { console.log(`✓ ${r.card.id}`); warn(r.warnings); }
      else console.log(failure(file, input, r.errors));
    }
    const id = input.ok ? (input.raw as { id?: unknown } | null)?.id ?? null : null;
    return { file, id, ok: r.ok, errors: r.ok ? [] : r.errors, warnings: r.ok ? r.warnings : [] };
  });
  // The deck counts damaged code checks with its other bad files and sends people here for the reason.
  for (const { file, errors } of positional.length ? [] : loadCodeChecks().invalid) {
    bad++;
    report.push({ file, id: null, ok: false, errors, warnings: [] });
    if (!flag("json")) console.log(`✗ ${file}: ${errors.join("; ")}`);
  }
  if (flag("json")) console.log(JSON.stringify(report));
  if (bad) process.exitCode = 1;
}

const LABEL: Record<string, string> = { term: "Term: ", code: "Code: " };
const name = (c: { concept: string; kind?: string }) => plain(`${LABEL[c.kind ?? ""] ?? ""}${c.concept}`);

function due() {
  const now = opt("now") ? new Date(opt("now")!) : new Date();
  if (Number.isNaN(now.getTime())) die(`--now: "${opt("now")}" is not a date; use ISO, e.g. 2026-12-20`, 2);
  const { cards, reviews } = loadDeck(now);
  // The same cut the app makes for a topic's review: what is left of today's cap goes to that topic.
  const q = queue(cards, reviews, now, opt("topic") || undefined);
  const codeToday = codeAnsweredToday(reviews, now);
  if (flag("json")) {
    console.log(JSON.stringify({ due: q.due.map((c) => c.id), overflow: q.overflow, fresh: q.fresh.map((c) => c.id), reviewedToday: q.reviewedToday, termsReviewedToday: q.termsReviewedToday, codeAnsweredToday: codeToday }));
    return;
  }
  console.log(`${q.due.length} due  ·  ${q.reviewedToday}/${DAILY_CAP} reviewed today${q.termsReviewedToday ? ` (+${q.termsReviewedToday} terms)` : ""}${codeToday ? ` (+${codeToday} code)` : ""}  ·  ${q.fresh.length} new${q.overflow ? `  ·  ${q.overflow} waiting past today's cap` : ""}`);
  for (const c of q.due) {
    const st = statusOf(c.id, reviews);
    console.log(`  ${c.id.padEnd(36)} ${name(c)}${st.kind === "scheduled" && st.lapses ? `  (missed ${st.lapses}×)` : ""}`);
  }
  for (const c of q.fresh) console.log(`  ${c.id.padEnd(36)} ${name(c)}  (new)`);
}

// Misconceptions picked, most recent first: a belief missed last week matters more than one fixed a month ago.
function stats() {
  const { cards } = loadCards();
  const byKey = new Map(cards.flatMap((c) => c.misconceptions.map((m) => [`${c.id}/${m.id}`, m.statement] as const)));
  const seen = new Map<string, { n: number; last: string; cardId: string; id: string }>();
  for (const r of loadReviews()) {
    if (!r.misconception) continue;
    const k = `${r.cardId}/${r.misconception}`;
    const e = seen.get(k) ?? { n: 0, last: r.at, cardId: r.cardId, id: r.misconception };
    seen.set(k, { ...e, n: e.n + 1, last: r.at > e.last ? r.at : e.last });
  }
  if (!seen.size) return console.log("No wrong answers logged yet.");
  const rows = [...seen.values()].sort((a, b) => b.last.localeCompare(a.last) || b.n - a.n);
  if (flag("json")) return console.log(JSON.stringify(rows.map((r) => ({ ...r, statement: byKey.get(`${r.cardId}/${r.id}`) ?? null }))));
  for (const r of rows) console.log(`${r.last.slice(0, 10)}  ${String(r.n).padStart(2)}×  ${r.cardId}  ${byKey.get(`${r.cardId}/${r.id}`) ?? r.id}`);
}

// Every card, so an agent can find one before writing a duplicate. Term cards come from glossaries, not files.
function list() {
  const { cards, invalid, reviews } = loadDeck();
  const rows = cards.map((c) => {
    const st = statusOf(c.id, reviews);
    return { id: c.id, kind: c.kind ?? "concept", concept: c.concept, topic: c.topic ?? null, misconceptions: c.misconceptions.map((m) => m.statement), status: st.kind !== "scheduled" ? st.kind : `next ${st.due.toISOString().slice(0, 10)}` };
  });
  if (flag("json")) return console.log(JSON.stringify(rows));
  const topics = [...new Set(rows.map((r) => r.topic))];
  for (const t of topics) {
    console.log(t ?? "(no topic)");
    for (const r of rows.filter((x) => x.topic === t)) console.log(`  ${r.id.padEnd(40)} ${name(r)}  (${r.status})`);
  }
  for (const i of invalid) console.log(`  ✗ ${i.file}  (invalid; run cards validate)`);
}

// The library, for picking: what each method is for. With an id, the whole method.
function methods() {
  const library = loadMethods();
  for (const p of library.problems) process.stderr.write(`⚠ ${p}\n`);
  const attach = opt("attach");
  if (attach) return attachMethod(attach, unknownMethod(attach, library));
  const [id, ...extra] = positional;
  if (extra.length) die("usage: cards methods [id] [--json], or cards methods --attach <method> <card-id>...", 2);
  const found = library.methods.filter((m) => !id || m.id === id);
  if (id && !found.length) die(`✗ ${unknownMethod(id, library)}`);
  if (flag("json")) return console.log(JSON.stringify(id ? found[0] : found));
  if (!found.length) return console.log(`No methods yet. Each is an entry in a JSON list in ${join(root(), "methods")}: {id, name, author, source: {title, url}, useWhen, steps: [{label, body}], trap}.`);
  for (const m of found) {
    console.log(`${m.id}  ${m.name}, ${m.author}\n  ${m.useWhen}`);
    if (!id) continue;
    m.steps.forEach((s, i) => console.log(`  ${i + 1}. ${s.label}: ${s.body}`));
    console.log(`  Trap: ${m.trap}\n  Source: ${m.source.title}, ${m.source.url}`);
    if (m.provenance?.ours) console.log(`  Ours, not the author's: ${m.provenance.ours}`);
  }
}

// For cards written before methods existed. It reads them leniently, so an old card that breaks a newer rule can
// still get its method; the id, the misconceptions and so the review history stay as they are.
function attachMethod(method: string, problem: string | null) {
  if (problem) die(`✗ ${problem}`);
  if (!positional.length) die("usage: cards methods --attach <method> <card-id>...", 2);
  const { cards } = loadCards();
  const missing = positional.filter((id) => !cards.some((c) => c.id === id));
  if (missing.length) die(`✗ no card ${missing.map((id) => `"${id}"`).join(", ")}; see cards list. Nothing was changed`);
  // Parsed again so the file's fields keep the schema's order and a second run finds nothing to change. All before the
  // first write, so a card that fails leaves the others alone.
  const next = positional.map((id) => {
    const r = parseCard({ ...cards.find((c) => c.id === id)!, judgment: "product", method }, { strict: false });
    return r.ok ? r.card : die(`✗ ${id}: ${r.errors.join("; ")}`);
  });
  for (const card of next) console.log(`${writeCard(card, true)} ${card.id}  (${method})`);
}

// A wrong or unwanted card leaves the deck; its file moves to retired/ and its review history stays.
function retire() {
  if (!positional.length) die("usage: cards retire <id>...", 2);
  for (const id of positional) {
    if (isCodeId(id)) die(`"${id}" is a code check; cards code retire ${id} takes it out`);
    if (isTermId(id)) die(`"${id}" is a term card: it comes from the topic's glossary and leaves when the term does`);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) die(`"${id}" is not a card id; see cards list`, 2);
    const from = join(root(), "cards", `${id}.json`);
    if (!existsSync(from)) die(`no card "${id}"`);
    mkdirSync(join(root(), "retired"), { recursive: true });
    // Each retirement keeps its own file, so retiring a corrected card never overwrites the older one.
    renameSync(from, join(root(), "retired", `${id}.${new Date().toISOString().replace(/[:.]/g, "-")}.json`));
    console.log(`retired ${id}  (file in ${join(root(), "retired")})`);
  }
}

type Live = { kind: "ours"; version: string; data: string } | { kind: "other" };
// Only a reply that names this app counts as ours; anything else on the port is left alone.
// Deliberate: servers from before /api/version are never killed by pid. Matching a process by its command line
// could stop an unrelated program, and those servers predate any public release.
async function running(): Promise<Live | null> {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/version`);
    const body = await r.json().catch(() => null);
    if (body?.app === "concept-cards") return { kind: "ours", version: body.version, data: body.data };
    return { kind: "other" };
  } catch {
    return null;
  }
}

const newest = (dir: string): number =>
  Math.max(0, ...readdirSync(dir, { withFileTypes: true }).map((e) => (e.isDirectory() ? newest(join(dir, e.name)) : statSync(join(dir, e.name)).mtimeMs)));

async function up(): Promise<boolean> {
  try {
    return (await fetch(`http://127.0.0.1:${PORT}/api/state`)).ok;
  } catch {
    return false;
  }
}

async function open(hashOverride?: string) {
  // Checked before anything starts: a wrong id or topic must not build the app or replace a server.
  const id = hashOverride ? undefined : positional[0];
  if (id && !isTermId(id) && !isCodeId(id) && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) die(`"${id}" is not a card id; see cards list`, 2);
  const topic = hashOverride ? undefined : opt("topic");
  if (topic !== undefined) {
    const all = loadDeck().cards;
    const topics = [...new Set(all.map((c) => c.topic ?? c.domain))];
    if (!topics.includes(topic)) die(`✗ no cards in the topic "${topic}"; topics:\n${topics.map((t) => `  ${t}`).join("\n")}`);
    if (id && !all.some((c) => c.id === id && (c.topic ?? c.domain) === topic)) die(`✗ "${id}" is not in the topic "${topic}"`);
  }
  const dist = join(here, "../dist/index.html");
  const repo = join(here, "..");
  if (!existsSync(dist) && !fromSource) die(`the app is missing from this install (${dist}); reinstall concept-cards`, 3);
  if (fromSource && (!existsSync(dist) || Math.max(newest(join(repo, "app")), newest(here)) > statSync(dist).mtimeMs)) {
    const b = spawnSync("pnpm", ["build"], { cwd: join(here, ".."), encoding: "utf8" });
    if (b.status !== 0) die(`build failed\n${b.stdout}${b.stderr}`, 3);
  }
  // A server started from older code (or another data folder) would serve the wrong deck: replace it.
  const live = await running();
  if (live?.kind === "other") die(`port ${PORT} is in use by something else; set CONCEPT_CARDS_PORT`, 3);
  if (live?.kind === "ours" && (live.version !== codeVersion() || live.data !== root())) {
    await fetch(`http://127.0.0.1:${PORT}/api/shutdown`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
    for (let i = 0; i < 40 && (await up()); i++) await new Promise((r) => setTimeout(r, 100));
    if (await up()) die(`an old server on port ${PORT} wouldn't stop; stop it and rerun`, 3);
  }
  if (!(await up())) {
    const args = fromSource ? ["--import", join(here, "../node_modules/tsx/dist/esm/index.mjs"), self, "serve"] : [self, "serve"];
    const child = spawn(process.execPath, args, { detached: true, stdio: "ignore", env: process.env });
    child.unref();
    for (let i = 0; i < 40 && !(await up()); i++) await new Promise((r) => setTimeout(r, 100));
    if (!(await up())) die(`server did not start on port ${PORT}`, 3);
  }
  const url = `http://127.0.0.1:${PORT}/${hashOverride ?? inTopic(id ? `#/card/${id}` : "#/", topic)}`;
  if (flag("print")) return console.log(url);
  console.log(url);
  // Inside a Rex terminal the deck opens in a split pane beside the conversation; elsewhere, the default browser.
  // Say on stderr which way it opened, so an agent never reports a pane that isn't there.
  const block = process.env.REX_BLOCK;
  if (block) {
    const kind = hashOverride?.startsWith("#/tutor/") ? "tutor" : "deck";
    const pane = openInRexPane(url, { block, session: process.env.REX_SESSION, split: opt("split") ?? "right", dataDir: root(), kind });
    if (pane.opened) return void process.stderr.write(`opened in ${pane.how}\n`);
    process.stderr.write(`✗ no Rex pane: ${pane.why}. Trying the default browser.\n`);
  }
  const opener = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", url] : ["xdg-open", url];
  if (spawnSync(opener[0]!, opener.slice(1), { stdio: "ignore" }).status !== 0) die(`could not open ${url}: ${opener[0]} failed. Open it by hand.`, 3);
  process.stderr.write("opened in the default browser\n");
}

function prompt() {
  console.log(`# Writing a concept card

A card is one JSON file:
- id: kebab-case, at most 48 characters
- concept: the idea, 2-6 words, as a chapter title ("Compound growth multiplies"); domain: one or two words
- topic: the deck groups cards by it. From socratic-tutor, the session's Topic exactly. Otherwise what the session was working on ("Debugging a slow page"). Reuse an existing topic from \`cards list\` when it fits; same spelling.
- judgment: "product" when the check asks for product judgment, sense, craft, metrics, prioritization, scoping, discovery, strategy, growth or a tradeoff. Otherwise "none".
- method: required with judgment "product": the id of one method from \`cards methods\`. The app shows it (name, author, link, steps) after the Claim, before the first question, and again after the check. Pick the one whose "use when" matches the check's question. Never copy its text into the card. It says how to work the question out, never the answer: if one of its steps states the card's correct model, change the case so the learner has to apply the step. No method fits? Tell the user which kind of question the library is missing; don't mark the card "none" to get past the check.
- misconceptions: [{ id, statement }]. First = the one the learner showed, phrased as they held it. Add 2-3 neighbouring wrong models for the check's distractors. Unused extras are fine. Ids are unique.
- correct: the right model in one or two sentences
- evidence: { quote, source }: the learner's own words only, verbatim, and where they came from
- sources: [{ label, url }]: authoritative http(s) pages that confirm every fact the card states
- createdAt: ISO timestamp
- spec: the beats, below
- scenario (optional): { title, steps: [{ time?, text }], from? }: one concrete workday for the idea, 2-6 steps (who does what at 9:00, 9:05...). The app offers it in a drawer ("In practice", key t) from the Reframe on, or after the check when there is none. Use it when the idea is easier to see in a real day than in a picture. Never put it at or before a guess or prediction (from).
- deeper (optional): { title, sections: [{ label, body, table? }] }: the long version, for a learner who wants to know why. The app keeps it closed ("Go deeper", key d) and offers it where it offers the scenario. This is the one place for paragraphs (35 words a sentence at most). Give it work the beats can't do: the mechanism step by step, one case worked by hand in a table, and a case where the idea fails. Compute every number in the table. Don't repeat the captions.
- retests: 2 more check questions (each a Choice's props, role "check"), each a different new case. Reviews rotate through the check and these, so the learner never sees the same wording twice in a row.
- terms: the glossary. One entry for every domain term the card uses that a newcomer might not know: acronyms (TLS, DNS, E&O), product names (PostgreSQL), and trade phrases ("cache hit", "cold start"). Each: { term, plain, example, why?, contrast?, aliases? }. plain says it in everyday words; example is one concrete case (who does what on an ordinary Tuesday morning); why says how it changes this card's answer. The app underlines each term and explains it on hover, and asks the learner before the topic's first card which terms they can't explain. A gloss is not a hint: never put the answer in it.

## Writing standard (about 80% Simplified Technical English)

cards validate enforces it. Errors block the card; warnings are your call (the 20% slack: keep a warning only when strict STE would blur the nuance).
- One sentence, one idea. Instructions and questions: 20 words at most. Explanations: 25 words at most. Past 1.5x either limit is an error.
- Start an instruction with a verb. Use active voice and simple tenses: say who does what.
- One word for one meaning across the card and its topic. Don't rotate synonyms ("segment", "slice", "cut") for the same thing.
- Keep real technical terms unchanged (PostgreSQL, TLS, DNS), and gloss each one in terms. An unglossed acronym or CamelCase name is an error.
- No stacked clauses: split a sentence with two semicolons or colons, or four commas.
- Test what the card teaches, not vocabulary. If the learner must decode a term to answer, gloss it, or the right answer can be a lucky guess.

## Beats

A card is 4-7 beats shown one per screen. Its core is a drawing the learner works with their hands. Pick that drawing first, then write the card around it.
1. Claim: the learner's words.
2-4 beats that make them look at and act on the idea:
   - Drawings: Split, Flow, Plot, Delta, Scene, Loop, Dots, Scrubber, Trace, Interactive. Use at least one, and two when the idea has both a shape and an amount.
   - Support, beside a drawing: Guess, a Choice with role "predict", Matrix, Compare, Order, Steps, Code. These are words and quizzes. A card with only these is refused.
   Let the learner work every drawing. cards validate refuses a card where none can be worked, and warns on each one that can't:
   - flip it: model on Split, Flow, Delta, Loop and Dots draws their belief first, then what happens (Plot and Compare take model too);
   - drag it: param on Split, Plot and Scene, or a Scrubber, makes a small simulator. Prefer this when an amount, a rate or a position changes;
   - step it: Trace runs code line by line. Tap it: Split's ask.
   Make them commit before they see the answer (Guess, predict, Split's ask, Order). A predict goes BEFORE the beat that reveals its answer, never after.
   A Flow's model.edges draw the belief's wiring (at least one). Mark the parts of the belief that are true with holds: true; they draw plain, the false parts draw as mistakes.
Then optionally one Reframe: the right model said once, large.
Last: Choice with role "check": the idea in a NEW case. Every wrong option names a misconception, and one of them is the first misconception.

Writing a check (and each retest):
- The stem never contains the right option's key words ("earns $1,200 gross profit ... What is $2.4M?" gives "gross profit" away; describe the money instead).
- Options are about the same length; the right one is not the longest or the most specific.
- When the topic names a company or product ("Acme interview prep"), every check and retest stays in that company's world: its users, its product, its market. A new case means a new situation there, not a bakery or a hospital.
- Each wrong option is a different belief. Two that say the same thing in other words count as one; cards validate refuses two that name the same misconception.
- No throwaway options ("The plan is broken", "Nothing changes"): every wrong option is a belief the learner could hold.

Text caps are enforced; aim well under them. No paragraphs anywhere.
Numbers you invent for a scenario are fine if the arithmetic is right and a caption or setup says they're illustrative.
Formulas (expr) are arithmetic in x. cards validate evaluates them at every value the slider can land on (up to 2,000 of them); it can't check your intent, so compute two values by hand.

Pick the drawing by the shape of the idea:
- where a total goes, what share counts → Split
- who sends what to whom, what owns what, pass-through → Flow
- how something grows or scales over a range (compounding, multiples, marginal cost) → Plot, with the belief as model
- counting a total where only the change matters (value created, a saving) → Delta
- space, angles, motion, forces (orbits, tilt, geometry) → Scene
- feedback or a cycle (signals that train, growth that funds growth) → Loop
- chance, risk, base rates → Dots (counts, not percentages)
- what code does as it runs (references, loops, async order) → Trace
- how quantities respond to a change, at one moment → Scrubber
- how something builds up or swings over time because of what it did before (a stock, a delay, repeated rounds) → Interactive
- a process or lifecycle → Flow; Loop when the end feeds the start
Ideas about judgment, people and communication have a shape too. Draw the consequence, not the advice:
- what to say or do first → Flow from each move to what the other person does next, with the belief's wiring as model
- what deserves the time, the words or the attention → Split, with the share they would give it as model
- how far to take something before it stops paying → Plot
- who is really in a group, how often a case comes up → Dots
- a reaction that feeds on itself (blame makes people hide mistakes) → Loop
Then add support where it helps:
- which kind of thing is which (terms, products, what includes what) → Matrix
- two situations the learner treats as the same (one plan for two customers, one rule in two regimes) → Compare
- intuition about size is off → Guess
- putting a sequence in order → Order; what happens at each stage → Steps, only beside a drawing

## Writing an Interactive

Use it when the idea is a behavior over time or between parts that the other drawings can't compute. It costs more to write and to check, so try Scrubber, Plot and Scene first.
- Make every pixel a function of the controls. One \`draw()\` reads the controls, computes everything, then paints. Call it on every input. No hidden state.
- Open on the interesting case, already drawn: the learner sees the trouble before they touch anything. Two or three controls at most, each tied to one of the card's beliefs, so a control that doesn't help is as useful as one that does.
- Keep the last result as a faint line when a control moves, so the learner compares without remembering.
- The frame already styles range inputs, buttons (\`aria-pressed="true"\` fills one) and focus rings, in the learner's theme. Use the tokens for color: --fg, --fg-2, --fg-3, --line, --line-strong, --surface, --raised, --accent, --accent-soft, --right, --wrong. The part that matters is the accent; the rest is grey. Give numbers the class "tnum".
- Panes go from 162px to 640px wide. Let the page wrap, write a grid's column as \`minmax(min(150px, 100%), 1fr)\` so it can shrink, give an SVG a viewBox and a max-width, and keep all text at 11px or more after scaling: put labels in HTML, not in a scaled SVG. The frame takes its height from the content; stay under 460px at a 440px pane, and under 300px in a tutor turn.
- No network, no storage, no libraries, no \`vh\`. Name every control with \`<label for="id">\` (around an \`<output>\` and an input, a label without \`for\` names the output), and write results in text (\`aria-live="polite"\`), not only in the drawing.
- The page hears every control the learner moves, by its label. In a tutor turn that reaches the tutor with the answer, so label controls in the learner's words. Call \`cards.report({ delay: 5, swing: "14 to 136" })\` at the end of draw() to add where they left it: at most 12 short facts.
- For a first meeting with the idea, give the beat \`steps\`: 3 or 4 chips, each with two or three full sentences on what just changed and why. In the script, \`cards.onStep((i) => {...})\` sets the controls and the moment for step i, then draws. The last step hands the drawing over: say what to try. Steps teach what happens, so any predict comes before this beat.
- Setting a slider's value in code? Dispatch an "input" event on it so its track fills.

Validate before adding: \`cards validate card.json\`, then \`cards add card.json\`.
Reference cards in ${join(here, "../examples")}. Read the one nearest your idea first:
- compound-growth-multiplies.json: an amount that grows. Split with a slider, a belief to flip and a part to tap, then a Scrubber.
- seasons-tilt-not-distance.json: space and motion. A Scene the learner drags through a year.
- shared-reference-changes-both.json: code. A Flow of which name holds which list, then a Trace run line by line.
- delays-make-stocks-swing.json: behavior over time. An Interactive the learner steers with three levers, plus a Go deeper worked by hand.
- https-hides-page-not-site.json: who sees what. A Flow and a Compare that open on the belief, plus an In practice walk-through.
`);
  console.log(reference());
  console.log(`\nSpec shape: { "root": "card", "elements": { "card": { "type": "Beats", "props": {}, "children": ["claim", "...", "check"] }, "claim": { "type": "Claim", "props": {...} }, ... } }
Every prop is a literal value: no $state, $bindState, repeat, visible or on.`);
}

// The tutor's side of a session (socratic-tutor run through the pane). The learner answers in the pane;
// every command here appends to sessions/<topic>.jsonl, and `state` replays it.
async function tutor() {
  const [sub, ...args] = positional;
  const topic = opt("topic");
  const s = topic ? slug(topic) : "";
  const need = () => {
    if (!s) {
      const all = listSessions().map((x) => `  ${x.topic}`).join("\n");
      return die(`✗ pass --topic "<the session's topic>"${all ? `; sessions:\n${all}` : "; no sessions yet (cards tutor start)"}`, 2);
    }
    const owner = state(loadEvents(s)).topic;
    return owner && owner !== topic ? die(`✗ ${owned(s, owner)}`) : s;
  };
  // JSON comes inline ('{...}'), from a file, or from stdin ("-"), so an agent needs no temp file.
  const json = (src: string | undefined) => {
    if (!src) die(`usage: cards tutor ${sub} --topic T <'{json}'|file.json|->`, 2);
    try { return JSON.parse(/^\s*[[{]/.test(src!) ? src! : readInput(src!)); } catch (e) { return die(`not valid JSON: ${(e as Error).message}`, 2); }
  };
  const write = (draft: Parameters<typeof append>[1]) => {
    try { return append(need(), draft, { topic }); } catch (e) {
      const msg = (e as Error).message;
      return die(`✗ ${msg}${/still waiting/.test(msg) ? `\n  collect it: cards tutor wait --topic "${topic}"\n  or record a terminal answer: cards tutor answer --topic "${topic}" "<their words>"` : ""}`);
    }
  };
  // The answer as the tutor needs it: what was asked, the learner's words, and for a choice the option's text, so nothing is looked up by index.
  // Flags: what the learner told the app outside an answer (terms they couldn't explain, guesses, phrases asked about),
  // since the answer before this one; before the first answer, the past week. Every flag in the window comes through
  // (none dropped by a cap); a repeat of the same flag shows once, at its latest time.
  const flags = (since: string, skip: string[] = []) => {
    const from = since || new Date(Date.now() - 7 * 86_400_000).toISOString();
    const out = new Map<string, { type: string; at: string; says: string }>();
    const heard = new Set([...state(loadEvents(need())).heard, ...skip]); // already delivered by a wake
    // A guess he took back (Undo in the app) is not a gap to probe.
    for (const x of standing(loadSignals(), withdrawnGuesses())) if (x.topic === topic && x.at > from && !heard.has(x.id)) { const says = describeSignal(x); out.delete(says); out.set(says, { type: x.type, at: x.at, says }); }
    return [...out.values()];
  };
  const answeredBefore = (turns: Turn[], t?: Turn) => {
    const i = t ? turns.indexOf(t) : turns.length;
    return turns.slice(0, i < 0 ? turns.length : i).reverse().find((x) => x.answeredAt)?.answeredAt ?? "";
  };
  const show = (t: Turn) => {
    const turns = state(loadEvents(need())).turns;
    const f = flags(answeredBefore(turns, turns.find((x) => x.turn === t.turn)));
    console.log(JSON.stringify({ ...agentTurn(t), ...(f.length ? { flags: f } : {}) }));
    if (t.answer?.told) process.stderr.write(`they asked to be told, for this question only. Explain it now: cards tutor note --topic "${topic}" "<text>"${t.prompt.reveal ? ", or cards tutor reveal" : ""}. It isn't evidence for a level. Test the idea later on a new case\n`);
    else if (t.prompt.reveal && !t.revealed) process.stderr.write(`the reveal is still hidden. Probe a wrong answer first; when they have it, or after 2 or 3 tries: cards tutor reveal --topic "${topic}"\n`);
  };
  const seconds = Number(opt("wait") ?? 540);
  // Waits for the answer, or wakes early (exit 76) when the learner presses Ask tutor in the pane about this topic
  // after the question went up. Each ask wakes the tutor once: delivered ids go in the log as "heard".
  const await_ = async (turn: string) => {
    const asked = state(loadEvents(need())).turns.find((x) => x.turn === turn)!;
    const file = join(root(), "signals.jsonl"), log = join(root(), "sessions", `${s}.jsonl`);
    let stamp = "";
    const asks = () => {
      const now = [file, log].map((f) => { const st = statSync(f, { throwIfNoEntry: false }); return `${st?.size}:${st?.mtimeMs}`; }).join();
      if (now === stamp) return null;
      stamp = now;
      const st = state(loadEvents(need()));
      const heard = new Set(st.heard);
      const up = st.open && flagged(st.open) && !heard.has(st.open.flag!.id) ? st.open.flag! : undefined;
      const fresh = loadSignals().filter((x): x is Extract<Signal, { type: "ask" }> => x.type === "ask" && x.intent === "tutor" && x.topic === topic && x.at > asked.at && !heard.has(x.id));
      return fresh.length || up ? { asked: fresh.slice(0, up ? 49 : 50), flag: up?.id } : null; // a heard event holds 50; the rest wake the next wait
    };
    const r = await waitFor(need(), turn, seconds * 1000, 250, asks).catch((e) => die(`✗ ${(e as Error).message}`));
    if (r && "interrupted" in r) {
      const { asked: said, flag: up } = r.interrupted;
      const ids = [...said.map((x) => x.id), ...(up ? [up] : [])];
      const turns = state(loadEvents(need())).turns;
      const f = flags(answeredBefore(turns, turns.find((x) => x.turn === turn)), ids);
      const body = JSON.stringify({
        turn, open: true, question: (turns.find((x) => x.turn === turn) ?? asked).prompt.question,
        ...(up ? { flagged: true } : {}),
        asked: said.map((x) => ({ phrase: x.phrase, at: x.at, ...(x.context ? { context: x.context } : {}), ...(x.cardId ? { cardId: x.cardId } : {}) })),
        ...(f.length ? { flags: f } : {}),
      });
      // Marked heard only once the tutor has the whole message: a pipe that fills up must not lose an ask.
      await new Promise<void>((ok, fail) => process.stdout.write(body + "\n", (e) => (e ? fail(e) : ok())));
      write({ type: "heard", signals: ids });
      if (up) process.stderr.write(`the learner flagged this question: something in it is wrong or missing. Read it as they would, then cards tutor amend it, or withdraw it and ask another. What they typed is kept. After an amend: cards tutor wait --topic "${topic}"\n`);
      if (said.length) process.stderr.write(`the learner asked you something; the question is still open. Reply: cards tutor note --topic "${topic}" "<text>", then cards tutor wait --topic "${topic}"\n`);
      process.exitCode = 76;
      return;
    }
    if (r) return show(r);
    process.stderr.write(`no answer yet after ${seconds}s. Run: cards tutor wait --topic "${topic}"\n`);
    process.exit(75);
  };
  // The writing standard, as a nudge: a tutor's question is an instruction, so the same sentence limit applies.
  // Terms pinned with cards tutor terms, or glossed on a card in this topic, count as explained.
  const nudge = (p: { question?: unknown } | null, st: State | undefined) => {
    if (typeof p?.question !== "string") return;
    const pinned = st ? mergeTerms(st.terms, ...loadCards().cards.filter((c) => c.topic === topic).map((c) => c.terms)) : [];
    const issues = styleIssues({ correct: "", terms: pinned, spec: { root: "r", elements: { q: { type: "Choice", props: { question: p.question } } } } });
    for (const i of issues.filter((x) => !x.at.startsWith("terms."))) process.stderr.write(`⚠ question: ${i.message.replace("add it to terms (plain, example)", "pin it with cards tutor terms")}\n`);
  };
  const pictureNudge = (p: Prompt, asked: Prompt[], st: State) => {
    const { givens } = st;
    const n = undrawn(asked, p);
    if (n > 2) process.stderr.write(`⚠ picture: ${n} new questions in a row with no picture. If the next one has structure, a flow or a change, draw that in "show", not its answer (cards guide tutor, "Draw the question"). Facts alone belong in givens\n`);
    const again = repeatedGivens(p, givens);
    if (again.length) process.stderr.write(`⚠ picture: this Compare says ${again.map((l) => `"${l}"`).join(", ")} again, and the givens already show it. Drop it with cards tutor amend --topic "${topic}" '{"show": null}', or draw what changes\n`);
  };
  const forced = opt("force") !== undefined ? { forced: opt("force")! } : {};
  // Everything that can stop a question runs before it is written: once it is in the log, the learner is reading it.
  const screen = (draft: Extract<Parameters<typeof append>[1], { type: "ask" | "amend" }>, st: State, asked: Prompt[]) => {
    let p: Prompt;
    try { p = (vet(st, draft) as Extract<SessionEvent, { type: "ask" }>).prompt; } catch { return void write(draft); } // write says what is wrong
    const flags = coach(p, st);
    if (flags.length && !forced.forced) die(`${flags.map((f) => `✗ ${f}`).join("\n")}\nNothing was shown to the learner. Rewrite it (cards guide tutor, "Teach first, then ask"), or if this check is wrong here pass --force "<reason>"`, 2);
    pictureNudge(p, asked, st);
  };
  switch (sub) {
    case "start": {
      const b = json(args[0]);
      if (topic && b.topic !== topic) return die(`--topic "${topic}" and the JSON's topic "${b.topic}" differ`, 2);
      if (typeof b.topic !== "string") return die('the JSON needs "topic"', 2);
      const existed = !!state(loadEvents(slug(b.topic))).topic;
      try { append(slug(b.topic), { type: "start", topic: b.topic, target: b.target ?? 4, skills: b.skills }, { topic: b.topic }); } catch (e) { return die(`✗ ${(e as Error).message}`); }
      console.log(`${existed ? "restructured" : "started"} "${b.topic}"\n`);
      return console.log(renderMap(state(loadEvents(slug(b.topic)))));
    }
    case "ask": {
      const raw = json(args[0]);
      const p = raw && typeof raw === "object" && !Array.isArray(raw) ? { kind: "text", ...raw, ...(opt("method") ? { method: opt("method") } : {}) } : raw;
      const st = topic ? state(loadEvents(slug(topic))) : undefined;
      nudge(p, st);
      const draft = { type: "ask" as const, turn: randomTurn(), prompt: p, ...forced };
      if (st) screen(draft, st, st.turns.map((t) => t.prompt));
      const e = write(draft) as Extract<SessionEvent, { type: "ask" }>;
      return await_(e.turn);
    }
    case "amend": {
      const st = state(loadEvents(need()));
      const raw = args[0] === undefined && opt("method") ? {} : json(args[0]);
      const patch = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw, ...(opt("method") ? { method: opt("method") } : {}) } : {};
      const unknown = Object.keys(patch).filter((k) => !promptFields.has(k));
      if (unknown.length) return die(`✗ no question field ${unknown.map((k) => `"${k}"`).join(", ")}; fields: ${[...promptFields].join(", ")}`, 2);
      if (!Object.keys(patch).length) return die("the JSON needs the fields to change, e.g. '{\"question\": \"...\"}'", 2);
      if (!st.open) return die("no question is open; an answered one can only be withdrawn");
      const p = Object.fromEntries(Object.entries({ ...st.open.prompt, ...patch }).filter(([, v]) => v !== null));
      nudge(p, st);
      const draft = { type: "amend" as const, turn: st.open.turn, prompt: p as never, ...forced };
      screen(draft, st, st.turns.slice(0, -1).map((t) => t.prompt));
      const e = write(draft) as Extract<SessionEvent, { type: "amend" }>;
      return console.log(`amended ${e.turn}; run cards tutor wait --topic "${topic}"`);
    }
    case "reveal": {
      const turn = args[0] ?? state(loadEvents(need())).turns.findLast((t) => t.answer && t.prompt.reveal && !t.revealed)?.turn;
      if (!turn) return die("no answered turn is holding anything back");
      write({ type: "reveal", turn });
      return console.log(`revealed ${turn}; it stays one tap away on the next question`);
    }
    case "withdraw": {
      const turn = args[0] ?? state(loadEvents(need())).open?.turn;
      if (!turn) return die("no question is open; name an answered turn to withdraw (cards tutor state --json lists them)");
      write({ type: "withdraw", turn });
      return console.log(`withdrew ${turn}; ask the next question when ready`);
    }
    case "wait": {
      const st = state(loadEvents(need()));
      // Before falling back to the last answer: an older one must not pass for an answer to a question that is gone.
      if (st.latest && st.withdrawn.includes(st.latest)) return die(`✗ turn ${st.latest} was withdrawn; ask the next question`);
      const t = st.open ?? st.turns.at(-1);
      if (!t) return die("no turns yet");
      return t.answer ? show(t) : await_(t.turn);
    }
    case "note": {
      const now = state(loadEvents(need())), open = noted(now);
      if (!open) return die("no question is open; put feedback in the next ask's lead");
      const text = args.join(" ").trim();
      if (!text) return die('usage: cards tutor note --topic T "<text>"', 2);
      write({ type: "note", turn: open.turn, text });
      return console.log(!now.open ? "noted under the question they asked to be told about" : `noted under the open question; run cards tutor wait --topic "${topic}"`);
    }
    case "answer": {
      const open = state(loadEvents(need())).open;
      if (!open) return die("no question is waiting for an answer");
      // --option is the number the learner saw (1-based), like the pane.
      const p = open.prompt;
      const answer = { ...(p.kind === "learn" ? { seen: p.beats.length } : {}), ...(opt("cell") ? { cell: cellNamed(open.prompt, opt("cell")!) } : {}), ...(args.length ? { text: args.join(" ") } : {}), ...(opt("option") ? { option: Number(opt("option")) - 1 } : {}), ...(opt("value") ? { value: Number(opt("value")) } : {}) };
      write({ type: "answer", turn: open.turn, answer, via: "terminal" });
      return console.log(`recorded the answer to ${open.turn}`);
    }
    case "level": {
      const [skill, n] = args;
      if (!skill || n === undefined || !opt("evidence")) return die('usage: cards tutor level --topic T <subskill> <0-5> --evidence "what they showed"', 2);
      const before = state(loadEvents(need())).skills.find((k) => k.id === skill)?.level;
      write({ type: "level", skill, level: Number(n), evidence: opt("evidence")!, ...forced });
      return console.log(`${skill}: ${before ?? "?"} → ${n}/5`);
    }
    case "focus":
      if (!args[0]) return die("usage: cards tutor focus --topic T <subskill>", 2);
      write({ type: "focus", skill: args[0] });
      return console.log(`focus: ${args[0]}`);
    case "givens":
      write({ type: "givens", items: json(args[0]) });
      return console.log("givens pinned");
    case "terms": {
      const items = json(args[0]);
      write({ type: "terms", items });
      return console.log(`pinned ${Array.isArray(items) ? items.length : 0} term(s) for the topic; cards in it underline them`);
    }
    case "card":
      if (!args[0]) return die("usage: cards tutor card --topic T <card-id>", 2);
      write({ type: "card", cardId: args[0] });
      return console.log(`linked ${args[0]}`);
    case "state": {
      if (!topic) {
        const all = listSessions();
        if (flag("json")) return console.log(JSON.stringify(all));
        if (!all.length) return console.log("No tutoring sessions yet.");
        for (const x of all) console.log(`${x.updated.slice(0, 10)}  ${String(Math.round(x.overall * 100)).padStart(3)}%  ${x.topic}${x.open ? "  (question waiting)" : ""}`);
        return;
      }
      const st = state(loadEvents(need()));
      if (!st.topic) return die(`no session for "${topic}"; cards tutor state lists them`);
      // Turns in the same shape ask and wait print: options counted from 1, with the picked option's words.
      const recentFlags = flags(answeredBefore(st.turns));
      if (flag("json")) return console.log(JSON.stringify({ ...st, turns: st.turns.map(agentTurn), open: st.open ? agentTurn(st.open) : null, flags: recentFlags }));
      console.log(renderMap(st));
      if (recentFlags.length) console.log(`\nLearner flags since the last answer (probe these next):\n${recentFlags.map((f) => `  - ${f.says}`).join("\n")}`);
      if (st.skipped) console.log(`\n⚠ ${st.skipped} line(s) in ${join(root(), "sessions", `${s}.jsonl`)} couldn't be read and were left out. A newer cards may have written them.`);
      if (st.givens.length) console.log(`\nGivens: ${st.givens.map((g) => `${g.label} ${g.value}`).join(" · ")}`);
      const disputes = st.skills.filter((k) => k.dispute);
      for (const k of disputes) console.log(`\nDisputed: ${k.label} at ${k.level}/5; learner says ${k.dispute!.level}/5 (${LEVELS[k.dispute!.level]}): "${k.dispute!.reason}". Probe it, then set the level.`);
      const recent = st.turns.slice(-6);
      if (recent.length) console.log(`\nLast ${recent.length} turns:`);
      if (st.turns.length > recent.length) console.log(`  (${st.turns.length - recent.length} earlier; --json has them all)`);
      for (const t of recent) {
        const a = agentTurn(t);
        const said = !t.answer ? "(waiting)" : [a.picked !== undefined ? `picked ${a.option}, "${a.picked}"` : undefined, a.row && `picked ${a.row} / ${a.col}`, t.prompt.kind === "learn" && "(read the lesson)", a.told && "(asked to be told)", a.value, a.text].filter((x) => x !== undefined && x !== false).join(" · ");
        console.log(`  Q: ${t.prompt.question}\n  A: ${said}`);
      }
      return;
    }
    case "open":
      return open(`#/tutor/${need()}`);
    default:
      die(TUTOR_USAGE, 2);
  }
}
// A turn as an agent reads it: the whole prompt as asked, and for an answer the learner's words, the picked
// option's words with its number as shown (from 1), or the value. The log stores option indexes from 0; nothing else does.
function agentTurn(t: Turn) {
  const { explored, ...rest } = t.answer ?? {};
  const a = t.answer && rest;
  const p = readable(t.prompt);
  // The raw prompt and answer stay as they are in the log; the flat fields are added for convenience.
  return {
    turn: t.turn, at: t.at, prompt: p, ...(a ? { answer: a } : {}), ...p,
    ...(a?.option !== undefined && t.prompt.kind === "choice" ? { option: a.option + 1, picked: t.prompt.options[a.option] } : {}),
    ...(a?.cell && t.prompt.kind === "matrix-pick" ? { cell: a.cell, row: t.prompt.rows[a.cell[0]], col: t.prompt.cols[a.cell[1]] } : {}),
    ...(a?.value !== undefined ? { value: a.value } : {}),
    ...(a?.text ? { text: a.text } : {}),
    ...(explored ? { explored } : {}),
    ...(t.via ? { via: t.via, answeredAt: t.answeredAt } : {}),
    ...(a?.told ? { told: true } : {}),
    ...(flagged(t) ? { flagged: true } : {}),
    ...(t.revealed ? { revealed: true } : {}),
    ...(t.notes?.length ? { notes: t.notes } : {}),
  };
}

/** A payoff cell by the names the learner sees, so nobody counts rows from 0 or 1. */
function cellNamed(p: Prompt, name: string): [number, number] {
  if (p.kind !== "matrix-pick") return die(`--cell answers a matrix-pick question; this one is ${p.kind}`, 2);
  const at = (side: string[], x = "") => side.findIndex((s) => s.toLowerCase() === x.trim().toLowerCase());
  const [r, c] = name.split("/");
  const cell: [number, number] = [at(p.rows, r), at(p.cols, c)];
  return cell.includes(-1) ? die(`--cell "${name}": use "<row>/<column>" with rows ${p.rows.join(", ")} and columns ${p.cols.join(", ")}`, 2) : cell;
}

// The code of a drawing is long and the tutor wrote it, so what an agent reads back names its size instead.
function readable(p: Prompt): Prompt {
  const slim = <S extends Prompt["show"]>(s: S): S => (s && typeof s.props.html === "string" ? { ...s, props: { ...s.props, html: `(${s.props.html.length} characters)` } } : s);
  return { ...p, ...(p.show ? { show: slim(p.show) } : {}), ...(p.reveal ? { reveal: { ...p.reveal, ...(p.reveal.show ? { show: slim(p.reveal.show) } : {}) } } : {}) };
}

const randomTurn = () => `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// The agent guide ships beside the code, so it can't describe another version. guide.md first; the others load on demand.
function guide() {
  const [name, ...extra] = positional;
  if (extra.length || (name !== undefined && !["detector", "tutor"].includes(name))) die(`unknown guide "${positional.join(" ")}"; run cards guide, or cards guide with one of: detector, tutor`, 2);
  process.stdout.write(readFileSync(join(here, `../guide/${name ?? "guide"}.md`), "utf8"));
}

const commands: Record<string, () => unknown> = {
  guide, add, validate, due, stats, list, methods, retire, open: () => open(), prompt, tutor,
  code: async () => (await import("./code/cli.ts")).code({ args: positional, flag, opt, die, readInput }),
  serve: () => {
    const port = Number(opt("port") ?? PORT);
    const server = serve(port);
    server.once("listening", () => console.log(`concept-cards on http://127.0.0.1:${(server.address() as { port: number }).port}  (data: ${root()})`));
    server.once("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "EADDRINUSE") die(`port ${port} is in use; stop what holds it, or pick another with CONCEPT_CARDS_PORT or --port`, 3);
      die(`couldn't listen on port ${port}: ${e.message}`, 3);
    });
  },
};

await commands[cmd!]!();

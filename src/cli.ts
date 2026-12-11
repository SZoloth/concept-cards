import { readFileSync, existsSync, readdirSync, statSync, mkdirSync, renameSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCard } from "./card.ts";
import { reference } from "./catalog.ts";
import { loadCards, loadReviews, writeCard, root } from "./store.ts";
import { queue, statusOf, DAILY_CAP } from "./schedule.ts";
import { serve, codeVersion } from "./server.ts";
import { append, loadEvents, state, slug, renderMap, listSessions, waitFor, owned, LEVELS, type Turn } from "./session.ts";

const PORT = Number(process.env.CONCEPT_CARDS_PORT ?? 4517);
const self = fileURLToPath(import.meta.url);
const here = dirname(self);
// From a checkout this runs as src/cli.ts under tsx; from the published package it is the bundle bin/cards.mjs.
const fromSource = self.endsWith(".ts");
const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string) => rest.includes(`--${name}`);
const opt = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const positional = rest.filter((a, i) => !a.startsWith("--") && !rest[i - 1]?.match(/^--(now|split|port|topic|wait|evidence|option|value)$/));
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

function add() {
  if (!positional.length) die("usage: cards add <file.json|-> [--replace]");
  let failed = false;
  for (const src of positional) {
    const input = readCard(src);
    const r = input.ok ? parseCard(input.raw) : { ok: false as const, errors: [input.error] };
    if (!r.ok) {
      failed = true;
      process.stderr.write(`✗ ${src}\n${r.errors.map((e) => `  ${e}`).join("\n")}\n`);
      continue;
    }
    try {
      console.log(`${writeCard(r.card, flag("replace"))} ${r.card.id}`);
    } catch (e) {
      failed = true;
      process.stderr.write(`✗ ${(e as Error).message}\n`);
    }
  }
  if (failed) process.exit(1);
}

function validate() {
  let bad = 0;
  if (positional.length) {
    for (const src of positional) {
      const path = existsSync(src) ? src : join(root(), "cards", `${src}.json`);
      const input = readCard(path);
      const r = input.ok ? parseCard(input.raw) : { ok: false as const, errors: [input.error] };
      if (r.ok) console.log(`✓ ${r.card.id}`);
      else {
        bad++;
        console.log(`✗ ${src}\n${r.errors.map((e) => `  ${e}`).join("\n")}`);
      }
    }
  } else {
    // Check stored cards against today's authoring rules; the deck itself reads them leniently.
    const dir = join(root(), "cards");
    for (const f of existsSync(dir) ? readdirSync(dir).filter((x) => x.endsWith(".json")).sort() : []) {
      const input = readCard(join(dir, f));
      const r = input.ok ? parseCard(input.raw) : { ok: false as const, errors: [input.error] };
      if (r.ok) console.log(`✓ ${r.card.id}`);
      else {
        bad++;
        console.log(`✗ ${f}\n${r.errors.map((e) => `  ${e}`).join("\n")}`);
      }
    }
  }
  if (bad) process.exit(1);
}

function due() {
  const now = opt("now") ? new Date(opt("now")!) : new Date();
  if (Number.isNaN(now.getTime())) die(`--now: "${opt("now")}" is not a date; use ISO, e.g. 2026-12-20`);
  const { cards } = loadCards();
  const reviews = loadReviews();
  // The daily cap applies to the whole deck first, so --topic never offers a card the app won't review.
  const topic = opt("topic");
  const all = queue(cards, reviews, now);
  const inTopic = (c: { topic?: string }) => !topic || c.topic === topic;
  const q = { ...all, due: all.due.filter(inTopic), fresh: all.fresh.filter(inTopic) };
  if (flag("json")) {
    console.log(JSON.stringify({ due: q.due.map((c) => c.id), overflow: q.overflow, fresh: q.fresh.map((c) => c.id), reviewedToday: q.reviewedToday }));
    return;
  }
  console.log(`${q.due.length} due  ·  ${q.reviewedToday}/${DAILY_CAP} reviewed today  ·  ${q.fresh.length} new${q.overflow ? `  ·  ${q.overflow} waiting past today's cap` : ""}`);
  for (const c of q.due) {
    const st = statusOf(c.id, reviews);
    console.log(`  ${c.id.padEnd(36)} ${c.concept}${st.kind === "scheduled" && st.lapses ? `  (missed ${st.lapses}×)` : ""}`);
  }
  for (const c of q.fresh) console.log(`  ${c.id.padEnd(36)} ${c.concept}  (new)`);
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

// Every card, so an agent can find one before writing a duplicate.
function list() {
  const { cards, invalid } = loadCards();
  const reviews = loadReviews();
  const rows = cards.map((c) => {
    const st = statusOf(c.id, reviews);
    return { id: c.id, concept: c.concept, topic: c.topic ?? null, misconceptions: c.misconceptions.map((m) => m.statement), status: st.kind === "new" ? "new" : `next ${st.due.toISOString().slice(0, 10)}` };
  });
  if (flag("json")) return console.log(JSON.stringify(rows));
  const topics = [...new Set(rows.map((r) => r.topic))];
  for (const t of topics) {
    console.log(t ?? "(no topic)");
    for (const r of rows.filter((x) => x.topic === t)) console.log(`  ${r.id.padEnd(40)} ${r.concept}  (${r.status})`);
  }
  for (const i of invalid) console.log(`  ✗ ${i.file}  (invalid; run cards validate)`);
}

// A wrong or unwanted card leaves the deck; its file moves to retired/ and its review history stays.
function retire() {
  if (!positional.length) die("usage: cards retire <id>...");
  for (const id of positional) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) die(`"${id}" is not a card id`);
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
  const dist = join(here, "../dist/index.html");
  const repo = join(here, "..");
  if (!existsSync(dist) && !fromSource) die(`the app is missing from this install (${dist}); reinstall concept-cards`);
  if (fromSource && (!existsSync(dist) || Math.max(newest(join(repo, "app")), newest(here)) > statSync(dist).mtimeMs)) {
    const b = spawnSync("pnpm", ["build"], { cwd: join(here, ".."), encoding: "utf8" });
    if (b.status !== 0) die(`build failed\n${b.stdout}${b.stderr}`);
  }
  // A server started from older code (or another data folder) would serve the wrong deck: replace it.
  const live = await running();
  if (live?.kind === "other") die(`port ${PORT} is in use by something else; set CONCEPT_CARDS_PORT`);
  if (live?.kind === "ours" && (live.version !== codeVersion() || live.data !== root())) {
    await fetch(`http://127.0.0.1:${PORT}/api/shutdown`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
    for (let i = 0; i < 40 && (await up()); i++) await new Promise((r) => setTimeout(r, 100));
    if (await up()) die(`an old server on port ${PORT} wouldn't stop; stop it and rerun`);
  }
  if (!(await up())) {
    const args = fromSource ? ["--import", join(here, "../node_modules/tsx/dist/esm/index.mjs"), self, "serve"] : [self, "serve"];
    const child = spawn(process.execPath, args, { detached: true, stdio: "ignore", env: process.env });
    child.unref();
    for (let i = 0; i < 40 && !(await up()); i++) await new Promise((r) => setTimeout(r, 100));
    if (!(await up())) die(`server did not start on port ${PORT}`);
  }
  const id = hashOverride ? undefined : positional[0];
  if (id && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) die(`"${id}" is not a card id`);
  const url = `http://127.0.0.1:${PORT}/${hashOverride ?? (id ? `#/card/${id}` : "#/")}`;
  if (flag("print")) return console.log(url);
  console.log(url);
  // Inside a Rex terminal the deck opens in a split pane beside the conversation; elsewhere, the default browser.
  const inRex = !!process.env.REX_BLOCK && spawnSync("terminal-browser", ["--version"], { stdio: "ignore" }).status === 0;
  if (inRex && spawnSync("terminal-browser", ["open", url, "--split", opt("split") ?? "right"], { stdio: "ignore" }).status === 0) return;
  const opener = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", url] : ["xdg-open", url];
  spawnSync(opener[0]!, opener.slice(1), { stdio: "ignore" });
}

function prompt() {
  console.log(`# Writing a concept card

A card is one JSON file:
- id: kebab-case, at most 48 characters
- concept: the idea, 2-6 words, as a chapter title ("Compound growth multiplies"); domain: one or two words
- topic: the deck groups cards by it. From socratic-tutor, the session's Topic exactly. Otherwise what the session was working on ("Interview prep: Acme"). Reuse an existing topic from \`cards list\` when it fits; same spelling.
- misconceptions: [{ id, statement }]. First = the one the learner showed, phrased as they held it. Add 2-3 neighbouring wrong models for the check's distractors. Unused extras are fine. Ids are unique.
- correct: the right model in one or two sentences
- evidence: { quote, source }: the learner's own words only, verbatim, and where they came from
- sources: [{ label, url }]: authoritative http(s) pages that confirm every fact the card states
- createdAt: ISO timestamp
- spec: the beats, below
- retests: 2 more check questions (each a Choice's props, role "check"), each a different new case. Reviews rotate through the check and these, so he never sees the same wording twice in a row.

## Beats

A card is 4-7 beats shown one per screen. Draw the idea; don't explain it in prose.
1. Claim: the learner's words.
2-4 beats that make them look at and act on the idea: Split, Flow, Plot, Matrix, Delta, Scene, Loop, Dots, Trace, Guess, Scrubber, Steps, Order, a Choice with role "predict", Code.
   Prefer a picture over a sentence. Use the "Your model" view (model prop on Split and Flow) to draw their belief first, then flip it.
   Make them commit before they see the answer (Guess, predict, Split's ask, Order). A predict goes BEFORE the beat that reveals its answer, never after.
   A Flow's model.edges draw the belief's wiring (at least one). Mark the parts of the belief that are true with holds: true; they draw plain, the false parts draw as mistakes.
Then optionally one Reframe: the right model said once, large.
Last: Choice with role "check": the idea in a NEW case. Every wrong option names a misconception, and one of them is the first misconception.

Writing a check (and each retest):
- The stem never contains the right option's key words ("earns $1,200 gross profit ... What is $2.4M?" gives "gross profit" away; describe the money instead).
- Options are about the same length; the right one is not the longest or the most specific.
- No throwaway options ("The plan is broken", "Nothing changes"): every wrong option is a belief the learner could hold.

Text caps are enforced; aim well under them. No paragraphs anywhere.
Numbers you invent for a scenario are fine if the arithmetic is right and a caption or setup says they're illustrative.
Formulas (expr) are arithmetic in x. cards validate evaluates them at every value the slider can land on (up to 2,000 of them); it can't check your intent, so compute two values by hand.

Pick primitives by the shape of the idea. Prefer a picture beat to a text beat (Steps, Order, Choice):
- where a total goes, what share counts → Split
- who sends what to whom, what owns what, pass-through → Flow
- how something grows or scales over a range (compounding, multiples, marginal cost) → Plot, with the belief as model
- which kind of thing is which (terms, products, what includes what) → Matrix
- counting a total where only the change matters (value created, a saving) → Delta
- space, angles, motion, forces (orbits, tilt, geometry) → Scene
- feedback or a cycle (signals that train, growth that funds growth) → Loop
- chance, risk, base rates → Dots (counts, not percentages)
- what code does as it runs (references, loops, async order) → Trace
- intuition about size is off → Guess
- how quantities respond to a change, at one moment → Scrubber
- a process or lifecycle → Steps (or Order to make them build it)

Validate before adding: \`cards validate card.json\`, then \`cards add card.json\`.
Reference card (read it first): ${join(here, "../examples/compound-growth-multiplies.json")}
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
      return die(`✗ pass --topic "<the session's topic>"${all ? `; sessions:\n${all}` : "; no sessions yet (cards tutor start)"}`);
    }
    const owner = state(loadEvents(s)).topic;
    return owner && owner !== topic ? die(`✗ ${owned(s, owner)}`) : s;
  };
  // JSON comes inline ('{...}'), from a file, or from stdin ("-"), so an agent needs no temp file.
  const json = (src: string | undefined) => {
    if (!src) die(`usage: cards tutor ${sub} --topic T <'{json}'|file.json|->`);
    try { return JSON.parse(/^\s*[[{]/.test(src!) ? src! : readInput(src!)); } catch (e) { return die(`not valid JSON: ${(e as Error).message}`); }
  };
  const write = (draft: Parameters<typeof append>[1]) => {
    try { return append(need(), draft, { topic }); } catch (e) {
      const msg = (e as Error).message;
      return die(`✗ ${msg}${/still waiting/.test(msg) ? `\n  collect it: cards tutor wait --topic "${topic}"\n  or record a terminal answer: cards tutor answer --topic "${topic}" "<their words>"` : ""}`);
    }
  };
  // The answer as the tutor needs it: what was asked, the learner's words, and for a choice the option's text, so nothing is looked up by index.
  const show = (t: Turn) => console.log(JSON.stringify(agentTurn(t)));
  const seconds = Number(opt("wait") ?? 540);
  const await_ = async (turn: string) => {
    const t = await waitFor(need(), turn, seconds * 1000);
    if (t) return show(t);
    process.stderr.write(`no answer yet after ${seconds}s. Run: cards tutor wait --topic "${topic}"\n`);
    process.exit(75);
  };
  switch (sub) {
    case "start": {
      const b = json(args[0]);
      if (topic && b.topic !== topic) return die(`--topic "${topic}" and the JSON's topic "${b.topic}" differ`);
      if (typeof b.topic !== "string") return die('the JSON needs "topic"');
      const existed = !!state(loadEvents(slug(b.topic))).topic;
      try { append(slug(b.topic), { type: "start", topic: b.topic, target: b.target ?? 4, skills: b.skills }, { topic: b.topic }); } catch (e) { return die(`✗ ${(e as Error).message}`); }
      console.log(`${existed ? "restructured" : "started"} "${b.topic}"\n`);
      return console.log(renderMap(state(loadEvents(slug(b.topic)))));
    }
    case "ask": {
      const e = write({ type: "ask", turn: randomTurn(), prompt: json(args[0]) });
      return await_((e as { turn: string }).turn);
    }
    case "wait": {
      const st = state(loadEvents(need()));
      const t = st.open ?? st.turns.at(-1);
      if (!t) return die("no turns yet");
      return t.answer ? show(t) : await_(t.turn);
    }
    case "answer": {
      const open = state(loadEvents(need())).open;
      if (!open) return die("no question is waiting for an answer");
      // --option is the number the learner saw (1-based), like the pane.
      const answer = { ...(args.length ? { text: args.join(" ") } : {}), ...(opt("option") ? { option: Number(opt("option")) - 1 } : {}), ...(opt("value") ? { value: Number(opt("value")) } : {}) };
      write({ type: "answer", turn: open.turn, answer, via: "terminal" });
      return console.log(`recorded the answer to ${open.turn}`);
    }
    case "level": {
      const [skill, n] = args;
      if (!skill || n === undefined || !opt("evidence")) return die('usage: cards tutor level --topic T <subskill> <0-5> --evidence "what they showed"');
      const before = state(loadEvents(need())).skills.find((k) => k.id === skill)?.level;
      write({ type: "level", skill, level: Number(n), evidence: opt("evidence")! });
      return console.log(`${skill}: ${before ?? "?"} → ${n}/5`);
    }
    case "focus":
      if (!args[0]) return die("usage: cards tutor focus --topic T <subskill>");
      write({ type: "focus", skill: args[0] });
      return console.log(`focus: ${args[0]}`);
    case "givens":
      write({ type: "givens", items: json(args[0]) });
      return console.log("givens pinned");
    case "card":
      if (!args[0]) return die("usage: cards tutor card --topic T <card-id>");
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
      if (flag("json")) return console.log(JSON.stringify({ ...st, turns: st.turns.map(agentTurn), open: st.open ? agentTurn(st.open) : null }));
      console.log(renderMap(st));
      if (st.skipped) console.log(`\n⚠ ${st.skipped} line(s) in ${join(root(), "sessions", `${s}.jsonl`)} couldn't be read and were left out. A newer cards may have written them.`);
      if (st.givens.length) console.log(`\nGivens: ${st.givens.map((g) => `${g.label} ${g.value}`).join(" · ")}`);
      const disputes = st.skills.filter((k) => k.dispute);
      for (const k of disputes) console.log(`\nDisputed: ${k.label} at ${k.level}/5; learner says ${k.dispute!.level}/5 (${LEVELS[k.dispute!.level]}): "${k.dispute!.reason}". Probe it, then set the level.`);
      const recent = st.turns.slice(-6);
      if (recent.length) console.log(`\nLast ${recent.length} turns:`);
      if (st.turns.length > recent.length) console.log(`  (${st.turns.length - recent.length} earlier; --json has them all)`);
      for (const t of recent) {
        const a = agentTurn(t);
        const said = !t.answer ? "(waiting)" : [a.picked !== undefined ? `picked ${a.option}, "${a.picked}"` : undefined, a.value, a.text].filter((x) => x !== undefined).join(" · ");
        console.log(`  Q: ${t.prompt.question}\n  A: ${said}`);
      }
      return;
    }
    case "open":
      return open(`#/tutor/${need()}`);
    default:
      die(`cards tutor <command> --topic "<topic>"

  start <json>           begin or restructure a session: {"topic", "target"?, "skills": [{"id","label","branch"?}]}
  ask <json> [--wait S]  show one question in the pane and wait for the answer (default 540s; exit 75 = still waiting)
  wait [--wait S]        keep waiting for the open question
  answer [text] [--option N] [--value V]   record an answer given in the terminal (N as shown, from 1)
  level <subskill> <0-5> --evidence "..."  set a level, with what earned it
  focus <subskill>       mark the current focus
  givens <json>          pin the scenario's facts: [{"label","value"}]

  <json> is inline ('{...}'), a file path, or - for stdin.
  card <card-id>         link a concept card made in this session
  state [--json]         skill map, givens, disputes, recent turns (no --topic: list sessions)
  open                   open the session in the pane`, sub ? 1 : 0);
  }
}
// A turn as an agent reads it: the whole prompt as asked, and for an answer the learner's words, the picked
// option's words with its number as shown (from 1), or the value. The log stores option indexes from 0; nothing else does.
function agentTurn(t: Turn) {
  const a = t.answer;
  // The raw prompt and answer stay as they are in the log; the flat fields are added for convenience.
  return {
    turn: t.turn, at: t.at, prompt: t.prompt, ...(a ? { answer: a } : {}), ...t.prompt,
    ...(a?.option !== undefined && t.prompt.kind === "choice" ? { option: a.option + 1, picked: t.prompt.options[a.option] } : {}),
    ...(a?.value !== undefined ? { value: a.value } : {}),
    ...(a?.text ? { text: a.text } : {}),
    ...(t.via ? { via: t.via, answeredAt: t.answeredAt } : {}),
  };
}

const randomTurn = () => `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const commands: Record<string, () => unknown> = {
  add, validate, due, stats, list, retire, open: () => open(), prompt, tutor,
  serve: () => {
    serve(Number(opt("port") ?? PORT));
    console.log(`concept-cards on http://127.0.0.1:${opt("port") ?? PORT}  (data: ${root()})`);
  },
};

const run = commands[cmd ?? ""];
if (!run) die(`cards <command>

  add <file|->... [--replace]   validate and store cards
  validate [file|id]...         check cards (no args: all stored)
  due [--topic T] [--now ISO] [--json]   what's up for review today
  open [id] [--print]           open the deck (a Rex split pane when inside Rex, else your browser)
  list [--json]                 every card and when it's next due
  retire <id>...                take a wrong or unwanted card out of the deck
  stats [--json]                misconceptions you've picked, most recent first
  prompt                        authoring guide for agents writing cards
  tutor <command> --topic T     run a socratic-tutor session through the pane (cards tutor for help)
  serve [--port N]              run the local app server

data: ${root()}`, cmd ? 1 : 0);
else await run();

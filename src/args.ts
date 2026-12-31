// The command line's shape: help text and the flags each command takes. Imports nothing heavy, so help and a
// wrong call answer without loading the validator.
import { root } from "./root.ts";

export const USAGE = () => `cards <command>

  add <file|->... [--replace]   validate and store cards
  add --examples                store the demo cards that come with this version
  validate [file|-|id]... [--json]   report every error in cards (no args: all stored)
  due [--topic T] [--now ISO] [--json]   what's up for review today
  open [id] [--topic T] [--print]   open the deck, one card or one topic's review (in Rex: a pane beside you, Leaf WebKit on macOS; else your browser)
  list [--json]                 every card and when it's next due
  methods [id] [--json]         the methods a product-judgment card or tutor question names, with when to use each
  methods --attach M <card>...  mark stored cards as product judgment and give them method M
  retire <id>...                take a wrong or unwanted card out of the deck
  stats [--json]                misconceptions you've picked, most recent first
  guide [detector|tutor]        the agent guide: start here
  prompt                        how to write a card
  tutor <command> --topic T     run a socratic-tutor session through the pane (cards tutor for help)
  code <command>                questions about a code change, answered by running it (cards code for help)
  serve [--port N]              run the local app server

exit: 0 ok · 1 problems found · 2 wrong call · 3 server or browser failed

data: ${root()}`;

export const TUTOR_USAGE = `cards tutor <command> --topic "<topic>"

  start <json>           begin or restructure a session: {"topic", "target"?, "skills": [{"id","label","branch"?}]}
                         (target is a number from 1 to 5, default 4)
  ask <json> [--method ID] [--wait S]
                         show one question in the pane and wait for the answer. "kind" is text, choice, number, matrix-pick or learn (text
                         is the default); choice takes "options", number takes "min" and "max", matrix-pick takes "rows", "cols",
                         "cells" and "explain": true. learn is a lesson, not a question: "beats" are its steps.
                         "reveal" is what happens, hidden until cards tutor reveal. "show" draws the question's situation:
                         {"type": "Flow", "props": {...}} (cards guide tutor has examples). --method (or
                         "method" in the JSON) shows a method from cards methods with the question. Default wait 540s; exit 75 = still waiting;
                         exit 76 = the learner pressed Ask tutor: the JSON's "asked" has their phrases, or "flagged"
                         is true: they pressed Flag question). "told": true in an answer: they pressed Just tell me
  wait [--wait S]        keep waiting for the open question (same exit codes)
  note "<text>"          reply under the open question without closing it (after exit 76), then wait again
  reveal [turn]          show what the last answered question held back: when they have it, or after 2 or 3 tries
  amend <json> [--method ID]
                         change the open question where it stands: only the fields you pass, null removes one. The learner keeps
                         what they typed. Then wait again
  withdraw [turn]        take a question back: the open one, or an answered one by its id (state --json). It leaves the pane,
                         "You said" and "Earlier questions"
  answer [text] [--option N] [--value V] [--cell "Row/Column"]
                         record an answer given in the terminal (N as shown, from 1; a cell by its row and column names)
  level <subskill> <0-5> --evidence "..."  set a level, with what earned it. After the first, a raise takes two answers in the
                         pane since the last change
  --force "<reason>"     on ask, amend and level: go past a check that is wrong here. ask and amend refuse a question that gives
                         its answer away (exit 2, nothing shown); the reason is kept in the log
  focus <subskill>       mark the current focus
  givens <json>          pin the scenario's facts: [{"label","value"}]
  terms <json>           pin the topic's glossary: [{"term","plain","example","why"?,"contrast"?,"aliases"?}];
                         the deck asks the learner which ones they can't explain before its first card

  <json> is inline ('{...}'), a file path, or - for stdin.
  card <card-id>         link a concept card made in this session
  state [--json]         skill map, givens, disputes, recent turns (no --topic: list sessions)
  open                   open the session in the pane`;

export const CODE_USAGE = `cards code <command>

  make [rev] [--dry]     find what a developer has to understand about a change, and store one open question about it. rev
                         is a commit (default HEAD) or base..head. --dry shows the question and saves nothing
  prompt                 how to write a question yourself: for an agent that already knows the change
  add <file|->           run a question written that way and print what came out. Once it has an answer written from
                         that, store it
  list                   every check, whether it is done, and once answered, whether its run
                         contradicts the change's description
  recheck                run stored checks on the code checked out now and retire any whose answer changed. A check whose
                         change is not in this branch is left alone
  retire <id>...         take a check out
  restore <id>...        bring a retired check back; list shows them
  share                  add what you have explained to the repo, for the team map
  map                    files with checks and how many someone has explained
  report                 counts only: checks, how many contradict their change's description, answers right, partly
                         right and wrong, how many you marked yourself, dropped candidates by reason

  --repo DIR             the repository (default: where you are)
  --env FILE             what the code needs to run: {"env": {...}, "deps": [...]}; default .concept-cards/code.json, ignored by git
  --unsandboxed          with make, add and recheck: run probes even when nothing isolates them, with your account's access
                         to files and the network. Without it they need bubblewrap (Linux), sandbox-exec (macOS) or your
                         own command in CONCEPT_CARDS_SANDBOX
  --json                 on every command but prompt

You answer in your own words. The proved answer is written from what the code printed when it ran, and every statement in it
is checked against that run. make sends the model command in config.json ("code") or CONCEPT_CARDS_CODE the diff, the
commit message, the changed files (whole up to 500 lines), the names of the repo's source files, the code that calls what
changed, the lines of the docs that mention it, the start of its manifests and of one related test, and what the probes
printed. To grade an answer, the app sends it the question, the proved answer and your words. The default is claude -p with
every tool off. Your words are stored in your data folder; share and report leave them out.

exit: 0 a check, or a good reason there is none · 1 problems found · 2 wrong call · 3 no sandbox, or the model command or git failed`;

type Flags = { value?: string[]; bool?: string[] };
const COMMANDS: Record<string, Flags> = {
  add: { bool: ["replace", "examples"] },
  validate: { bool: ["json"] },
  due: { value: ["topic", "now"], bool: ["json"] },
  open: { value: ["split", "topic"], bool: ["print"] },
  list: { bool: ["json"] },
  methods: { value: ["attach"], bool: ["json"] },
  retire: {},
  stats: { bool: ["json"] },
  prompt: {},
  guide: {},
  tutor: { value: ["topic", "wait", "evidence", "option", "value", "cell", "force", "method", "split"], bool: ["json", "print"] },
  code: { value: ["repo", "env"], bool: ["json", "dry", "unsandboxed"] },
  serve: { value: ["port"] },
};
export const VALUE_FLAGS = new Set(Object.values(COMMANDS).flatMap((f) => (f.value ?? []).map((v) => `--${v}`)));

/** Answers --help on stdout (exit 0) and a wrong command or flag on stderr (exit 2). Returns when the call can run. */
export function checkArgs(cmd: string | undefined, rest: string[]): void {
  const done = (text: string, code: 0 | 2): never => {
    (code ? process.stderr : process.stdout).write(`${text}\n`);
    process.exit(code);
  };
  const isHelp = (a: string) => a === "--help" || a === "-h";
  if (cmd === undefined || isHelp(cmd) || cmd === "help") done(USAGE(), 0);
  const flags = Object.hasOwn(COMMANDS, cmd!) ? COMMANDS[cmd!]! : done(`unknown command "${cmd}"; commands: ${Object.keys(COMMANDS).join(", ")}. See cards --help`, 2);
  const help = () => done(cmd === "tutor" ? TUTOR_USAGE : cmd === "code" ? CODE_USAGE : USAGE(), 0);
  if ((cmd === "tutor" || cmd === "code") && !rest.length) help();
  const known = [...(flags.value ?? []), ...(flags.bool ?? [])].map((f) => `--${f}`);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (isHelp(a)) help();
    if (!a.startsWith("--")) continue;
    if (flags.value?.includes(a.slice(2))) {
      if (rest[++i] === undefined || rest[i]!.startsWith("--")) done(`${a} needs a value. See cards ${cmd} --help`, 2);
    } else if (!flags.bool?.includes(a.slice(2))) {
      done(`unknown flag ${a} for cards ${cmd}; ${known.length ? `it takes ${known.join(", ")} (value after a space)` : "it takes no flags"}. See cards ${cmd} --help`, 2);
    }
  }
}

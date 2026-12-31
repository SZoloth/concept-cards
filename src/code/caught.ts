import type { Probe } from "./types.ts";

// A probe that prints "raises X" or "panics", alone or inside a larger answer, says what it caught, not why. It called
// the code wrongly, or this machine lacks something, just as often as the change is to blame. So for each error it writes
// the line CAUGHT: and then the error to stderr, and the answer counts only when every one of those texts leads to the
// repo's own code. Every doubt here ends as "no answer".

type Runner = Probe["runner"];
export type Files = { probe: string; /** The repo's path of a file named in a trace, or null when it isn't the repo's own code. */ own: (path: string) => string | null };
const MARK = "CAUGHT:";

const VERB = "raises|raised|throws|threw|rejects|rejected", DIES = "panics|panicked|aborts|aborted";
const NAME = "(?:[A-Z]\\w*(?:::|\\.))*[A-Z]\\w*";
/** The verb where a program writes it before an error: the end of a piece of text, or a name or "error" right after it. */
const WRITES = new RegExp(`\\b(?:${VERB})(?: an?)?:?\\s*(?:["'\`,]|[#$]?\\{|%[sqvT]|error\\b|${NAME})`);
const RAISED = new RegExp(`\\b(?:${VERB})(?: an?)?:? ([\\w:.]*\\w)`, "g");
/** The verb with the error's message after it instead of its class, which can start with any word. */
const TELLS = new RegExp(`\\b(?:${VERB})(?: an?)?:?\\s*(?:[#$]?\\{|["'\`]\\s*[+,]\\s*(?:str\\()?)\\s*(?:e|ex|exc|err|error)(?:\\.message)?\\s*(?:[}),;]|$)`, "m");
/** An ending is a value by itself, or the first or last word of one: "Price": "panics", and not "disk panics at noon". */
const ENDS = new RegExp(`(?:^|["'\`:=(,;]\\s*|CHECK: *)(?:${DIES})\\b|\\b(?:${DIES})(?=\\s*(?:$|["'\`,;)}\\]]))`, "g");
/** Prints an error's class, for a probe that puts no verb before it: { "second": e.name }. */
const PRINTS_CLASS = /\b(?:e|ex|exc|err|error)\.(?:class|name|constructor\.name|__class__)\b|\btype\((?:e|ex|exc|err|error)\)\.__name__/;
const CLASS = new RegExp(`(?<![\\w:.])(?:Errno::\\w+|(?:[A-Z]\\w*(?:::|\\.))*[A-Z]\\w*(?:Error|Exception|Exit|Interrupt))\\b`, "g");

/** The errors an answer names: "raises" with a class, or "panics" with none. Words that only pass through the code
 *  ("raises prices") are not errors: a probe that reports one has the verb in its own source, before what it caught. */
export function errorsIn(output: string, source: string): { dies: boolean; name: string }[] {
  const verb = WRITES.test(source), error = (w: string) => /^(?:[a-z]\w*(?:\.|::))*[A-Z]|^error$/.test(w) || TELLS.test(source);
  const raised = verb ? [...output.matchAll(RAISED)].filter((m) => error(m[1]!)).map((m) => ({ dies: false, name: m[1]! })) : [];
  const dies = source.search(ENDS) >= 0 ? [...output.matchAll(ENDS)].map(() => ({ dies: true, name: "" })) : [];
  const bare = !verb && PRINTS_CLASS.test(source) ? [...output.matchAll(CLASS)].map((m) => ({ dies: false, name: m[0] })) : [];
  return [...raised, ...dies, ...bare, ...(/^exits\b/i.test(output) ? [{ dies: true, name: "" }] : [])];
}

/** Files named in an error's trace, from the inside out, in one list for each time it was thrown; with the error's first line and, in Ruby, the function that refused its arguments. */
type Trace = { thrown: string[][]; message: string; callee?: string };
function read(runner: Runner, lines: string[]): Trace | null {
  switch (runner) {
    case "python": {
      // Python prints what an error was caused by above the error itself, so the last of the chain is the one that was caught.
      for (let at = 0; lines[at] === "Traceback (most recent call last):";) {
        const end = lines.findIndex((l, i) => i > at && /^\S/.test(l));
        if (end < 0) return null;
        const next = lines.findIndex((l, i) => i > end && /^(?:During handling of the above exception, another|The above exception was the direct cause of the following) exception(?: occurred)?:$/.test(l) && lines[i + 2]?.startsWith("Traceback "));
        if (next >= 0) { at = next + 2; continue; }
        return { thrown: [lines.slice(at, end).flatMap((l) => /^ {2}File "([^"]+)", line \d+/.exec(l)?.[1] ?? []).reverse()], message: lines[end]! };
      }
      return null;
    }
    case "node": case "tsx": {
      // A message can hold another program's trace, and a cause is set in deeper: every block at the outer level has to agree.
      const thrown: string[][] = [];
      let on = false;
      for (const l of lines) {
        const at = /^ {4}at /.test(l);
        if (at && !on) thrown.push([]);
        on = at;
        const f = at && /(?:\(|at (?:async )?)(?:file:\/\/)?(\/[^()]*?):\d+:\d+\)?$/.exec(l);
        if (f) thrown.at(-1)!.push(f[1]!);
      }
      return thrown.length ? { thrown, message: lines[0] ?? "" } : null;
    }
    case "ruby": {
      const head = /^(.+?):\d+:in ['`](.*?)': (.*)$/.exec(lines[0] ?? "");
      if (!head) return null;
      const from = lines.findIndex((l) => /^\s+from /.test(l)), rest = from < 0 ? [] : lines.slice(from);
      const end = rest.findIndex((l) => !/^\s+from /.test(l));
      return { thrown: [[head[1]!, ...rest.slice(0, end < 0 ? undefined : end).flatMap((l) => /^\s+from (.+?):\d+:in /.exec(l)?.[1] ?? [])]], message: head[3]!, callee: head[2]!.split(/[#. ]/).at(-1) };
    }
    case "go-test": {
      // Under each panic( line is the code that panicked; what is above the first one is the probe, recovering.
      const run = lines.findLastIndex((l) => /^goroutine \d+.*\[running/.test(l));
      const thrown: string[][] = [];
      for (const l of run < 0 ? [] : lines.slice(run + 1)) {
        if (l.startsWith("panic(")) thrown.push([]);
        const f = /^\t(.+?):\d+(?: \+0x[0-9a-f]+)?$/.exec(l);
        if (f) thrown.at(-1)?.push(f[1]!);
      }
      return thrown.length ? { thrown, message: lines[0] ?? "" } : null;
    }
    case "cargo-test": {
      const at = /panicked at (?:'.*', )?(.+?):\d+:\d+:?$/.exec(lines[0] ?? "");
      return at ? { thrown: [[at[1]!]], message: lines[1] ?? "" } : null;
    }
  }
}

/** What this machine or the sandbox lacks, in the words the languages, libraries and shells use for it. */
const LIMITS = new RegExp([
  /Read-only file system|\bEROFS\b|readonly database|unable to open database file|Permission denied|\bEACCES\b|\bEPERM\b|Operation not permitted/,
  /(?:Network|Host) is unreachable|\bENETUNREACH\b|\bEAI_AGAIN\b|\bENOTFOUND\b|getaddrinfo|Name or service not known|name resolution|no such host|server misbehaving|resolve host|Connection refused|\bECONNREFUSED\b/,
  /spawn\w* .*\bENOENT\b|\bENOENT\b.*spawn|_execute_child|No such file or directory - |executable file not found|command not found|^\S*sh: .*not found|kind: NotFound/,
  /Cannot find (?:module|package)|MODULE_NOT_FOUND|cannot load such file|No module named|No package metadata|distribution was not found|Could not find '|cannot open shared object|loading shared librar|Library not loaded|locate the bindings file/,
  /annot allocate|allocation (?:of .*)?failed|failed to allocate|out of memory|\bENOMEM\b|MemoryError|bad_alloc|start new thread|create thread|spawn thread|Resource temporarily unavailable|Too many open files|\bEMFILE\b|File too large|\bEFBIG\b|No space left|\bENOSPC\b/,
  /RecursionError|SystemStackError|stack level too deep|Maximum call stack/,
  /\/run(?:-\d+)?\/home\//,
].map((r) => r.source).join("|"), "im");
const SETUP = /^\w+ (?:\w+(?:\.|::))*(?:ModuleNotFoundError|ImportError|LoadError|SyntaxError|IndentationError|TabError|MissingSpec\w*|GemNotFound|PackageNotFoundError|DistributionNotFound)$/;
const WRONG_ARGS = /\btakes (?:no|exactly|at (?:most|least)|from|\d+)\b.*\bargument|missing (?:\d+ )?required .*argument|unexpected keyword argument|got (?:multiple values for|some positional-only) .*argument|wrong number of arguments|(?:unknown|missing) keywords?:|expected (?:at (?:least|most) )?\d+ arguments?\b/;

/** Why the errors an answer names are no answer, in words its writer can use, or null when the changed code raised them all. */
export function doubt(runner: Runner, source: string, output: string, err: string, files: Files): string | null {
  const lines = err.split("\n"), marks = lines.flatMap((l, i) => (l.trim() === MARK ? [i] : []));
  const blocks = marks.map((m, i) => lines.slice(m + 1, marks[i + 1])).filter((b) => b.join("").trim());
  const named = errorsIn(output, source);
  // An error value in Go or Rust carries no trace, and a call with the wrong arguments would not have compiled.
  const compiled = runner === "go-test" || runner === "cargo-test";
  const all = blocks.map((text) => ({ text, trace: read(runner, text) }));
  for (const b of all) { const no = blame(runner, source, output, b, files, compiled); if (no) return no; }
  const missing = (what: string) => `${what}: right before it reports an error, the probe has to write the line ${MARK} and then that error's own trace to stderr`;
  const [died, values] = [all.filter((b) => b.trace), all.filter((b) => !b.trace)];
  if (compiled ? named.filter((n) => n.dies).length > died.length || named.filter((n) => !n.dies).length > values.length : named.length > all.length) return missing(`the answer names ${named.length} error${named.length === 1 ? "" : "s"} and ${all.length} ${all.length === 1 ? "was" : "were"} shown after ${MARK}`);
  // Python and Ruby always print the class; Node prints the name an error had when it was made.
  for (const { name } of runner === "python" || runner === "ruby" ? named : []) {
    const last = name.split(/::|\./).at(-1)!;
    if (/^[A-Z]/.test(last) && !/^(?:Error|Exception)$/.test(last) && !blocks.some((b) => b.join("\n").includes(last))) return missing(`nothing after ${MARK} shows the ${name}`);
  }
  return null;
}

function blame(runner: Runner, source: string, output: string, { text, trace: t }: { text: string[]; trace: Trace | null }, files: Files, compiled: boolean): string | null {
  const limit = text.find((l) => LIMITS.test(l)) ?? (SETUP.test(output) ? output : undefined);
  if (limit) return `it comes from something this machine lacks, not from the change: ${limit.trim().slice(0, 300)}`;
  if (compiled && !t) return null;
  const thrown = (t?.thrown ?? []).map((x) => x.map(files.own).find((p) => p !== null));
  if (thrown.includes(files.probe)) return "the error was raised by the probe's own code, not by the repo's";
  if (!t || !thrown.length || thrown[0] === undefined) return `the text after ${MARK} does not show that the error came from the repo's code; it has to be the error's own trace`;
  if (WRONG_ARGS.test(t.message)) {
    const callee = t.callee ?? /([\w.<>]+)\(\)/.exec(t.message)?.[1]?.split(".").at(-1);
    // Decorators and wrappers put frames of the repo between the call and the error, so the name decides.
    if (!callee || /^(?:__\w+__|initialize|<.*>)$/.test(callee) || /<locals>/.test(t.message) || new RegExp(`\\b${callee.replace(/[?!=]$/, "")}\\b`).test(source)) return `the probe calls ${callee ?? "it"} with arguments it does not take: ${t.message.slice(0, 300)}`;
  }
  return null;
}

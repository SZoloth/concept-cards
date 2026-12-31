import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { plain } from "../format.ts";

// Reads a change out of git without touching the working repo: no worktree entries, no index writes, no hooks.
const HOOKLESS = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false"];
// Inside a git hook, GIT_DIR and friends point at the hook's repo and would win over -C.
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
const start = (repo: string, args: string[], env: Record<string, string> = {}, input?: string) =>
  // Paths come from commits, so none of them is ever a pattern: app/[id]/p.ts is that one file.
  spawnSync("git", [...HOOKLESS, "-C", repo, ...args], { encoding: "utf8", input, maxBuffer: 256 * 1024 * 1024, env: { ...clean(), GIT_LFS_SKIP_SMUDGE: "1", GIT_OPTIONAL_LOCKS: "0", GIT_LITERAL_PATHSPECS: "1", ...env } });
export function git(repo: string, args: string[], env?: Record<string, string>): string {
  const r = start(repo, args, env);
  if (r.status !== 0) throw new Error(`git ${args.find((x) => /^[a-z][a-z-]*$/.test(x))}: ${(r.stderr || r.error?.message || "failed").trim().split("\n")[0]}`);
  return r.stdout;
}

/** Which of these commits a repo has. A check belongs to every repo that has its commit, whatever the folder is called. */
export function commitsIn(repo: string, commits: string[]): Set<string> {
  // Asked of what is on disk: a partial clone would otherwise try to download each missing one.
  const r = start(repo, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], { GIT_NO_LAZY_FETCH: "1" }, commits.map((c) => `${c}\n`).join(""));
  return new Set((r.stdout ?? "").split("\n").flatMap((l) => (l.endsWith(" commit") ? [l.split(" ")[0]!] : [])));
}
export const isAncestor = (repo: string, commit: string, of: string) => start(repo, ["merge-base", "--is-ancestor", commit, of]).status === 0;

/** The folder a repo is known by: its main checkout, so every worktree of it is the same repo. */
export function mainCheckout(repo: string): string {
  const r = start(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]), common = r.stdout?.trim();
  return r.status === 0 && common && basename(common) === ".git" ? realpathSync(dirname(common)) : repo;
}

export type Change = { repo: string; name: string; base: string; commit: string; title: string; message: string };

/** The repo's root and the two commits a rev names: "HEAD", "abc123" (against its first parent) or "base..head". */
export function resolveChange(dir: string, rev = "HEAD"): Change {
  const repo = realpathSync(git(dir, ["rev-parse", "--show-toplevel"]).trim());
  const sha = (r: string) => {
    if (r.startsWith("-")) throw new Error(`"${r}" is not a revision`);
    try { return git(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${r}^{commit}`]).trim(); } catch { throw new Error(`no commit "${r}" in ${repo}`); }
  };
  const range = /^(.+?)(\.\.\.?)(.*)$/.exec(rev);
  const commit = sha(range ? range[3] || "HEAD" : rev);
  let base: string;
  if (range) base = range[2] === "..." ? git(repo, ["merge-base", sha(range[1]!), commit]).trim() : sha(range[1]!);
  else {
    const parents = git(repo, ["rev-list", "--parents", "-n", "1", commit]).trim().split(" ").slice(1);
    if (!parents.length) throw new Error(`${commit.slice(0, 7)} is the first commit; there is no earlier code to compare with. Pass base..head`);
    base = parents[0]!;
  }
  const message = git(repo, ["log", "-1", "--no-show-signature", "--format=%B", commit]).trim();
  return { repo, name: repoName(mainCheckout(repo)), base, commit, title: plain(message.split("\n")[0] ?? "").trim().slice(0, 200) || commit.slice(0, 7), message };
}

const repoName = (repo: string) => basename(repo).slice(0, 120) || "repo";

/** Blanks the filters the user set up. They would run here, and one that decrypts would put plain secrets in the checkout. */
function unfiltered(repo: string): string[] {
  const r = start(repo, ["config", "--name-only", "-z", "--get-regexp", "^filter\\..*\\.(smudge|process|required)$"]);
  return (r.stdout ?? "").split("\0").filter(Boolean).flatMap((k) => ["-c", `${k}=${k.endsWith(".required") ? "false" : ""}`]);
}

/** Writes one commit's files into dir. A private index keeps the user's own index and worktree list untouched. */
export function checkout(repo: string, sha: string, dir: string, index: string) {
  mkdirSync(dir, { recursive: true });
  git(repo, ["read-tree", sha], { GIT_INDEX_FILE: index });
  git(repo, [...unfiltered(repo), "checkout-index", "-a", "-q", `--prefix=${dir}/`], { GIT_INDEX_FILE: index });
}

export const LANGS: Record<string, "python" | "js" | "go" | "rust" | "ruby"> = {
  ".py": "python", ".js": "js", ".mjs": "js", ".cjs": "js", ".jsx": "js", ".ts": "js", ".tsx": "js", ".mts": "js", ".cts": "js", ".go": "go", ".rs": "rust", ".rb": "ruby",
};
export const isTest = (p: string) => /(^|\/)(tests?|__tests__|spec|testdata|fixtures)\/|(_test|\.test|\.spec|_spec)\.[a-z]+$|(^|\/)(test_|conftest)[^/]*\.py$/i.test(p);
const isBulk = (p: string) => /(^|\/)(node_modules|vendor|dist|build|target)\/|\.min\.|\.lock$|-lock\.|(^|\/)go\.sum$|\.snap$|_pb2?\.|\.pb\.go$|\.d\.ts$/i.test(p);

export type FileView = {
  path: string;
  role: "source" | "test" | "other";
  /** Line numbers in the changed file that the change added or edited, plus the lines either side of a pure deletion. */
  touched: Set<number>;
  /** The changed file as the model reads it: its line numbers, + for new lines, - for removed ones. */
  text: string;
};

/** Every changed text file, sources first. A short file is shown whole; a long one as the functions around each edit. */
export function changedFiles(c: Change): FileView[] {
  const names = git(c.repo, ["diff", "--no-ext-diff", "--no-textconv", "-M", "--name-status", "-z", "--diff-filter=ACMRT", c.base, c.commit]).split("\0");
  const paths: string[] = [];
  for (let i = 0; i < names.length - 1;) { const renamed = /^[RC]/.test(names[i]!); paths.push(names[i + (renamed ? 2 : 1)]!); i += renamed ? 3 : 2; }
  const out: FileView[] = [];
  for (const path of paths) {
    if (isBulk(path)) continue;
    const role = isTest(path) ? "test" : LANGS[extname(path).toLowerCase()] ? "source" : "other";
    const lines = fileAt(c, path)?.split("\n").length ?? 0;
    const span = role === "source" ? (lines <= 500 ? ["-U100000"] : ["-W", "-U20"]) : ["-U3"];
    const from = renamedFrom(names, path);
    const diff = git(c.repo, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "-M", ...span, c.base, c.commit, "--", path, ...(from ? [from] : [])]);
    const view = number(diff);
    if (view) out.push({ path, role, ...view });
  }
  const rank = { source: 0, test: 1, other: 2 };
  return out.sort((a, b) => rank[a.role] - rank[b.role] || b.touched.size - a.touched.size);
}

function renamedFrom(names: string[], path: string): string | undefined {
  const i = names.indexOf(path);
  return i >= 2 && /^[RC]\d/.test(names[i - 2]!) ? names[i - 1] : undefined;
}

export function number(diff: string): { touched: Set<number>; text: string } | null {
  const touched = new Set<number>(), out: string[] = [];
  let n = 0, inHunk = false;
  for (const line of diff.replace(/\n$/, "").split("\n")) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h) { if (inHunk) out.push("      ..."); n = Number(h[1]); inHunk = true; continue; }
    if (!inHunk || line.startsWith("\\")) continue;
    const body = line.slice(1);
    if (line[0] === "+") { touched.add(n); out.push(`${String(n++).padStart(5)} + ${body}`); }
    else if (line[0] === "-") { touched.add(Math.max(1, n - 1)); touched.add(n); out.push(`      - ${body}`); }
    else out.push(`${String(n++).padStart(5)}   ${body}`);
  }
  return out.length ? { touched, text: out.join("\n") } : null;
}

/** A file's text at the changed commit, read from git's own store so a symlink in the tree can't lead elsewhere. */
export function fileAt(c: Pick<Change, "repo" | "commit">, path: string, sha = c.commit): string | null {
  try { return git(c.repo, ["show", `${sha}:${path}`]); } catch { return null; }
}

/** Whether the change does more than edit comments and blank lines, so a comment-only commit costs no model call. */
export function hasCode(files: FileView[]): boolean {
  const comment = /^\s*(#(?!\[|!)|\/\/|\/?\*|--\s|"""|''')/;
  return files.some((f) => f.role === "source" && f.text.split("\n").some((l) => { const m = /^\s*\d* {0,1}([+-]) (.*)$/.exec(l); return !!m && !!m[2]!.trim() && !comment.test(m[2]!); }));
}

/** The changed files as they were before the change, by the path they had then. */
export function oldFiles(c: Change): { path: string; text: string }[] {
  const names = git(c.repo, ["diff", "--no-ext-diff", "--no-textconv", "-M", "--name-status", "-z", "--diff-filter=MRTD", c.base, c.commit]).split("\0");
  const out: { path: string; text: string }[] = [];
  for (let i = 0; i < names.length - 1;) { const path = names[i + 1]!; i += /^[RC]/.test(names[i]!) ? 3 : 2; const text = isBulk(path) || !LANGS[extname(path).toLowerCase()] ? null : fileAt(c, path, c.base); if (text !== null) out.push({ path, text }); }
  return out;
}

const DEFINES = [
  /^\s*(?:(?:export|default|pub(?:\([^)]*\))?|async|static|unsafe|const|public|private|protected|abstract)\s+)*(?:def|function\*?|func|fn|class|trait|struct|enum|interface|module)\s+(?:\([^)]*\)\s*)?(?:self\.)?([A-Za-z_$][\w$]*[?!]?)/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[\w$]+\s*=>)/,
  /^\s*(?:(?:public|private|protected|async|static|get|set)\s+)*(?!(?:if|for|while|switch|catch|return|function|with|else)\b)([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*(?::[^{;]+)?\{\s*$/,
];
const defines = (line: string) => { for (const r of DEFINES) { const m = r.exec(line); if (m) return m[1]!; } return null; };

/** Whether a probe uses something this commit of the repo defines. One that defines or assigns the name itself does not. */
export function usesRepo(c: Pick<Change, "repo">, sha: string, source: string): boolean {
  const code = source.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""').replace(/(?:#|\/\/).*$/gm, "");
  const own = new Set([...code.matchAll(/^\s*(?:(?:const|let|var)\s+)?([A-Za-z_]\w*)\s*:?=/gm)].map((m) => m[1]!).concat(code.split("\n").flatMap((l) => defines(l) ?? [])));
  const words = [...new Set(code.match(/[A-Za-z_]\w{2,}/g) ?? [])].filter((w) => !own.has(w));
  if (!words.length) return false;
  const hits = start(c.repo, ["grep", "-h", "-w", "-F", "-I", ...words.flatMap((w) => ["-e", w]), sha]).stdout ?? "";
  return hits.split("\n").some((l) => { const name = defines(l); return name !== null && words.includes(name); });
}

/** The name of the function or type a line sits in, by its indentation. */
function enclosing(lines: string[], n: number): { name: string; line: number } | null {
  const depth = (l: string) => /^\s*/.exec(l)![0].length;
  let limit = Infinity;
  for (let i = Math.min(n, lines.length) - 1; i >= 0 && n - i <= 400; i--) {
    const l = lines[i]!;
    if (!l.trim() || depth(l) >= limit) continue;
    const name = defines(l);
    if (name) return { name, line: i + 1 };
    if (i < n - 1) limit = Math.max(depth(l), 1);
  }
  return null;
}

/** A function from its first line to the line that closes it, or its first 50 lines. */
function bodyOf(lines: string[], from: number): string[] {
  const depth = /^\s*/.exec(lines[from - 1]!)![0].length;
  const end = lines.findIndex((l, i) => i >= from && l.trim() !== "" && /^\s*/.exec(l)![0].length <= depth && !/^\s*[)\]]/.test(l));
  const closes = end >= 0 && /^\s*(end\b|\})/.test(lines[end]!);
  return lines.slice(from - 1, Math.min(from + 49, end < 0 ? Infinity : closes ? end + 1 : end));
}

/** The functions and types whose lines a change touched, most touched first. */
export function touchedNames(c: Change, files: FileView[]): string[] {
  const count = new Map<string, number>();
  for (const f of files.filter((x) => x.role === "source")) {
    const lines = (fileAt(c, f.path) ?? "").split("\n");
    for (const n of f.touched) { const name = enclosing(lines, n)?.name; if (name) count.set(name, (count.get(name) ?? 0) + 1); }
  }
  return [...count].sort((a, b) => b[1] - a[1]).map(([n]) => n);
}

/** Where the changed names are used, two calls out, and what the repo's own documents say about them. */
export function uses(c: Change, files: FileView[]): { code: string; docs: string } {
  const code: string[] = [], docs = new Map<string, string>(), texts = new Map<string, string[]>();
  const text = (path: string) => texts.get(path) ?? texts.set(path, (fileAt(c, path) ?? "").split("\n")).get(path)!;
  let left = 5000, docsLeft = 4000, bodiesLeft = 9000;
  const bodies = new Map<string, string>();
  // A file the change shows whole needs no second copy.
  const seen = new Set<string>(), shown = new Set(files.filter((f) => f.role === "source").map((f) => f.path));
  const follow = (names: string[], out: number) => {
    const next: string[] = [];
    for (const name of names) {
      if (seen.has(name) || name.length < 3 || /^(__\w+__|initialize|constructor|main|new|default|self)$/.test(name)) continue;
      seen.add(name);
      const r = start(c.repo, ["grep", "-n", "-w", "-F", "-I", "--full-name", "-e", name, c.commit]);
      const hits = (r.stdout ?? "").split("\n").flatMap((l) => { const m = /^[0-9a-f]+:(.+?):(\d+):(.*)$/.exec(l); return m ? [{ path: m[1]!, line: Number(m[2]), text: m[3]!.trim().slice(0, 200) }] : []; });
      const callers = hits.filter((h) => LANGS[extname(h.path).toLowerCase()] && !isTest(h.path) && !isBulk(h.path) && !/(^|\/)(benches|examples?)\//.test(h.path) && !defines(h.text) && !/^(#|\/\/|\/?\*|import\b|from\b|require|use\b|["'])/.test(h.text));
      if (callers.length > 40) continue; // too common a word to mean this one
      for (const h of callers.slice(0, 5)) {
        const within = enclosing(text(h.path), h.line), row = `${h.path}:${h.line}${within ? ` (in ${within.name})` : ""}: ${h.text}`;
        if (row.length > left || code.includes(row)) continue;
        code.push(row); left -= row.length;
        if (!within) continue;
        next.push(within.name);
        const key = `${h.path}:${within.line}`, body = bodyOf(text(h.path), within.line).join("\n");
        if (shown.has(h.path) || bodies.has(key) || body.length > Math.min(2500, bodiesLeft)) continue;
        bodies.set(key, `${key}\n${body}`); bodiesLeft -= body.length;
      }
      if (!out) for (const h of hits.filter((x) => /\.(md|mdx|rst|adoc)$/i.test(x.path) && !/change|history|release|news|contribut/i.test(x.path)).slice(0, 3)) {
        const row = text(h.path).slice(Math.max(0, h.line - 3), h.line + 3).join("\n").slice(0, 700), key = `${h.path}:${Math.floor(h.line / 5)}`;
        if (row.length > docsLeft || docs.has(key)) continue;
        docs.set(key, `${h.path}, near line ${h.line}\n${row}`); docsLeft -= row.length;
      }
    }
    return next;
  };
  let names = touchedNames(c, files).slice(0, 8);
  for (let out = 0; out < 3 && names.length; out++) names = follow(names, out).slice(0, 8);
  return { code: [code.join("\n"), ...bodies.values()].join("\n\n"), docs: [...docs.values()].join("\n\n") };
}

/** Files that show how the project is laid out and called: its manifest, and a test that already uses the changed code. */
export function surroundings(c: Change, files: FileView[]): { tree: string; manifests: { path: string; text: string }[]; example?: { path: string; text: string }; uses: ReturnType<typeof uses> } {
  const all = git(c.repo, ["ls-tree", "-r", "--name-only", c.commit]).trim().split("\n");
  const near = new Set(files.filter((f) => f.role === "source").map((f) => f.path.split("/").slice(0, -1).join("/")));
  const code = all.filter((p) => LANGS[extname(p).toLowerCase()] && !isBulk(p));
  const tree = [...code.filter((p) => near.has(p.split("/").slice(0, -1).join("/"))), ...code.filter((p) => !near.has(p.split("/").slice(0, -1).join("/")))].slice(0, 120).join("\n");
  const manifests = ["package.json", "pyproject.toml", "setup.cfg", "go.mod", "Cargo.toml", "Gemfile", "tsconfig.json"].flatMap((p) => { const t = all.includes(p) ? fileAt(c, p) : null; return t ? [{ path: p, text: t.slice(0, 1500) }] : []; });
  const main = files.find((f) => f.role === "source");
  let example: { path: string; text: string } | undefined;
  if (main && !files.some((f) => f.role === "test")) {
    const stem = basename(main.path).replace(/\.[^.]+$/, "").toLowerCase();
    const p = all.filter((x) => isTest(x) && LANGS[extname(x).toLowerCase()] === LANGS[extname(main.path).toLowerCase()] && basename(x).toLowerCase().includes(stem)).sort((a, b) => a.length - b.length)[0];
    const t = p ? fileAt(c, p) : null;
    if (p && t) example = { path: p, text: t.split("\n").slice(0, 80).join("\n") };
  }
  return { tree, manifests, example, uses: uses(c, files) };
}

/** Folders git ignores that hold installed packages; a probe needs them and a fresh checkout doesn't have them. */
export function dependencyFolders(repo: string): string[] {
  const names = new Set(["node_modules", ".venv", "venv", "vendor", "target"]);
  const listed = git(repo, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]).split("\0").filter(Boolean).map((p) => p.replace(/\/$/, ""));
  return listed.filter((p) => names.has(basename(p)) && !p.split("/").slice(0, -1).some((s) => names.has(s)) && existsSync(join(repo, p))).slice(0, 200);
}

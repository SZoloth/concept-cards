import { spawn, spawnSync } from "node:child_process";
import { chmodSync, closeSync, constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from "node:path";
import { z } from "zod";
import { doubt, type Files } from "./caught.ts";
import { checkout, dependencyFolders, git, isTest, type Change } from "./git.ts";
import type { Probe, Run } from "./types.ts";

// Runs probes on throwaway copies of both commits. A probe is code a model wrote about code a stranger may have
// written, so it gets no network, no home folder, no secrets and a read-only copy of the repo. Where the system can't
// do that, nothing runs unless the user says --unsandboxed.

/** What a repo needs to run, when guessing isn't enough: an untracked .concept-cards/code.json, or --env FILE. */
const runConfig = z.object({
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()).default({}).describe("${ROOT} is the checkout; PATH is put before the normal one"),
  deps: z.array(z.string().refine((p) => !isAbsolute(p) && !p.split("/").includes(".."), "must be a path inside the repo").refine((p) => normalize(p) !== "." && normalize(p) !== "./", "must be a folder in the repo, not the repo itself")).default([]).describe("ignored folders a probe needs, relative to the repo"),
});
export type RunConfig = z.infer<typeof runConfig>;
export function loadRunConfig(repo: string, file?: string): RunConfig {
  const path = file ?? join(repo, ".concept-cards/code.json");
  if (!existsSync(path)) { if (file) throw new Error(`no such file: ${file}`); return { env: {}, deps: [] }; }
  // A committed file would let whoever wrote the repo choose what the runs can see. A link can lead to one, and so can
  // another spelling on a disk that ignores case.
  if (!file) {
    for (const p of [dirname(path), path]) if (lstatSync(p).isSymbolicLink()) throw new Error(`${relative(repo, p)} is a link; it only counts as your own setting when it is a real file`);
    const tracked = git(repo, ["ls-files", "-z", "--", ".concept-cards"], { GIT_LITERAL_PATHSPECS: "0", GIT_ICASE_PATHSPECS: "1" }).toLowerCase().split("\0");
    if (tracked.includes(".concept-cards") || tracked.includes(".concept-cards/code.json")) throw new Error(".concept-cards/code.json is committed; it only counts as your own setting when git ignores it");
  }
  const r = runConfig.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!r.success) throw new Error(`${path}: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return r.data;
}

export type Side = "before" | "after";
type Kind = "bwrap" | "sandbox-exec" | "wrapper" | "none";
const FAST_MS = 30_000, BUILD_MS = 240_000, OUTPUT_CAP = 200_000;
const PREFIX = "concept-cards-code-";

// Toolchains people install in their home folder. Named one by one: the rest of the home folder stays out of sight.
const TOOLCHAINS = [".cargo/bin", ".cargo/registry", ".cargo/git", ".rustup/toolchains", ".rustup/settings.toml", "go/pkg/mod", ".nvm/versions", ".volta", ".fnm", ".pyenv", ".rbenv", ".asdf/installs", ".asdf/shims", ".local/share/uv/python", ".local/share/mise/installs", ".local/share/fnm", ".bun/bin", ".gem/ruby"];
const SYSTEM = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/lib32", "/opt", "/nix/store", "/home/linuxbrew/.linuxbrew", "/etc/alternatives", "/etc/ld.so.cache", "/etc/ld.so.conf", "/etc/ld.so.conf.d", "/etc/localtime", "/etc/mime.types", "/etc/passwd", "/etc/group"];

function wrapper(): string[] | null {
  const v = process.env.CONCEPT_CARDS_SANDBOX?.trim();
  if (!v) return null;
  const cmd: unknown = v.startsWith("[") ? JSON.parse(v) : v.split(/\s+/);
  if (!Array.isArray(cmd) || !cmd.length || !cmd.every((x) => typeof x === "string" && x)) throw new Error("CONCEPT_CARDS_SANDBOX must be a command");
  return cmd as string[];
}

const works = (cmd: string, args: string[]) => spawnSync(cmd, args, { stdio: "ignore", timeout: 10_000 }).status === 0;
/** Turning the sandbox off takes the flag. With it, an empty CONCEPT_CARDS_SANDBOX skips one that works. */
function detect(unsandboxed: boolean): Kind {
  if (wrapper()) return "wrapper";
  if (unsandboxed && process.env.CONCEPT_CARDS_SANDBOX === "") return "none";
  if (process.platform === "linux" && works("bwrap", ["--ro-bind", "/", "/", "--unshare-all", "true"])) return "bwrap";
  if (process.platform === "darwin" && works("sandbox-exec", ["-p", "(version 1)(allow default)", "true"])) return "sandbox-exec";
  return "none";
}
export class NoSandbox extends Error {
  constructor(why: string) {
    super(`${why}, so nothing was run: a probe is code a model wrote, and it could read your files and use the network.
  Linux: install bubblewrap (apt install bubblewrap, or dnf install bubblewrap). If it is installed, this system blocks it; "bwrap --ro-bind / / --unshare-all true" says why
  Anywhere: set CONCEPT_CARDS_SANDBOX to a command that isolates what it runs
  To run without one anyway, with your account's access to everything: --unsandboxed`);
  }
}

/** Deletes a folder a run could write to, with whatever permissions the run left on it. False when something is left. */
function discard(path: string): boolean {
  const open = (p: string) => { if (!lstatSync(p, { throwIfNoEntry: false })?.isDirectory()) return; chmodSync(p, 0o700); for (const f of readdirSync(p)) open(join(p, f)); };
  for (const again of [false, true]) try { if (again) open(path); rmSync(path, { recursive: true, force: true }); return true; } catch {}
  return false;
}

/** Removes folders left by runs whose process is gone (a crash, a closed laptop). */
function sweep(parent: string) {
  for (const f of readdirSync(parent)) {
    const pid = new RegExp(`^${PREFIX}(\\d+)-`).exec(f)?.[1];
    if (!pid) continue;
    try { process.kill(Number(pid), 0); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ESRCH") discard(join(parent, f)); }
  }
}

export type RunResult = Run & { reason?: "probe-failed" | "timeout" | "no-answer" | "too-long" | "machine-specific" };
export type Bench = {
  isolation: "sandbox" | "none"; how: Kind; problem: (p: Probe) => string | null;
  run: (p: Probe, side: Side, attempt?: number) => Promise<RunResult>;
  /** Runs a command of the user's own, as command() does. Closing the bench ends it. */
  own: (cmd: string[], input: string, ms: number) => Promise<Raw>;
  close: () => void;
};

/** Two checkouts of a change, ready to run probes. Always close it; a crash or Ctrl-C closes it too.
 *  In its folder: a checkout, a build cache and copies of the repo's own build caches for each side, and one folder per
 *  run. Only the last three can be written to, and none of them holds a folder that is mounted by itself.
 *  `left` is how many milliseconds all of it still has. */
export function openBench(c: Pick<Change, "repo" | "base" | "commit">, config: RunConfig, unsandboxed = false, left = () => Infinity): Bench {
  const how = detect(unsandboxed);
  if (how === "none" && !unsandboxed) throw new NoSandbox("there is no working sandbox on this machine");
  const parent = realpathSync(tmpdir());
  sweep(parent);
  const tmp = mkdtempSync(join(parent, `${PREFIX}${process.pid}-`));
  const live = new Set<number>();
  const close = () => {
    for (const pid of live) try { process.kill(-pid, "SIGKILL"); } catch {}
    discard(tmp); // what is left, the next run's sweep tries again
    process.off("exit", close);
    for (const s of SIGNALS) process.off(s, stop);
  };
  const stop = (s: NodeJS.Signals) => { close(); process.kill(process.pid, s); };
  process.on("exit", close);
  for (const s of SIGNALS) process.on(s, stop);
  try {
    const deps = [...new Set([...dependencyFolders(c.repo), ...config.deps.map((d) => normalize(d).replace(/\/$/, ""))])].filter((d) => existsSync(join(c.repo, d)));
    const caches = how === "wrapper" ? [] : deps.filter((d) => isCache(config, d) || (basename(d) === "target" && small(join(c.repo, d))));
    const side = (name: Side): Checkout => {
      const cache = join(tmp, `cache-${name}`), root = join(tmp, name);
      mkdirSync(cache);
      // A build cache has to be written to, so each side gets a copy of its own and the user's stays as it was.
      const from = deps.map((d, i) => {
        if (!caches.includes(d)) return realpathSync(join(c.repo, d));
        const copy = join(tmp, `seed-${name}-${i}`);
        cpSync(join(c.repo, d), copy, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
        return copy;
      });
      const s: Checkout = { root, cache, deps: [], fill: () => {
        discard(root);
        checkout(c.repo, name === "after" ? c.commit : c.base, root, join(tmp, `${name}.index`));
        // Only a folder the commit doesn't have: one it does have is the code being asked about.
        s.deps = deps.flatMap((path, i) => (place(from[i]!, path, root, how === "bwrap") ? [{ path, from: from[i]!, cache: caches.includes(path) }] : []));
      } };
      s.fill();
      return s;
    };
    const ctx: Ctx = { tmp, sides: { after: side("after"), before: side("before") }, config, repo: c.repo, how, tools: toolchains(), limits: how === "bwrap" ? limits() : [], editable: editable(c.repo), runs: 0, left };
    const isolation = how === "none" || (how !== "bwrap" && !sealed(ctx)) ? "none" : "sandbox";
    if (isolation === "none" && !unsandboxed) throw new NoSandbox(how === "wrapper" ? "the command in CONCEPT_CARDS_SANDBOX leaves your home folder or the network in reach" : "sandbox-exec leaves your home folder in reach");
    // One run at a time on each side: two probes can share a path, a package or a build folder.
    const queue: Record<Side, Promise<unknown>> = { before: Promise.resolve(), after: Promise.resolve() };
    const run: Bench["run"] = (p, name, attempt = 0) => { const next = queue[name].then(() => runProbe(ctx, p, name, attempt, live)); queue[name] = next.catch(() => {}); return next; };
    const own: Bench["own"] = (cmd, input, ms) => command(cmd, input, ms, tmp, live);
    return { how, isolation, problem: (p) => probeProblem(p, ctx), run, own, close };
  } catch (e) { close(); throw e; }
}
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const isCache = (config: RunConfig, dep: string) => ["GOCACHE", "CARGO_TARGET_DIR"].some((k) => config.env[k]?.replace(/\/$/, "") === `\${ROOT}/${dep}`);
/** A project's target folder can be many gigabytes; past this a cold build is quicker than the copy. */
const small = (dir: string) => Number(spawnSync("du", ["-sm", dir], { encoding: "utf8" }).stdout?.split("\t")[0] || Infinity) <= 1500;
type Checkout = { root: string; cache: string; deps: { path: string; from: string; cache: boolean }[]; fill: () => void };
type Ctx = { tmp: string; sides: Record<Side, Checkout>; config: RunConfig; repo: string; how: Kind; tools: { from: string; to: string }[]; limits: string[]; editable: string[]; runs: number; left: () => number };

const toolchains = () => TOOLCHAINS.map((t) => join(homedir(), t)).concat(process.env.GOMODCACHE ?? [], process.env.RUSTUP_HOME ?? []).filter((p) => existsSync(p)).map((to) => ({ from: realpathSync(to), to }));

/** Memory and file size for each process, and how many processes, so a runaway probe hits a wall before the machine does.
 *  --data counts memory in use; an address-space limit would stop Node and Go, which reserve far more than they use. */
function limits(): string[] {
  const cmd = ["prlimit", `--data=${4 * 2 ** 30}`, "--nproc=4096", `--fsize=${2 * 2 ** 30}`, "--core=0"];
  return works(cmd[0]!, [...cmd.slice(1), "true"]) ? cmd : [];
}

/** Folders of the repo that its virtual environment imports from in place (pip install -e), relative to the repo. The
 *  environment names them in the user's working copy; a probe has to import the checkout's. */
function editable(repo: string): string[] {
  const out = new Set<string>();
  for (const lib of [".venv/lib", "venv/lib"].map((d) => join(repo, d)).filter((d) => existsSync(d))) for (const py of readdirSync(lib)) {
    const site = join(lib, py, "site-packages");
    for (const f of existsSync(site) ? readdirSync(site) : []) {
      const hook = /^__editable__.*\.py$/.test(f);
      if (!hook && !f.endsWith(".pth")) continue;
      const text = readFileSync(join(site, f), "utf8");
      const dirs = hook ? [...text.matchAll(/["'](\/[^"']+)["']/g)].map((m) => dirname(m[1]!)) : text.split("\n").map((l) => l.trim()).filter((l) => isAbsolute(l));
      for (const d of dirs) { const rel = relative(repo, existsSync(d) ? realpathSync(d) : d); if (rel && !rel.startsWith("..")) out.add(rel); }
    }
  }
  return [...out];
}

/** Puts a dependency folder into a checkout. A sandbox mounts it there read-only. Elsewhere each package is a link, and
 *  a link that was already relative (a workspace package) is kept, so it leads to the checkout's code and not the working copy's. */
function place(from: string, dep: string, root: string, mounted: boolean): boolean {
  const to = join(root, dep);
  if (lstatSync(to, { throwIfNoEntry: false }) || !inside(root, dirname(dep))) return false;
  if (mounted) { if (!statSync(from).isDirectory()) return false; mkdirSync(to, { recursive: true }); return true; }
  const link = (src: string, dst: string, depth: number) => {
    const st = lstatSync(src);
    if (st.isSymbolicLink()) symlinkSync(readlinkSync(src), dst);
    else if (st.isDirectory() && depth > 0) { mkdirSync(dst, { recursive: true }); for (const f of readdirSync(src)) link(join(src, f), join(dst, f), basename(join(src, f)).startsWith("@") ? 1 : 0); }
    else symlinkSync(src, dst);
  };
  mkdirSync(dirname(to), { recursive: true });
  if (basename(dep) === "node_modules") link(from, to, 1);
  else symlinkSync(from, to);
  return true;
}

/** True when every existing step of a relative path is a real folder, so a link in the repo can't lead a write outside it. */
function inside(root: string, rel: string): boolean {
  let at = root;
  for (const part of normalize(rel).split(sep).filter((x) => x && x !== ".")) {
    if (part === "..") return false;
    at = join(at, part);
    const st = lstatSync(at, { throwIfNoEntry: false });
    if (!st) return true;
    if (!st.isDirectory()) return false;
  }
  return true;
}

const SUFFIX: Record<Probe["runner"], RegExp> = { python: /\.py$/, node: /\.(mjs|cjs|js)$/, tsx: /\.(ts|tsx|mts|cts)$/, "go-test": /_test\.go$/, "cargo-test": /(^|\/)tests\/[a-z0-9_]+\.rs$/, ruby: /\.rb$/ };

/** Why a probe can't be written, or null. It must be a new file, inside both checkouts, and outside the shared dependencies. */
function probeProblem(p: Probe, ctx: Ctx, sides: Side[] = ["after", "before"]): string | null {
  const parts = p.path.split("/");
  if (isAbsolute(p.path) || p.path.includes("\\") || p.path.includes("\0") || parts.some((x) => x === "" || x === "." || x === "..") || parts[0] === ".git") return `path "${p.path}" must be relative and stay inside the repo`;
  if (!SUFFIX[p.runner].test(p.path)) return `path "${p.path}" does not fit the runner ${p.runner} (${{ python: "*.py", node: "*.mjs", tsx: "*.ts", "go-test": "*_test.go, in the package's folder", "cargo-test": "tests/<name>.rs", ruby: "*.rb" }[p.runner]})`;
  for (const { root, deps } of sides.map((s) => ctx.sides[s])) {
    if (deps.some((d) => under(p.path, d.path))) return `path "${p.path}" is inside a dependency folder`;
    if (!inside(root, dirname(p.path))) return `path "${p.path}" leaves the repo through a link`;
    if (lstatSync(join(root, p.path), { throwIfNoEntry: false })) return `path "${p.path}" already exists; a probe must be a new file`;
  }
  return null;
}

/** One command of a run. Only a step that builds may write to the build cache, and it runs none of the probe: a probe that
 *  could write there could change what a later one prints. */
type Step = { argv: string[]; ms: number; cwd: string; builds?: true };
const KEEP = 'd=${0%/*}; export -p > "$d/env"; printf %s "$PWD" > "$d/cwd"; printf %s "$1" > "$d/exe"\n';
/** `whole` is for a wrapper, which may keep nothing between two commands. */
function steps(p: Probe, root: string, out: string, whole: boolean): Step[] {
  const run = (argv: string[], cwd = "."): Step => ({ argv, ms: FAST_MS, cwd });
  switch (p.runner) {
    case "python": {
      const venv = [".venv", "venv"].find((v) => lstatSync(join(root, v), { throwIfNoEntry: false }));
      // The interpreter is looked up in the sandbox, where the venv is mounted: python3 there is the venv's when PATH has it first.
      return [run([venv ? "python" : "python3", p.path])];
    }
    case "node": return [run(["node", p.path])];
    case "tsx": return [run(["sh", "-c", 'if [ -x node_modules/.bin/tsx ]; then exec node_modules/.bin/tsx "$1"; elif command -v tsx >/dev/null; then exec tsx "$1"; else exec node --experimental-strip-types --no-warnings "$1"; fi', "sh", p.path])];
    case "ruby": return [run(["ruby", "-Ilib", "-I.", p.path])];
    case "go-test": {
      const dir = dirname(p.path), mod = above(root, dir, "go.mod"), pkg = `./${relativeTo(mod, dir)}`;
      const only = `^(${[...p.source.matchAll(/^func (Test\w+)\(/gm)].map((m) => m[1]).join("|") || "Test"})$`;
      if (whole) return [{ argv: ["go", "test", "-count=1", "-vet=off", "-v", "-run", only, pkg], ms: BUILD_MS, cwd: mod }];
      return [{ argv: ["go", "test", "-c", "-vet=off", "-o", `${out}/probe.test`, pkg], ms: BUILD_MS, cwd: mod, builds: true }, run([`${out}/probe.test`, "-test.v", "-test.run", only], dir)];
    }
    case "cargo-test": {
      const cwd = above(root, dirname(p.path), "Cargo.toml");
      const cargo = (...more: string[]) => ["cargo", "test", "--offline", "-q", ...more, "--test", basename(p.path, ".rs"), "--", "--nocapture", "--test-threads=1"];
      if (whole) return [{ argv: cargo(), ms: BUILD_MS, cwd }];
      // cargo hands the finished test to KEEP instead of starting it, and the next step starts it the way cargo would have.
      return [{ argv: cargo("--config", `target."cfg(all())".runner=["sh","${out}/keep"]`), ms: BUILD_MS, cwd, builds: true }, run(["sh", "-c", '. "$0/env" && cd "$(cat "$0/cwd")" && exec "$(cat "$0/exe")" --quiet --nocapture --test-threads=1', out])];
    }
  }
}
const relativeTo = (from: string, to: string) => (from === "." ? to : to === from ? "." : to.slice(from.length + 1));
function above(root: string, dir: string, file: string): string {
  for (let d = dir; ; d = dirname(d)) { if (existsSync(join(root, d, file))) return d; if (d === "." || d === "/") return "."; }
}

/** Where one command finds its folders. HOME and the temporary folder are new for every command and gone after it. */
type Places = { root: string; cache: string; home: string; tmp: string };
/** The whole environment a probe sees. Hash order and time zone differ between runs on purpose, so an answer that
 *  depends on either shows up as unstable and is dropped. */
function environment(ctx: Ctx, { root, cache, home: HOME, tmp: TMPDIR }: Places, attempt: number): Record<string, string> {
  const home = homedir();
  const at = (v: string) => v.replaceAll("${ROOT}", root);
  const { after, before } = ctx.sides;
  const src = ["", "src", "lib", "python", ...ctx.editable].filter((d) => !d || existsSync(join(after.root, d)) || existsSync(join(before.root, d))).map((d) => (d ? `${root}/${d}` : root));
  const bins = [".venv/bin", "venv/bin", "node_modules/.bin"].filter((d) => existsSync(join(ctx.repo, d))).map((d) => `${root}/${d}`);
  const { PATH: ownPath, ...own } = ctx.config.env;
  const path = (process.env.PATH ?? "").split(":").filter((d) => isAbsolute(d) && (ctx.how === "none" || !under(d, home) || TOOLCHAINS.some((t) => under(d, join(home, t)))));
  return {
    PATH: [...(ownPath ? [at(ownPath)] : []), ...bins, ...path, "/usr/bin", "/bin"].join(":"),
    HOME, TMPDIR, LANG: "C.UTF-8", LC_ALL: "C.UTF-8", TZ: attempt % 2 ? "Asia/Kolkata" : "UTC", CI: "1", NO_COLOR: "1",
    PYTHONPATH: src.join(":"), PYTHONDONTWRITEBYTECODE: "1", PYTHONHASHSEED: String(attempt + 1), PYTHONWARNINGS: "ignore",
    NODE_NO_WARNINGS: "1", OPENSSL_CONF: "/dev/null",
    GOCACHE: `${cache}/go`, GOPATH: `${cache}/gopath`, GOMODCACHE: process.env.GOMODCACHE ?? join(process.env.GOPATH ?? join(home, "go"), "pkg/mod"), GOPROXY: "off", GOTOOLCHAIN: "local", GOFLAGS: "-buildvcs=false", GOSUMDB: "off",
    CARGO_TARGET_DIR: [after, before].some((s) => s.deps.some((d) => d.cache && d.path === "target")) ? `${root}/target` : `${cache}/target`, CARGO_HOME: process.env.CARGO_HOME ?? join(home, ".cargo"), RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(home, ".rustup"), CARGO_NET_OFFLINE: "true",
    ...Object.fromEntries(Object.entries(own).map(([k, v]) => [k, at(v)])),
  };
}
const under = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith("/") ? dir : `${dir}/`);

/** The folder a mount starts from, only while it is still where it was put. bwrap follows a link there with this
 *  account's rights, outside the sandbox. */
function still(p: string): string {
  let now = "";
  try { now = realpathSync(p); } catch {}
  if (now !== p) throw new Error(`${p} was moved or replaced by a link since this run began; nothing more was run`);
  return p;
}

const BWRAP: Places = { root: "/work", cache: "/cache", home: "/run/home", tmp: "/tmp" }, BWRAP_OUT = "/run/out";
type Lock = { from: string; to: string };
/** The command that runs one step inside whatever isolation this machine has. `dir` is this run's own folder. */
function isolate(ctx: Ctx, side: Side, step: Step, attempt: number, dir: string, lock?: Lock): { cmd: string; args: string[]; env: Record<string, string>; cwd: string } {
  const { root, cache, deps } = ctx.sides[side], { argv, cwd } = step;
  if (ctx.how === "wrapper") {
    const w = wrapper()!;
    // The wrapper decides where the checkout appears, so ${ROOT} is filled in from inside it.
    const { HOME: _, TMPDIR: __, PATH: path, GOCACHE: _g, GOPATH: _p, GOMODCACHE: _m, CARGO_TARGET_DIR: _t, CARGO_HOME: _c, RUSTUP_HOME: _r, ...env } = environment(ctx, { root: "${ROOT}", cache: "/tmp", home: "/tmp", tmp: "/tmp" }, attempt);
    const quote = (v: string) => `'${v.replaceAll("'", `'\\''`)}'`.replaceAll("${ROOT}", `'"$ROOT"'`);
    const own = path!.split(":").filter((p) => p.startsWith("${ROOT}")).join(":");
    const pairs = Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`);
    const nextPath = own ? `${quote(own)}:"\${PATH:-/usr/bin:/bin}"` : `"\${PATH:-/usr/bin:/bin}"`;
    // Preserve toolchain locations supplied by the wrapper/container (e.g. Docker rust/golang images) while scrubbing host secrets.
    const keep = ["GOCACHE", "GOPATH", "GOMODCACHE", "CARGO_TARGET_DIR", "CARGO_HOME", "RUSTUP_HOME"]
      .map((k) => `\${${k}:+"${k}=$${k}"}`)
      .join(" ");
    const script = [`ROOT=$PWD`, `cd ${quote(cwd)}`, `exec env -i HOME="\${HOME:-/tmp}" TMPDIR="\${TMPDIR:-/tmp}" PATH=${nextPath} ${keep} ${pairs.join(" ")} "$@"`].join("\n");
    return { cmd: w[0]!, args: [...w.slice(1), root, "--", "sh", "-c", script, "sh", ...argv], env: process.env as Record<string, string>, cwd: root };
  }
  if (ctx.how === "bwrap") {
    const built = step.builds ? "--bind" : "--ro-bind";
    const args = [
      ...SYSTEM.flatMap((p) => { const st = lstatSync(p, { throwIfNoEntry: false }); return !st ? [] : st.isSymbolicLink() && !p.startsWith("/etc/") ? ["--symlink", readlinkSync(p), p] : ["--ro-bind", p, p]; }),
      ...ctx.tools.flatMap((t) => ["--ro-bind", still(t.from), t.to]),
      "--proc", "/proc", "--dev", "/dev", "--tmpfs", BWRAP.tmp, "--tmpfs", BWRAP.home,
      "--ro-bind", still(root), BWRAP.root,
      ...deps.flatMap((d) => [d.cache ? built : "--ro-bind", still(d.from), `${BWRAP.root}/${d.path}`]),
      ...(lock ? ["--bind", still(lock.from), `${BWRAP.root}/${relative(root, lock.to)}`] : []),
      built, still(cache), BWRAP.cache, built, still(join(dir, "out")), BWRAP_OUT,
      "--chdir", join(BWRAP.root, cwd), "--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL", "--hostname", "sandbox", "--clearenv",
      ...Object.entries(environment(ctx, BWRAP, attempt)).flatMap(([k, v]) => ["--setenv", k, v]),
      ...ctx.limits, ...argv,
    ];
    return { cmd: "bwrap", args, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" }, cwd: "/" };
  }
  const env = environment(ctx, { root, cache, home: join(dir, "home"), tmp: join(dir, "tmp") }, attempt);
  if (ctx.how === "sandbox-exec") {
    const str = (p: string) => JSON.stringify(p);
    const real = (p: string) => (existsSync(p) ? [...new Set([p, realpathSync(p)])] : []);
    const all = (paths: string[]) => [...new Set(paths)].map((p) => `(subpath ${str(p)})`).join(" ");
    const writable = [join(dir, "home"), join(dir, "tmp"), ...(step.builds ? [join(dir, "out"), cache, ...deps.filter((d) => d.cache).map((d) => d.from)] : [])];
    const brewAllow = [
      ...["/opt/homebrew", "/usr/local"].flatMap((base) =>
        ["bin", "lib", "opt", "Cellar", "Frameworks", "include", "share", "Caskroom"].flatMap((sub) => real(join(base, sub))),
      ),
      ...["/usr/local/go", "/opt/local", "/nix/store"].flatMap(real),
    ];
    const sysAllow = [
      "/usr/bin", "/usr/lib", "/usr/libexec", "/usr/include", "/usr/share",
      "/bin", "/sbin", "/System", "/dev",
      "/Library/Developer", "/Library/Frameworks", "/Library/Apple", "/Library/Ruby",
      "/Applications/Xcode.app",
      "/private/var/select", "/private/var/db/timezone", "/private/var/db/dyld",
      "/etc/localtime", "/etc/ssl", "/private/etc/paths", "/private/etc/paths.d",
    ].flatMap(real);
    const literalAllow = ["/Library/Preferences/com.apple.dt.Xcode.plist"].flatMap(real).map((p) => `(literal ${str(p)})`).join(" ");
    const readable = [
      ...real(ctx.tmp),
      ...ctx.tools.flatMap((t) => [...real(t.from), ...real(t.to)]),
      ...deps.flatMap((d) => real(d.from)),
      ...sysAllow,
      ...brewAllow,
    ];
    const profile = [
      "(version 1)",
      "(allow default)",
      "(deny network*)",
      "(deny signal)",
      "(allow signal (target same-sandbox))",
      // Other programs and the system's services start things outside the sandbox when asked (open, osascript, the
      // keychain). Looking up user names is the one service command-line programs need.
      "(deny mach-lookup)",
      '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
      "(deny file-read*)",
      "(allow file-read-metadata)",
      '(allow file-read-data (literal "/"))',
      `(allow file-read* ${all(readable)} ${literalAllow})`,
      `(deny file-read* ${all([...real("/opt/homebrew/etc"), ...real("/usr/local/etc"), ...real("/opt/local/etc")])})`,
      "(deny file-write*)",
      `(allow file-write* ${all(writable)} ${lock ? `(literal ${str(lock.to)})` : ""} (literal "/dev/null") (literal "/dev/tty") (literal "/dev/stdout") (literal "/dev/stderr"))`,
    ].join("\n");
    return { cmd: "sandbox-exec", args: ["-p", profile, ...argv], env, cwd: join(root, cwd) };
  }
  return { cmd: argv[0]!, args: argv.slice(1), env, cwd: join(root, cwd) };
}

/** A new folder for one run: its home, its temporary files and what its build step hands to the next. */
function runFolder(ctx: Ctx): string {
  const dir = join(ctx.tmp, `run-${++ctx.runs}`);
  for (const d of ["home", "tmp", "out"]) mkdirSync(join(dir, d), { recursive: true });
  return dir;
}

/** Checks a sandbox we didn't build instead of trusting it: home must stay unreadable, probe env scrubbed, and network/signals blocked. */
function sealed(ctx: Ctx): boolean {
  const canary = `CC_SEAL_${process.pid}_${Date.now()}`;
  const pyProbe = ctx.how === "sandbox-exec"
    ? `import socket; s=socket.socket(); s.bind(('127.0.0.1',0)); print('NET')`
    : `import socket; s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.connect(('192.0.2.1',80)); print('NET')`;
  const netMac = process.platform === "darwin"
    ? `; if [ ! -r /proc/net/dev ]; then if command -v python3 >/dev/null; then python3 -c "${pyProbe}" 2>/dev/null || true; else echo NO-NET-CHECK; fi; fi`
    : "";
  const sigCheck = ctx.how === "sandbox-exec" ? `; kill -0 ${process.pid} 2>/dev/null && echo SIGNAL` : "";
  const seen = `ls -A '${homedir().replaceAll("'", "'\\''")}' 2>/dev/null | head -1; printf '%s' "\${CONCEPT_CARDS_SEAL_CANARY:-}"; [ -r /proc/net/dev ] && tail -n +3 /proc/net/dev | grep -v '^ *lo:' | head -1${netMac}${sigCheck}; echo SEALED-CHECK`;
  const i = isolate(ctx, "after", { argv: ["sh", "-c", seen], ms: 0, cwd: "." }, 0, runFolder(ctx));
  const env = ctx.how === "wrapper" ? { ...i.env, CONCEPT_CARDS_SEAL_CANARY: canary } : i.env;
  const r = spawnSync(i.cmd, i.args, { env, cwd: i.cwd, encoding: "utf8", timeout: 20_000 });
  return r.stdout?.trim() === "SEALED-CHECK";
}

/** Without a sandbox, a process that left the probe's group is found by the home folder only this run had. Linux only. */
function endStrays(dir: string) {
  for (const pid of existsSync("/proc/self/environ") ? readdirSync("/proc").filter((p) => /^\d+$/.test(p)) : [])
    try { if (readFileSync(`/proc/${pid}/environ`, "utf8").includes(`HOME=${dir}/`)) process.kill(Number(pid), "SIGKILL"); } catch {}
}

/** cargo needs a Cargo.lock it can write: a library often leaves its own out of git, and an old one may need a new line.
 *  It gets a copy, starting from the commit's, else the user's own ignored one, which fits the crates already on disk. */
function lockFile(ctx: Ctx, root: string, crate: string, dir: string): Lock | undefined {
  const file = (p: string) => (lstatSync(p, { throwIfNoEntry: false })?.isFile() ? readFileSync(p, "utf8") : null);
  let at = crate;
  while (at !== "." && !/^\s*\[workspace\b/m.test(file(join(root, at, "Cargo.toml")) ?? "")) at = dirname(at);
  if (!/^\s*\[workspace\b/m.test(file(join(root, at, "Cargo.toml")) ?? "")) at = crate;
  const to = join(root, at, "Cargo.lock"), from = join(dir, "Cargo.lock");
  const there = lstatSync(to, { throwIfNoEntry: false });
  if (there && !there.isFile()) return undefined;
  if (!there) writeFileSync(to, file(join(ctx.repo, at, "Cargo.lock")) ?? "", { flag: "wx" });
  writeFileSync(from, readFileSync(to));
  return { from, to };
}
type Raw = { code: number | null; out: string; err: string; timedOut: boolean; ms: number };
function exec(i: ReturnType<typeof isolate>, ms: number, live: Set<number>, input?: string): Promise<Raw> {
  return new Promise((resolve) => {
    const start = performance.now();
    // Its own process group, so a timeout also ends whatever the probe started.
    const child = spawn(i.cmd, i.args, { cwd: i.cwd, env: i.env, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], detached: true }), stdout = child.stdout!, stderr = child.stderr!;
    let out = "", err = "", ended = false, grace: NodeJS.Timeout | undefined;
    if (child.pid) live.add(child.pid);
    // Never waits for the pipes to close: a process the probe left in a session of its own can hold them open for good.
    const end = (code: number | null, extra = "", timedOut = false) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer); clearTimeout(grace);
      if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch {} live.delete(child.pid); }
      stdout.destroy(); stderr.destroy();
      resolve({ code, out, err: err + extra, timedOut, ms: Math.round(performance.now() - start) });
    };
    const timer = setTimeout(() => end(null, "", true), ms);
    stdout.setEncoding("utf8").on("data", (d: string) => { out += d; if (out.length > OUTPUT_CAP) { out = out.slice(0, OUTPUT_CAP); end(null); } });
    stderr.setEncoding("utf8").on("data", (d: string) => { err = (err + d).slice(-OUTPUT_CAP); }); // the end says what went wrong
    child.stdin?.on("error", () => {}).end(input);
    child.on("error", (e) => end(null, e.message));
    child.on("close", (code) => end(code));
    child.on("exit", (code) => { grace = setTimeout(() => end(code), 1000); });
  });
}

/** Runs a command of the user's own, not in the sandbox: in an empty folder, so it can't pick up a project's instructions from where it runs. */
export async function command(cmd: string[], input: string, ms: number, parent = realpathSync(tmpdir()), live = new Set<number>()): Promise<Raw> {
  const cwd = mkdtempSync(join(parent, `${PREFIX}${process.pid}-model-`));
  try { return await exec({ cmd: cmd[0]!, args: cmd.slice(1), env: process.env as Record<string, string>, cwd }, ms, live, input); } finally { discard(cwd); }
}

export const ANSWER_MAX = 400;
async function runProbe(ctx: Ctx, p: Probe, side: Side, attempt: number, live: Set<number>): Promise<RunResult> {
  const { root } = ctx.sides[side], file = join(root, p.path);
  // Where a run can write to the checkout, the next one gets a new checkout.
  if (ctx.runs && (ctx.how === "none" || ctx.how === "wrapper")) ctx.sides[side].fill();
  // Only its own side: the other one may be running this same probe now.
  const wrong = probeProblem(p, ctx, [side]);
  if (wrong) return { side, ok: false, output: "", error: wrong, ms: 0, reason: "probe-failed" };
  const dir = runFolder(ctx);
  const made: string[] = [];
  for (let d = dirname(p.path); d !== "." && !existsSync(join(root, d)); d = dirname(d)) made.push(join(root, d));
  mkdirSync(dirname(file), { recursive: true });
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
  try { writeSync(fd, p.source); } finally { closeSync(fd); }
  let raw!: Raw, ms = 0;
  // A published crate can switch off finding tests by itself; the throwaway copy's manifest then names the probe.
  const crate = p.runner === "cargo-test" ? above(root, dirname(p.path), "Cargo.toml") : null;
  const manifest = crate === null ? null : join(root, crate, "Cargo.toml");
  const original = manifest && lstatSync(manifest, { throwIfNoEntry: false })?.isFile() ? readFileSync(manifest, "utf8") : null;
  try {
    if (original !== null && /^autotests\s*=\s*false/m.test(original)) writeFileSync(manifest!, `${original}\n[[test]]\nname = "${basename(p.path, ".rs")}"\npath = "tests/${basename(p.path)}"\n`);
    const lock = crate === null || ctx.how === "wrapper" ? undefined : lockFile(ctx, root, crate, dir);
    if (crate !== null) writeFileSync(join(dir, "out", "keep"), KEEP);
    for (const step of steps(p, root, ctx.how === "bwrap" ? BWRAP_OUT : join(dir, "out"), ctx.how === "wrapper")) {
      raw = await exec(isolate(ctx, side, step, attempt, dir, step.builds && lock), Math.max(1, Math.min(step.ms, ctx.left())), live);
      ms += raw.ms;
      if (raw.code !== 0) break;
    }
  } finally {
    if (original !== null) writeFileSync(manifest!, original);
    rmSync(file, { force: true });
    for (const d of made) discard(d);
    if (ctx.how === "none") endStrays(dir);
    discard(dir);
  }
  const r = { ...read(raw, side, [root, ctx.tmp, ctx.repo]), ms };
  const no = r.ok ? doubt(p.runner, p.source, r.output, raw.err, ours(ctx, side, p, raw.err)) : null;
  return no === null ? r : { ...r, ok: false, output: "", reason: "probe-failed", error: `"${r.output}" is not an answer: ${no}` };
}

/** Which of the files in a trace are the repo's own code: not its tests, not its dependencies. */
function ours(ctx: Ctx, side: Side, p: Probe, err: string): Files {
  const { root, deps } = ctx.sides[side];
  const crate = p.runner === "cargo-test" ? above(root, dirname(p.path), "Cargo.toml") : ".";
  // A wrapper puts the checkout where it likes, so the probe's own file in the trace says where that was.
  const at = err.indexOf(`/${p.path}`), roots = [ctx.how === "bwrap" ? BWRAP.root : root, root, ...(ctx.how === "wrapper" && at > 0 ? [/[^\s"'(]*$/.exec(err.slice(0, at))![0].replace(/^file:\/\//, "")] : [])].filter(Boolean);
  return { probe: p.path, own: (path) => {
    const inside = roots.find((r) => path.startsWith(`${r}/`));
    if (isAbsolute(path) && !inside) return null;
    const rels = inside ? [path.slice(inside.length + 1)] : [normalize(join(crate, path)), normalize(path)];
    if (rels.includes(p.path)) return p.path;
    return rels.find((r) => !r.startsWith("..") && !isTest(r) && !/(^|\/)node_modules\//.test(r) && !deps.some((d) => under(r, d.path)) && lstatSync(join(root, r), { throwIfNoEntry: false })?.isFile()) ?? null;
  } };
}

/** Finds the one CHECK line. Anything else is no answer, with the end of the error so a person or model can fix the probe. */
export function read(raw: Raw, side: Side, roots: string[]): RunResult {
  const base = { side, ms: raw.ms, output: "" };
  const fail = (reason: RunResult["reason"], error: string): RunResult => ({ ...base, ok: false, reason, error: error.slice(-2000) });
  if (raw.timedOut) return fail("timeout", `stopped after ${Math.round(raw.ms / 1000)}s`);
  const answers = raw.out.split("\n").flatMap((l) => { const m = /^\s*CHECK:(.*)$/.exec(l.replace(/\r$/, "")); return m ? [m[1]!.trim()] : []; });
  if (raw.code !== 0) return fail("probe-failed", `${raw.err.trim() || raw.out.trim() || "no output"}\n(exit ${raw.code ?? "by signal"})`);
  if (answers.length !== 1 || !answers[0]) return fail("no-answer", answers.length > 1 ? `printed ${answers.length} CHECK: lines, not one` : "printed no CHECK: line");
  const output = answers[0];
  if (output.length > ANSWER_MAX) return { ...fail("too-long", `the answer is ${output.length} characters; at most ${ANSWER_MAX}`), output: output.slice(0, 2000) };
  if (roots.some((r) => output.includes(r)) || /\b0x[0-9a-f]{8,}\b/.test(output) || /(^|[\s"'(])\/(work|cache|tmp|run\/home|run\/out)\//.test(output)) return { ...fail("machine-specific", "the answer names a path or address on this machine"), output };
  return { ...base, ok: true, output };
}

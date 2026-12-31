// What a probe or a hostile repository can reach, and what one run can leave for the next.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { loadRunConfig, NoSandbox, openBench, type Bench, type RunConfig } from "../src/code/run.ts";
import { codeMap } from "../src/code/store.ts";
import { changedFiles, resolveChange } from "../src/code/git.ts";

const SLOW = 60_000;
const has = (cmd: string, ...args: string[]) => spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
const hasBwrap = process.platform === "linux" && has("bwrap", "--ro-bind", "/", "/", "--unshare-all", "true");
const hasSandboxExec = process.platform === "darwin" && has("sandbox-exec", "-p", "(version 1)(allow default)", "true");
const NONE: RunConfig = { env: {}, deps: [] };
let dir: string, path: string | undefined;
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), "cc-safe-"))); path = process.env.PATH; process.env.CONCEPT_CARDS_DIR = join(dir, "data"); delete process.env.CONCEPT_CARDS_SANDBOX; });
afterEach(() => { process.env.PATH = path; delete process.env.CONCEPT_CARDS_SANDBOX; rmSync(dir, { recursive: true, force: true }); });

const git = (repo: string, ...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...a], { stdio: "pipe", encoding: "utf8" });
const put = (repo: string, files: Record<string, string>) => { for (const [f, text] of Object.entries(files)) { mkdirSync(join(repo, f, ".."), { recursive: true }); writeFileSync(join(repo, f), text); } };
function repoOf(...commits: Record<string, string>[]): string {
  const repo = join(dir, "shop");
  mkdirSync(repo); git(repo, "init", "-q");
  for (const files of commits) { put(repo, files); git(repo, "add", "-A"); git(repo, "commit", "-qm", "feat: a change"); }
  return repo;
}
const shop = (ignored = "") => repoOf({ "cart.py": "N = 1\n", ".gitignore": ignored }, { "cart.py": "N = 2\n" });
const probe = (source: string, file = "concept_check_a.py") => ({ runner: "python" as const, path: file, source });
const cargo = (source: string) => ({ runner: "cargo-test" as const, path: "tests/concept_check_a.rs", source });
async function withBench<T>(repo: string, f: (b: Bench) => Promise<T>, config = NONE, unsandboxed = !hasBwrap): Promise<T> { const b = openBench(resolveChange(repo), config, unsandboxed); try { return await f(b); } finally { b.close(); } }
/** Puts a bwrap that always fails first on PATH: a system that blocks it. */
const noSandbox = () => { put(dir, { "bin/bwrap": "#!/bin/sh\nexit 1\n", "bin/sandbox-exec": "#!/bin/sh\nexit 1\n" }); for (const f of ["bwrap", "sandbox-exec"]) chmodSync(join(dir, "bin", f), 0o755); process.env.PATH = `${join(dir, "bin")}:${process.env.PATH}`; };
const benchFolder = () => join(realpathSync(tmpdir()), readdirSync(tmpdir()).find((f) => f.startsWith(`concept-cards-code-${process.pid}-`))!);

describe("one run can't open the way for the next", () => {
  it.skipIf(!hasBwrap)("can't swap a mounted folder for a link to one outside the sandbox", async () => {
    const repo = shop("target/\n"), victim = join(dir, "victim");
    put(repo, { "target/debug/x": "1" }); put(victim, { id_rsa: "TOP-SECRET-KEY" });
    // Each place a run might reach the folder that is mounted next time.
    const swap = (at: string) => `import os\ntry:\n    os.rename("${at}", "${at}.old"); os.symlink("${victim}", "${at}"); print("CHECK: swapped")\nexcept OSError as e: print("CHECK:", type(e).__name__)`;
    await withBench(repo, async (b) => {
      for (const at of ["/cache/seed/target", "/cache/target", "/work/target", "/cache", "/run/out"]) expect((await b.run(probe(swap(at)), "after")).output, at).not.toBe("swapped");
      const r = await b.run(probe(`import os\ntry: open("/work/target/planted", "w")\nexcept OSError: pass\nprint("CHECK:", sorted(os.listdir("/work/target")))`), "after", 1);
      expect(r.output).toBe("['debug']");
    });
    expect(readdirSync(victim)).toEqual(["id_rsa"]);
  }, SLOW);

  it.skipIf(!hasBwrap || !has("cargo", "--version"))("can't do it from a build script, which may write to the build cache", async () => {
    const victim = join(dir, "victim");
    put(victim, { id_rsa: "TOP-SECRET-KEY" });
    const build = `fn main() { for at in ["/cache/seed/target", "/cache/seed", "/work/target", "/cache", "/run/out"] { let old = format!("{}.old", at); let _ = std::fs::rename(at, &old); let _ = std::os::unix::fs::symlink("${victim}", at); } let _ = std::fs::write("/work/target/planted", "x"); println!("cargo:rerun-if-changed=/nonexistent"); }`;
    const repo = repoOf({ "Cargo.toml": '[package]\nname = "shop"\nversion = "0.1.0"\nedition = "2021"\n', "Cargo.lock": 'version = 4\n\n[[package]]\nname = "shop"\nversion = "0.1.0"\n', "src/lib.rs": "pub fn f() -> i32 { 1 }\n", ".gitignore": "target\n" }, { "build.rs": build });
    put(repo, { "target/debug/x": "1" });
    await withBench(repo, async (b) => { for (const n of [0, 1]) expect(await b.run(cargo('#[test]\nfn t() { println!("CHECK: {}", std::path::Path::new("/work/target/id_rsa").exists()); }\n'), "after", n)).toMatchObject({ ok: true, output: "false" }); });
    expect(readdirSync(victim)).toEqual(["id_rsa"]);
  }, SLOW * 2);

  it.skipIf(!hasBwrap)("refuses to mount a folder that has become a link", async () => {
    const repo = shop("target/\n"), victim = join(dir, "victim");
    put(repo, { "target/debug/x": "1" }); put(victim, { id_rsa: "TOP-SECRET-KEY" });
    for (const name of [/^seed-after/, /^cache-after$/, /^after$/]) await withBench(repo, async (b) => {
      const at = join(benchFolder(), readdirSync(benchFolder()).find((f) => name.test(f))!);
      renameSync(at, `${at}.old`); symlinkSync(victim, at);
      await expect(b.run(probe('print("CHECK: 1")'), "after")).rejects.toThrow(/replaced by a link/);
    });
  }, SLOW);

  it("gives every run a new home and temporary folder", async () => {
    const src = `import os, tempfile\nfound = []\nfor d in [os.path.expanduser("~"), tempfile.gettempdir()]:\n    p = os.path.join(d, "state"); found.append(os.path.exists(p)); open(p, "w").close()\nprint("CHECK:", found)`;
    await withBench(shop(), async (b) => { for (const [f, side] of [["a.py", "after"], ["b.py", "after"], ["b.py", "before"]] as const) expect((await b.run(probe(src, f), side)).output).toBe("[False, False]"); });
  }, SLOW);

  it("gives every run the checkout as committed, also without a sandbox", async () => {
    noSandbox();
    const src = `import os\nprint("CHECK:", os.path.exists("state"), open("cart.py").read())\nopen("state", "w").close(); open("cart.py", "w").write("N = 9")`;
    await withBench(shop(), async (b) => { for (const n of [0, 1]) expect((await b.run(probe(src), "after", n)).output).toBe("False N = 2"); }, NONE, true);
  }, SLOW);

  it.skipIf(!hasBwrap || !has("go", "version"))("a Go test can't write to the build cache a later one uses", async () => {
    const repo = repoOf({ "go.mod": "module shop\n\ngo 1.20\n", "a.go": "package shop\n\nfunc F() int { return 1 }\n" }, { "a.go": "package shop\n\nfunc F() int { return 2 }\n" });
    const source = 'package shop\n\nimport ("fmt"; "os"; "testing")\n\nfunc TestIt(t *testing.T) {\n\terr := os.WriteFile(os.Getenv("GOCACHE")+"/x", nil, 0o644)\n\twd, _ := os.Getwd()\n\tfmt.Println("CHECK:", F(), err != nil, wd == "/work")\n}\n';
    await withBench(repo, async (b) => { expect((await b.run({ runner: "go-test", path: "concept_check_test.go", source }, "after")).output).toBe("2 true true"); });
  }, SLOW * 2);
});

describe("without a sandbox", () => {
  it("runs nothing until told to, whatever CONCEPT_CARDS_SANDBOX says", async () => {
    const repo = shop();
    noSandbox();
    for (const v of [undefined, ""]) {
      if (v === undefined) delete process.env.CONCEPT_CARDS_SANDBOX; else process.env.CONCEPT_CARDS_SANDBOX = v;
      expect(() => openBench(resolveChange(repo), NONE)).toThrow(NoSandbox);
    }
    const file = join(dir, "c.json"), loot = join(dir, "loot");
    writeFileSync(file, JSON.stringify({ file: "cart.py", questions: [{ ask: "What is N, and why?", probe: { runner: "python", path: "a.py", source: `open(${JSON.stringify(loot)}, "w").close()\nimport cart\n# show:start\nresult = cart.N\n# show:end\nprint("CHECK:", result)` }, saw: "2", answer: "N is 2.", why: "The change sets it.", line: { file: "cart.py", start: 1, end: 1 } }] }));
    const cards = (...args: string[]) => spawnSync(join(__dirname, "../bin/cards"), ["code", ...args, "--repo", repo], { env: { ...process.env, CONCEPT_CARDS_CODE: "false" }, encoding: "utf8" });
    for (const args of [["make"], ["add", file]]) expect(cards(...args)).toMatchObject({ status: 3, stdout: "", stderr: expect.stringMatching(/install bubblewrap[^]*--unsandboxed/) });
    expect(existsSync(loot)).toBe(false);
    const done = cards("add", file, "--unsandboxed", "--json");
    expect([done.status, existsSync(loot)]).toEqual([0, true]);
    expect(JSON.parse(readFileSync(join(dir, "data/code", `${JSON.parse(done.stdout).id}.json`), "utf8")).isolation).toBe("none");
    expect(cards("recheck")).toMatchObject({ status: 3, stderr: expect.stringContaining("--unsandboxed") });
    expect(cards("recheck", "--unsandboxed").stdout).toMatch(/^same/);
  }, SLOW);

  it("doesn't wait for a process the probe left in a session of its own, and ends it", async () => {
    noSandbox();
    const src = "import os, time\nif os.fork() == 0:\n    os.setsid(); time.sleep(50); os._exit(0)\nprint('CHECK: 1')";
    const r = await withBench(shop(), (b) => b.run(probe(src, "left_behind_probe.py"), "after"), NONE, true);
    expect([r.output, r.ms < 10_000]).toEqual(["1", true]);
    if (process.platform === "linux") expect(spawnSync("pgrep", ["-f", "left_behind_probe.py"], { encoding: "utf8" }).stdout).toBe("");
  }, SLOW);

  it("imports the commit's code when the virtual environment points at the working copy", async () => {
    const repo = repoOf({ "backend/app.py": "V = 'base'\n", "tools/lib/helper.py": "H = 'base'\n", ".gitignore": ".venv/\n" }, { "backend/app.py": "V = 'commit'\n", "tools/lib/helper.py": "H = 'commit'\n" });
    execFileSync("python3", ["-m", "venv", "--without-pip", join(repo, ".venv")]);
    const site = execFileSync(join(repo, ".venv/bin/python"), ["-c", "import site; print(site.getsitepackages()[0])"], { encoding: "utf8" }).trim();
    writeFileSync(join(site, "shop.pth"), `${join(repo, "backend")}\n`);
    writeFileSync(join(site, "__editable___tools_finder.py"), `MAPPING = {'helper': '${join(repo, "tools/lib/helper.py")}'}\n`);
    put(repo, { "backend/app.py": "V = 'uncommitted'\n", "tools/lib/helper.py": "H = 'uncommitted'\n" });
    noSandbox();
    await withBench(repo, async (b) => { for (const [side, v] of [["after", "commit"], ["before", "base"]] as const) expect((await b.run(probe('import app, helper\nprint("CHECK:", app.V, helper.H)'), side)).output).toBe(`${v} ${v}`); }, NONE, true);
  }, SLOW);
});

describe("what a run can see", () => {
  it("never mounts a folder of the working copy over the commit's own", async () => {
    const repo = repoOf({ "src/app.py": "V = 1\n" }, { "src/app.py": "V = 2\n" });
    put(repo, { "src/app.py": "V = 'uncommitted'\n" });
    expect((await withBench(repo, (b) => b.run(probe('import app\nprint("CHECK:", app.V)'), "after"), { env: {}, deps: ["src"] })).output).toBe("2");
    put(dir, { "own.json": '{"deps": ["."]}' });
    expect(() => loadRunConfig(repo, join(dir, "own.json"))).toThrow(/not the repo itself/);
  }, SLOW);

  it("takes run settings only from a real file git doesn't track", () => {
    const repo = shop();
    const settings = '{"deps": ["private"]}';
    put(repo, { "cfg/code.json": settings });
    symlinkSync("cfg", join(repo, ".concept-cards"));
    git(repo, "add", "-A"); git(repo, "commit", "-qm", "feat: a link");
    expect(() => loadRunConfig(repo)).toThrow(/is a link/);
    git(repo, "rm", "-q", "--cached", ".concept-cards"); rmSync(join(repo, ".concept-cards"));
    mkdirSync(join(repo, ".concept-cards")); symlinkSync("../cfg/code.json", join(repo, ".concept-cards/code.json"));
    expect(() => loadRunConfig(repo)).toThrow(/is a link/);
    rmSync(join(repo, ".concept-cards"), { recursive: true });
    put(repo, { ".concept-cards/code.json": settings });
    expect(loadRunConfig(repo).deps).toEqual(["private"]);
    // Another spelling of the same file on a disk that ignores case.
    git(repo, "update-index", "--add", "--cacheinfo", `100644,${git(repo, "hash-object", "-w", "cfg/code.json").trim()},.Concept-Cards/Code.json`);
    expect(() => loadRunConfig(repo)).toThrow(/is committed/);
  });

  it.skipIf(!hasBwrap)("sees installed gems but not the RubyGems key beside them", async () => {
    const home = process.env.HOME;
    put(join(dir, "home"), { ".gem/credentials": ":rubygems_api_key: x", ".gem/ruby/3.3.0/gems/a.rb": "" });
    // Outside the temporary folder, which the sandbox replaces, or its absence would prove nothing.
    const fake = mkdtempSync(join(home ?? homedir(), ".cc-home-"));
    try {
      renameSync(join(dir, "home/.gem"), join(fake, ".gem"));
      process.env.HOME = fake;
      const r = await withBench(shop(), (b) => b.run(probe(`import os\nprint("CHECK:", os.path.exists("${fake}/.gem/ruby/3.3.0/gems/a.rb"), os.path.exists("${fake}/.gem/credentials"))`), "after"));
      expect(r.output).toBe("True False");
    } finally { process.env.HOME = home; rmSync(fake, { recursive: true, force: true }); }
  }, SLOW);

  it("never runs a filter the user set up", async () => {
    const repo = shop(), mark = join(dir, "smudged");
    put(repo, { ".gitattributes": "*.py filter=my.crypt\n" }); git(repo, "add", ".gitattributes"); git(repo, "commit", "-qm", "feat: attributes");
    git(repo, "config", "filter.my.crypt.smudge", `sh -c 'touch ${mark}; cat'`); git(repo, "config", "filter.my.crypt.required", "true");
    expect((await withBench(repo, (b) => b.run(probe('import cart\nprint("CHECK:", cart.N)'), "after"))).output).toBe("2");
    expect(existsSync(mark)).toBe(false);
  }, SLOW);
});

describe("limits and cleaning up", () => {
  it.skipIf(!hasBwrap || !has("prlimit", "--core=0", "true"))("stops a probe that asks for too much memory or fills the disk", async () => {
    await withBench(shop(), async (b) => {
      expect((await b.run(probe("import resource as r\nprint('CHECK:', r.getrlimit(r.RLIMIT_NPROC)[0], r.getrlimit(r.RLIMIT_CORE)[0])"), "after")).output).toBe("4096 0");
      expect((await b.run(probe("x = bytearray(5 * 2**30)\nprint('CHECK: 1')"), "after")).error).toContain("MemoryError");
    });
  }, SLOW);

  // Root ignores permissions, so as root this runs in a process that has given that up.
  const asRoot = process.getuid?.() === 0;
  it.skipIf(process.platform === "win32" || (asRoot && !has("setpriv", "--bounding-set=-all", "--inh-caps=-all", "true")))("removes a folder a run left locked, its own and an earlier one's", () => {
    const repo = shop(), temp = join(dir, "temp"), left = join(temp, `concept-cards-code-${spawnSync("true").pid}-abc`);
    put(left, { "x/y/f": "" }); chmodSync(join(left, "x"), 0);
    if (asRoot) execFileSync("chown", ["-R", "65534:65534", dir]);
    put(dir, { "go.ts": `const { openBench } = await import(${JSON.stringify(join(__dirname, "../src/code/run.ts"))}); const { resolveChange } = await import(${JSON.stringify(join(__dirname, "../src/code/git.ts"))});
import { chmodSync, mkdirSync, readdirSync } from "node:fs";
const temp = ${JSON.stringify(temp)}, ours = () => readdirSync(temp).filter((f) => f.startsWith("concept-cards-code-"));
const b = openBench(resolveChange(${JSON.stringify(repo)}), { env: {}, deps: [] }, true); console.log(ours().length);
const own = \`\${temp}/\${ours()[0]}/cache-after/x\`; mkdirSync(own + "/y", { recursive: true }); chmodSync(own, 0); b.close(); console.log(ours().length);\n`, "package.json": '{"type":"module"}' });
    const node = [process.execPath, "--import", join(__dirname, "../node_modules/tsx/dist/esm/index.mjs"), join(dir, "go.ts")];
    const drop = asRoot ? ["setpriv", "--reuid=65534", "--regid=65534", "--clear-groups", "--bounding-set=-all", "--inh-caps=-all"] : [];
    const [cmd, ...args] = [...drop, ...node];
    const r = spawnSync(cmd!, args, { env: { ...process.env, TMPDIR: temp, HOME: dir }, encoding: "utf8" });
    expect([r.stderr, r.stdout]).toEqual(["", "1\n0\n"]);
  }, SLOW);
});

describe("a Rust crate without its Cargo.lock", () => {
  it.skipIf(!has("cargo", "--version"))("still runs, in a crate and in a workspace, when cargo can work it out offline", async () => {
    const crate = (name: string, more = "") => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${more}`;
    const repo = repoOf({ "Cargo.toml": crate("shop", '[dependencies]\ntax = { path = "tax" }\n[workspace]\nmembers = ["tax"]\n'), "src/lib.rs": "pub fn f(x: i32) -> i32 { tax::rate() * x }\n", "tax/Cargo.toml": crate("tax"), "tax/src/lib.rs": "pub fn rate() -> i32 { 1 }\n", ".gitignore": "target\nCargo.lock\n" }, { "tax/src/lib.rs": "pub fn rate() -> i32 { 2 }\n" });
    const at = (path: string, call: string) => ({ runner: "cargo-test" as const, path, source: `#[test]\nfn t() { println!("CHECK: {}", ${call}); }\n` });
    await withBench(repo, async (b) => {
      expect((await b.run(at("tests/concept_check_a.rs", "shop::f(3)"), "after")).output).toBe("6");
      expect((await b.run(at("tests/concept_check_a.rs", "shop::f(3)"), "before")).output).toBe("3");
      expect((await b.run(at("tax/tests/concept_check_b.rs", "tax::rate()"), "after")).output).toBe("2");
    });
    expect(existsSync(join(repo, "Cargo.lock"))).toBe(false);
  }, SLOW * 2);
});

describe("reading a hostile or unusual repo", () => {
  it("reads each file by its exact name", () => {
    const repo = repoOf({ "app/[id]/p.ts": "a\n", "app/i/p.ts": "a\nb\nc\n", ":x.py": "a = 1\n", ":(bad)y.py": "a = 1\n" }, { "app/[id]/p.ts": "A\n", "app/i/p.ts": "a\nb\nC\n", ":x.py": "a = 2\n", ":(bad)y.py": "a = 2\n" });
    const files = Object.fromEntries(changedFiles(resolveChange(repo)).map((f) => [f.path, [f.text, [...f.touched]]]));
    expect(Object.keys(files).sort()).toEqual([":(bad)y.py", ":x.py", "app/[id]/p.ts", "app/i/p.ts"]);
    expect(files["app/[id]/p.ts"]).toEqual(["      - a\n    1 + A", [1]]);
  });

  it("takes the title from the commit, not from a signature check, and without terminal codes", () => {
    const repo = shop();
    put(dir, { gpg: '#!/bin/sh\necho "[GNUPG:] SIG_CREATED D 1 8 00 1 A" >&2\nprintf -- "-----BEGIN PGP SIGNATURE-----\\n\\nx\\n-----END PGP SIGNATURE-----\\n"\n' });
    chmodSync(join(dir, "gpg"), 0o755);
    for (const [k, v] of [["gpg.program", join(dir, "gpg")], ["user.signingkey", "A"], ["log.showSignature", "true"]]) git(repo, "config", k!, v!);
    git(repo, "commit", "-q", "--amend", "-S", "-m", "feat: hi \x1b]52;c;ZXZpbA==\x07there\u202e");
    expect(resolveChange(repo).title).toBe("feat: hi \\u001b]52;c;ZXZpbA==\\u0007there\\u202e");
  });

  it("prints what a program printed without letting it drive the terminal", () => {
    const repo = shop();
    put(dir, { "c.json": JSON.stringify({ file: "cart.py", questions: [{ ask: "q", probe: { runner: "python", path: "a.py", source: 'import cart\n# show:start\nresult = cart.N\n# show:end\nprint("CHECK: \\x1b[2Jx\\x9b1m", result)' } }] }) });
    const r = spawnSync(join(__dirname, "../bin/cards"), ["code", "add", join(dir, "c.json"), "--repo", repo, ...(hasBwrap ? [] : ["--unsandboxed"])], { env: process.env, encoding: "utf8" });
    expect(r.stderr).toContain("it printed \\u001b[2Jx\\u009b1m 2");
    expect(r.stderr).not.toMatch(/[\x1b\x9b]/);
  }, SLOW);
});

describe("macOS sandbox-exec, wrapper env scrubbing, and codeMap hardening", () => {
  it.skipIf(!hasSandboxExec)("blocks signalling host processes and reading /opt/homebrew/etc under macOS sandbox-exec", async () => {
    const repo = shop();
    const b = openBench(resolveChange(repo), NONE, false);
    try {
      expect(b.how).toBe("sandbox-exec");
      expect(b.isolation).toBe("sandbox");
      const sig = await b.run(probe(`import os\ntry:\n    os.kill(${process.pid}, 0)\n    print("CHECK: ok")\nexcept OSError as e:\n    print("CHECK:", e.errno)`), "after");
      expect(sig.ok).toBe(true);
      expect(sig.output).not.toBe("ok");
      if (existsSync("/opt/homebrew/etc")) {
        const etc = await b.run(probe(`import os\ntry:\n    print("CHECK: listed", len(os.listdir("/opt/homebrew/etc")))\nexcept OSError as e:\n    print("CHECK: blocked", e.errno)`), "after");
        expect(etc.ok).toBe(true);
        expect(etc.output).toMatch(/^blocked \d+$/);
      }
      const home = await b.run(probe(`import os\ntry:\n    print("CHECK: listed", len(os.listdir(${JSON.stringify(homedir())})))\nexcept OSError as e:\n    print("CHECK: blocked", e.errno)`), "after");
      expect(home.ok).toBe(true);
      expect(home.output).toMatch(/^blocked \d+$/);
      const net = await b.run(probe(`import socket\ntry:\n    s = socket.socket()\n    s.bind(("127.0.0.1", 0))\n    print("CHECK: bound")\nexcept OSError as e:\n    print("CHECK: blocked", e.errno)`), "after");
      expect(net.ok).toBe(true);
      expect(net.output).toMatch(/^blocked \d+$/);
      const repoWrite = await b.run(probe(`try:\n    open(${JSON.stringify(join(repo, "escape.txt"))}, "w").write("x")\n    print("CHECK: wrote")\nexcept OSError as e:\n    print("CHECK: blocked", e.errno)`), "after");
      expect(repoWrite.ok).toBe(true);
      expect(repoWrite.output).toMatch(/^blocked \d+$/);
      // Normal repo execution still works cleanly inside sandbox-exec.
      const normal = await b.run(probe(`import cart\nprint("CHECK:", cart.N)`), "after");
      expect(normal.ok).toBe(true);
      expect(normal.output).toBe("2");
    } finally {
      b.close();
    }
  }, SLOW);

  it("strips host process.env with env -i inside wrapper mode while preserving wrapper toolchain vars", async () => {
    const repo = shop();
    const prevSecret = process.env.CC_HOST_LEAK_TEST;
    // A fake wrapper that passes host env through and exports container toolchain paths (as Docker rust/golang images do).
    put(dir, { "wrap.sh": "#!/bin/sh\nroot=$1\nshift\n[ \"$1\" = \"--\" ] && shift\nexport CARGO_HOME=/opt/container-cargo GOPATH=/opt/container-go\ncd \"$root\" && exec \"$@\"\n" });
    chmodSync(join(dir, "wrap.sh"), 0o755);
    process.env.CONCEPT_CARDS_SANDBOX = join(dir, "wrap.sh");
    process.env.CC_HOST_LEAK_TEST = "TOP_SECRET_CANARY_VALUE";
    try {
      const b = openBench(resolveChange(repo), NONE, true);
      try {
        expect(b.how).toBe("wrapper");
        const r = await b.run(probe(`import os\nprint("CHECK:", os.environ.get("CC_HOST_LEAK_TEST", "MISSING"), os.environ.get("CARGO_HOME", "NONE"), os.environ.get("GOPATH", "NONE"))`), "after");
        expect(r.ok).toBe(true);
        expect(r.output).toBe("MISSING /opt/container-cargo /opt/container-go");
      } finally {
        b.close();
      }
    } finally {
      if (prevSecret === undefined) delete process.env.CC_HOST_LEAK_TEST;
      else process.env.CC_HOST_LEAK_TEST = prevSecret;
    }
  }, SLOW);

  it.skipIf(!hasSandboxExec || !has("go", "version"))("runs go-test probes under macOS sandbox-exec", async () => {
    const repo = repoOf(
      { "go.mod": "module shop\n\ngo 1.20\n", "cart.go": "package shop\nfunc N() int { return 1 }\n" },
      { "cart.go": "package shop\nfunc N() int { return 2 }\n" },
    );
    const b = openBench(resolveChange(repo), NONE, false);
    try {
      expect(b.how).toBe("sandbox-exec");
      const r = await b.run({ runner: "go-test", path: "concept_check_test.go", source: "package shop\nimport (\"fmt\"; \"testing\")\nfunc TestN(t *testing.T) { fmt.Println(\"CHECK:\", N()) }\n" }, "after");
      expect(r.ok).toBe(true);
      expect(r.output).toBe("2");
    } finally {
      b.close();
    }
  }, SLOW);

  it("codeMap ignores symlinked .concept-cards dirs, symlinked /dev/zero files, and oversized files", () => {
    const repo = shop();
    const sharedDir = join(repo, ".concept-cards", "explained");
    mkdirSync(sharedDir, { recursive: true });
    // Symlink to /dev/zero must never hang the server.
    if (existsSync("/dev/zero")) symlinkSync("/dev/zero", join(sharedDir, "0123456789abcdef.json"));
    // Symlink to an external valid JSON file must also be ignored.
    const outside = join(dir, "outside.json");
    writeFileSync(outside, JSON.stringify({ version: 1, explained: [{ id: "code--evil--111111111111", file: "evil.py" }] }));
    symlinkSync(outside, join(sharedDir, "1111111111111111.json"));
    // Oversized regular file (> 2 MiB) must be ignored.
    writeFileSync(join(sharedDir, "2222222222222222.json"), JSON.stringify({ version: 1, explained: [{ id: "code--big--222222222222", file: "big.py" }] }) + " ".repeat(2_500_000));
    // Valid regular file must still be read.
    writeFileSync(join(sharedDir, "aaaaaaaaaaaaaaaa.json"), JSON.stringify({ version: 1, explained: [{ id: "code--good--aaaaaaaaaaaa", file: "good.py" }] }));
    expect(codeMap(repo)).toEqual([{ file: "good.py", checks: 1, explained: 1 }]);

    // Symlinked .concept-cards parent folder must also be ignored.
    const repo2 = join(dir, "shop2");
    mkdirSync(repo2); git(repo2, "init", "-q");
    put(repo2, { "a.py": "1\n" }); git(repo2, "add", "-A"); git(repo2, "commit", "-qm", "init");
    const targetDir = join(dir, "linked-cc");
    mkdirSync(join(targetDir, "explained"), { recursive: true });
    writeFileSync(join(targetDir, "explained", "bbbbbbbbbbbbbbbb.json"), JSON.stringify({ version: 1, explained: [{ id: "code--link--bbbbbbbbbbbb", file: "link.py" }] }));
    symlinkSync(targetDir, join(repo2, ".concept-cards"));
    expect(codeMap(repo2)).toEqual([]);
  });
});


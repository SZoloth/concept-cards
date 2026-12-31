// An error is an answer only when the changed code raised it. One of the probe's own, a wrong call, something this
// machine lacks and a process that died are not.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBench } from "../src/code/run.ts";
import { resolveChange } from "../src/code/git.ts";
import { doubt, errorsIn } from "../src/code/caught.ts";
import type { Probe } from "../src/code/types.ts";

const SLOW = 120_000;
const has = (cmd: string, ...args: string[]) => spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
const hasBwrap = process.platform === "linux" && has("bwrap", "--ro-bind", "/", "/", "--unshare-all", "true");
let dir: string;
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), "cc-caught-"))); delete process.env.CONCEPT_CARDS_SANDBOX; });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const git = (repo: string, ...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...a], { stdio: "pipe", encoding: "utf8" });
/** What each probe comes to on the changed code: its answer, or why it has none. */
async function outcomes(files: Record<string, string>, runner: Probe["runner"], path: string, probes: Record<string, string>): Promise<Record<string, string>> {
  const repo = join(dir, "shop");
  mkdirSync(repo); git(repo, "init", "-q"); git(repo, "commit", "-qm", "chore: start", "--allow-empty");
  for (const [f, text] of Object.entries(files)) { mkdirSync(join(repo, f, ".."), { recursive: true }); writeFileSync(join(repo, f), text); }
  git(repo, "add", "-A"); git(repo, "commit", "-qm", "feat: a change");
  const b = openBench(resolveChange(repo), { env: {}, deps: [] }, !hasBwrap), out: Record<string, string> = {};
  try { for (const [k, source] of Object.entries(probes)) { const r = await b.run({ runner, path, source }, "after"); out[k] = r.ok ? r.output : r.reason!; } } finally { b.close(); }
  return out;
}
/** The names of the probes that gave an answer, with it. The rest must have failed as probes. */
const answers = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "probe-failed"));

describe("an error a probe caught", () => {
  it("python", async () => {
    const files = { "cart.py": `import functools, os, sys, threading
def price(items, name):
    return items[name]
def logged(f):
    @functools.wraps(f)
    def wrap(*a, **k):
        return f(*a, **k)
    return wrap
@logged
@logged
def total(items):
    return len(items)
def shallow():
    return total([], 1)
def stop(n):
    sys.exit(n)
def die():
    os._exit(3)
def save():
    try:
        open("/work/out.txt", "w")
    except OSError as e:
        raise RuntimeError("could not save") from e
def load():
    import no_such_package
def convert():
    import subprocess
    subprocess.run(["no-such-tool-zz"])
def call(f):
    return f()
def chat():
    print("Traceback (most recent call last):\\n  File \\"/work/cart.py\\", line 1, in x\\nKeyError: 1", file=sys.stderr)
` };
    const at = (shown: string, before = "", mark = 'print("CAUGHT:", file=sys.stderr)\n    ') => `import cart, sys, traceback\n${before}\ntry:\n    # show:start\n    result = ${shown}\n    # show:end\n    print("CHECK:", result)\nexcept BaseException as e:\n    ${mark}traceback.print_exc()\n    print("CHECK: raises", type(e).__name__)\n`;
    expect(answers(await outcomes(files, "python", "concept_check_a.py", {
      changed: at("cart.price({}, 'pear')"), exit: at("cart.stop(3)"), inside: at("cart.shallow()"),
      unmarked: at("cart.price({}, 'pear')", "", ""), uncaught: "import cart\n# show:start\nresult = cart.price({}, 'pear')\n# show:end\nprint('CHECK:', result)\n",
      dies: at("cart.die()"), typo: at("cart.prize({})"), args: at("cart.price({})"), wrapped: at("cart.total([], 1)"), own: at("{}['pear']"),
      callback: at("cart.call(lambda: {}['pear'])"), chatty: at("nope", "cart.chat()"),
      package: at("cart.load()"), tool: at("cart.convert()"), ...(hasBwrap ? { disk: at("cart.save()") } : {}),
    }))).toEqual({ changed: "raises KeyError", exit: "raises SystemExit", inside: "raises TypeError" });
  }, SLOW);

  it("node", async () => {
    const files = { "package.json": '{"type":"module"}', "cart.js": `import { execFileSync } from "node:child_process";
export const price = (items, name) => items[name].cost;
export const load = () => import("no-such-package");
export const tool = () => execFileSync("no-such-tool-zz");
export const later = () => { setTimeout(() => { throw new RangeError("late"); }, 1); return new Promise((r) => setTimeout(r, 50)); };
export const call = (f) => f();
` };
    const at = (shown: string) => `import * as cart from "./cart.js";\ntry {\n  // show:start\n  const result = await ${shown};\n  // show:end\n  console.log("CHECK:", result);\n} catch (e) { console.error("CAUGHT:"); console.error(e); console.log("CHECK: raises " + e.name); }\n`;
    expect(answers(await outcomes(files, "node", "concept_check_a.mjs", {
      changed: at("cart.price({}, 'pear')"),
      unhandled: at("cart.later()"), package: at("cart.load()"), tool: at("cart.tool()"), typo: at("cart.prize({})"), own: at("null.x"), callback: at("cart.call(() => null.x)"),
    }))).toEqual({ changed: "raises TypeError" });
  }, SLOW);

  it.skipIf(!has("ruby", "--version"))("ruby", async () => {
    const files = { "cart.rb": "def price(items, name)\n  items.fetch(name)\nend\ndef shallow\n  price({})\nend\ndef load_it\n  require 'no_such_gem'\nend\ndef tool\n  system('no-such-tool-zz', exception: true)\nend\ndef die\n  exit!(4)\nend\n" };
    const at = (shown: string) => `require_relative "cart"\nbegin\n  # show:start\n  result = ${shown}\n  # show:end\n  puts "CHECK: #{result}"\nrescue Exception => e\n  warn "CAUGHT:", e.full_message(highlight: false)\n  puts "CHECK: raises #{e.class}"\nend\n`;
    expect(answers(await outcomes(files, "ruby", "concept_check_a.rb", {
      changed: at("price({}, :pear)"), inside: at("shallow"),
      dies: at("die"), gem: at("load_it"), tool: at("tool"), typo: at("prize({})"), args: at("price({})"), own: at("{}.fetch(:pear)"),
    }))).toEqual({ changed: "raises KeyError", inside: "raises ArgumentError" });
  }, SLOW);

  it.skipIf(!has("go", "version"))("go", async () => {
    const files = { "go.mod": "module shop\n\ngo 1.20\n", "cart.go": `package shop

import (
	"errors"
	"os"
	"os/exec"
	"time"
)

var ErrSold = errors.New("sold out")

func Price(items []int, i int) int { return items[i] }
func Buy(tool string) error {
	if tool != "" { return exec.Command(tool).Run() }
	return ErrSold
}
func Stop(n int) int { os.Exit(n); return 0 }
func Later() int { go func() { panic("late") }(); time.Sleep(time.Second); return 1 }
func Call(f func() int) int { return f() }
` };
    const file = (body: string) => `package shop\n\nimport (\n\t"fmt"\n\t"os"\n\t"runtime/debug"\n\t"testing"\n)\n\nfunc TestIt(t *testing.T) {\n\tdefer func() { if r := recover(); r != nil { fmt.Fprintf(os.Stderr, "CAUGHT:\\n%v\\n%s", r, debug.Stack()); fmt.Println("CHECK: panics") } }()\n${body}}\n`;
    const at = (shown: string) => file(`\t// show:start\n\tresult := ${shown}\n\t// show:end\n\tfmt.Println("CHECK:", result)\n`);
    const value = (shown: string) => file(`\t// show:start\n\terr := ${shown}\n\t// show:end\n\tfmt.Fprintf(os.Stderr, "CAUGHT:\\n%v\\n", err)\n\tfmt.Println("CHECK: raises ErrSold")\n`);
    expect(answers(await outcomes(files, "go-test", "concept_check_test.go", {
      changed: at("Price(nil, 2)"), value: value('Buy("")'),
      tool: value('Buy("no-such-tool-zz")'), exit: at("Stop(4)"), goroutine: at("Later()"), compile: at("Prize(nil)"), own: at("func() int { var x []int; return x[len(x)] }()"), callback: at("Call(func() int { var x []int; return x[len(x)] })"),
    }))).toEqual({ changed: "panics", value: "raises ErrSold" });
  }, SLOW);

  it.skipIf(!has("cargo", "--version"))("rust", async () => {
    const files = { "Cargo.toml": '[package]\nname = "shop"\nversion = "0.1.0"\nedition = "2021"\n', "Cargo.lock": 'version = 4\n\n[[package]]\nname = "shop"\nversion = "0.1.0"\n', "src/lib.rs": "pub fn price(items: &[i32], i: usize) -> i32 { items[i] }\npub fn tool() -> i32 { std::process::Command::new(\"no-such-tool-zz\").spawn().unwrap(); 1 }\npub struct Guard;\nimpl Drop for Guard { fn drop(&mut self) { price(&[], 1); } }\npub fn twice() -> i32 { let _g = Guard; price(&[], 0) }\n" };
    const at = (shown: string) => `#[test]\nfn t() {\n    std::panic::set_hook(Box::new(|i| eprintln!("CAUGHT:\\n{i}")));\n    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {\n        // show:start\n        let result = ${shown};\n        // show:end\n        println!("CHECK: {}", result);\n    }));\n    if r.is_err() { println!("CHECK: panics"); }\n}\n`;
    expect(answers(await outcomes(files, "cargo-test", "tests/concept_check_a.rs", { changed: at("shop::price(&[], 0)"), tool: at("shop::tool()"), abort: at("shop::twice()"), compile: at("shop::prize(&[])"), own: at('"x".parse::<i32>().unwrap()') })))
      .toEqual({ changed: "panics" });
  }, SLOW);
});

describe("reading the text after CAUGHT:", () => {
  const files = { probe: "p.py", own: (p: string) => (p.startsWith("/work/") ? p.slice(6) : null) };
  const tb = (error: string, file = "cart.py") => `Traceback (most recent call last):\n  File "/work/p.py", line 3, in <module>\n  File "/work/${file}", line 1, in f\n${error}\n`;
  const of = (err: string, output = "raises KeyError") => doubt("python", 'result = price(cart)\nprint("raises", type(e).__name__)', output, err, files);
  it("reads only the last one, and never a trace from anywhere else in the output", () => {
    expect(of(`CAUGHT:\n${tb("KeyError: 'x'")}`)).toBeNull();
    expect(of(tb("KeyError: 'x'"))).toMatch(/CAUGHT:/);
    expect(of(`CAUGHT:\n${tb("KeyError: 'x'")}CAUGHT:\n${tb("KeyError: 'x'", "p.py")}`)).toMatch(/probe's own code/);
    expect(of("CAUGHT:\nKeyError: 'x'\n")).toMatch(/does not show/);
    expect(of(`CAUGHT:\n${tb("KeyError: 'x'").replaceAll("/work/", "/usr/lib/")}`)).toMatch(/does not show/);
  });
  it("takes nothing this machine lacks for the change's doing, also when it is the cause of another error", () => {
    for (const e of ["OSError: [Errno 30] Read-only file system: 'x'", "OSError: [Errno 101] Network is unreachable", "socket.gaierror: [Errno -3] Temporary failure in name resolution", "ModuleNotFoundError: No module named 'x'", "MemoryError", "RuntimeError: can't start new thread", "OSError: libx.so: cannot open shared object file: No such file or directory", "sqlite3.OperationalError: unable to open database file", "OSError: [Errno 24] Too many open files", "RecursionError: maximum recursion depth exceeded", "FileNotFoundError: [Errno 2] No such file or directory: '/run/home/.shop.toml'"]) {
      expect(of(`CAUGHT:\n${tb(e)}`), e).toMatch(/this machine lacks/);
      expect(of(`CAUGHT:\n${tb(e)}\nThe above exception was the direct cause of the following exception:\n\n${tb("shop.LoadError: no prices")}`), e).toMatch(/this machine lacks/);
    }
    expect(of(`CAUGHT:\n${tb("FileNotFoundError: [Errno 2] No such file or directory: 'prices.csv'")}`, "raises FileNotFoundError")).toBeNull();
  });
  it("blames the probe for arguments the code does not take, by the name it called", () => {
    expect(of(`CAUGHT:\n${tb("TypeError: price() missing 1 required positional argument: 'name'")}`, "raises TypeError")).toMatch(/price with arguments/);
    expect(of(`CAUGHT:\n${tb("TypeError: inner() missing 1 required positional argument: 'name'")}`, "raises TypeError")).toBeNull();
  });
});

describe("errors inside a larger answer", () => {
  const PY = 'def tell(f):\n    try: return f()\n    except BaseException as e: return "raises " + type(e).__name__', GO = 'if r := recover(); r != nil { out[k] = "panics" }\nif err != nil { return "raises ErrSold" }', RB = 'rescue => e\n  "raises #{e.class}"', JS = 'catch (e) { return `throws ${e.name}`; }';
  const names = (output: string, source: string) => errorsIn(output, source).map((e) => e.name || "dies");
  it("finds each one, wherever the answer names it", () => {
    expect(names('{"first": "ok", "second": "raises TimeoutError", "requests": 4}', PY)).toEqual(["TimeoutError"]);
    expect(names("['raises KeyError', 'raises shop.SoldOut']", PY)).toEqual(["KeyError", "shop.SoldOut"]);
    expect(names("raises RetryError after 3 requests", PY)).toEqual(["RetryError"]);
    expect(names('{"Quantity": "42 <nil>", "Price": "panics", "Buy": "raises ErrSold"}', GO)).toEqual(["ErrSold", "dies"]);
    expect(names('{:job=>"raises Errno::ECONNRESET"}', RB)).toEqual(["Errno::ECONNRESET"]);
    expect(names('{"a":"throws RangeError"}', JS)).toEqual(["RangeError"]);
    expect(names("raises KeyError", 'except KeyError:\n    print("CHECK: raises KeyError")')).toEqual(["KeyError"]);
    expect(names('{:job=>"raised boom"}', 'rescue => e\n  "raised #{e.message}"')).toEqual(["boom"]);
    expect(names('{"first":"ok","second":"TimeoutError"}', "catch (e) { out.second = e.name }")).toEqual(["TimeoutError"]);
  });
  it("leaves alone words that only pass through the code", () => {
    expect(names('{"title": "Shop raises prices", "note": "throws in a free pear"}', PY)).toEqual([]);
    expect(names('"Acme Raises Series B"', PY)).toEqual([]);
    expect(names('{"log": "the disk panics at noon", "n": 1}', GO)).toEqual([]);
    expect(names('{"label": "raises KeyError"}', "print(label(cart))")).toEqual([]);
    expect(names('{"kind": "TimeoutError"}', "print(kind(cart))")).toEqual([]);
    expect(names("{'raises the price': True}", `${PY}\nout["raises the price"] = up > 0`)).toEqual([]);
  });

  const files = { "cart.py": "def price(items, name):\n    return items[name]\ndef title():\n    return 'raises prices'\ndef label():\n    return 'raises KeyError'\n" };
  const helper = (body: string, tell = true) => `import cart, sys, traceback\ndef tell(f):\n    try:\n        return f()\n    except BaseException as e:\n${tell ? '        print("CAUGHT:", file=sys.stderr)\n        traceback.print_exc()\n' : ""}        return "raises " + type(e).__name__\n# show:start\nresult = ${body}\n# show:end\nprint("CHECK:", result)\n`;
  it("counts an answer only when the changed code raised every error in it", async () => {
    const both = "[tell(lambda: cart.price({}, 'pear')), tell(lambda: cart.price([], 2))]", mixed = "[tell(lambda: cart.price({}, 'pear')), tell(lambda: {}['pear'])]";
    expect(answers(await outcomes(files, "python", "concept_check_a.py", {
      one: helper("{'a': cart.price({'a': 1}, 'a'), 'b': tell(lambda: cart.price({}, 'pear'))}"), both: helper(both), text: helper("[tell(cart.title), 1]"),
      silent: helper(both, false), own: helper(mixed), args: helper("['ok', tell(lambda: cart.price({}))]"),
      half: helper(both).replace('        print("CAUGHT:", file=sys.stderr)\n        traceback.print_exc()\n', '        if type(e) is KeyError:\n            print("CAUGHT:", file=sys.stderr)\n            traceback.print_exc()\n'),
    }))).toEqual({ one: "{'a': 1, 'b': 'raises KeyError'}", both: "['raises KeyError', 'raises IndexError']", text: "['raises prices', 1]" });
  }, SLOW);

  it("tells the probe's writer which error it did not show", () => {
    const own = { probe: "p.py", own: (p: string) => (p.startsWith("/work/") ? p.slice(6) : null) };
    const block = (error: string) => `CAUGHT:\nTraceback (most recent call last):\n  File "/work/p.py", line 3, in <module>\n  File "/work/cart.py", line 1, in f\n${error}\n`;
    expect(doubt("python", PY, "['raises KeyError', 'raises IndexError']", block("KeyError: 1") + block("IndexError: 2"), own)).toBeNull();
    expect(doubt("python", PY, "['raises KeyError', 'raises IndexError']", block("KeyError: 1"), own)).toMatch(/names 2 errors and 1 was shown/);
    expect(doubt("python", PY, "['raises KeyError', 'raises IndexError']", block("KeyError: 1").repeat(2), own)).toMatch(/nothing after CAUGHT: shows the IndexError/);
  });
});

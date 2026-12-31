import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

export type Run = (cmd: string, args: string[]) => { status: number | null; stdout: string };

const realRun: Run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return { status: r.status, stdout: r.stdout ?? "" };
};
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const BLOCK_ID = /^block:[0-9a-f-]+$/;

// Every Rex block id right now, or undefined when Rex can't be asked.
function blockIds(run: Run): Set<string> | undefined {
  const r = run("rex", ["block", "ls", "--json"]);
  if (r.status !== 0) return undefined;
  try {
    const list: unknown = (JSON.parse(r.stdout) as { blocks?: unknown } | null)?.blocks;
    if (!Array.isArray(list)) return undefined;
    return new Set(list.map((b) => (b as { block_id?: unknown } | null)?.block_id).filter((id): id is string => typeof id === "string"));
  } catch {
    return undefined;
  }
}

// Inside Rex, show the page in a pane beside the agent's block. Leaf's built-in WebKit browser (macOS only) comes
// first; Terminal Browser is the fallback. The pane opened last from the same agent block is closed once the new
// one is up, so repeated opens replace it instead of piling up. Returns false when neither works, so the caller
// falls back to the default browser and says why.
export type PaneResult = { opened: true; how: string } | { opened: false; why: string };

export function openInRexPane(
  url: string,
  opts: { block: string; session?: string; split: string; dataDir: string; kind?: string; run?: Run; platform?: string; settleMs?: number },
): PaneResult {
  const run = opts.run ?? realRun;
  const ok = (cmd: string, args: string[]) => run(cmd, args).status === 0;
  const why: string[] = [];
  const mac = (opts.platform ?? process.platform) === "darwin";
  if (!mac) why.push("Leaf WebKit needs macOS");
  else if (!ok("leaf", ["version"])) why.push("leaf is not installed");
  else {
    const dir = join(opts.dataDir, "panes");
    // One slot per agent block and kind, so opening a card never replaces the live tutor pane.
    const memo = join(dir, `${opts.block}-${opts.kind ?? "deck"}`.replace(/[^a-z0-9-]/gi, "_"));
    let prev: string | undefined;
    try {
      const v = readFileSync(memo, "utf8").trim();
      if (BLOCK_ID.test(v)) prev = v;
    } catch {}
    const r = run("rex", ["split", "-s", opts.session ?? opts.block, "-b", opts.block, `--split=${opts.split}`, "--focus=false", "--", "leaf", "browser", "--webkit", url]);
    const opened = r.stdout.trim().split("\n").pop()?.trim() ?? "";
    // rex split reports the new block, not whether leaf started: give it a moment, then check the pane is still there.
    if (r.status !== 0) why.push(`rex split failed (exit ${r.status})`);
    else if (!BLOCK_ID.test(opened)) why.push(`rex split printed no block id ("${opened.slice(0, 60)}")`);
    else {
      pause(opts.settleMs ?? 600);
      const alive = blockIds(run);
      if (!alive) why.push("rex block ls failed, so the leaf pane could not be checked");
      else if (!alive.has(opened)) why.push(`the leaf pane ${opened} closed during startup`);
      else {
        if (prev && prev !== opened && alive.has(prev)) run("rex", ["block", "close", prev]);
        try {
          mkdirSync(dir, { recursive: true });
          writeFileSync(`${memo}.tmp`, opened);
          renameSync(`${memo}.tmp`, memo);
        } catch {}
        return { opened: true, how: `a Rex pane (leaf, ${opened})` };
      }
    }
  }
  if (!ok("terminal-browser", ["--version"])) why.push("terminal-browser is not installed");
  else {
    // terminal-browser doesn't name the pane it makes, so look for a block that wasn't there before.
    const before = blockIds(run);
    const tb = before ? run("terminal-browser", ["open", url, "--split", opts.split]) : undefined;
    if (!tb) why.push("rex block ls failed, so a terminal-browser pane could not be checked");
    else if (tb.status !== 0) why.push(`terminal-browser open failed (exit ${tb.status})`);
    else {
      pause(opts.settleMs ?? 600);
      const after = blockIds(run);
      const fresh = after ? [...after].find((id) => !before!.has(id)) : undefined;
      if (fresh) return { opened: true, how: `a Rex pane (terminal-browser, ${fresh})` };
      why.push(after ? "terminal-browser exited 0 but no new Rex pane appeared" : "rex block ls failed, so the terminal-browser pane could not be checked");
    }
  }
  return { opened: false, why: why.join("; ") };
}

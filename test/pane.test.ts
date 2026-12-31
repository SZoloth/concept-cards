import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInRexPane, type Run } from "../src/pane.ts";

// A fake shell: `missing` commands exit 127; `live` blocks show in `rex block ls --json`; splits return block:000N.
const fake = (o: { missing?: string[]; live?: string[]; splitFails?: boolean; paneDies?: boolean; lsFails?: boolean; tbMakesPane?: boolean } = {}) => {
  const calls: string[][] = [];
  const live = new Set(o.live ?? []);
  let n = 0;
  const run: Run = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (o.missing?.includes(cmd)) return { status: 127, stdout: "" };
    if (cmd === "rex" && args[0] === "split") {
      if (o.splitFails) return { status: 1, stdout: "" };
      const id = `block:000${++n}`;
      if (!o.paneDies) live.add(id);
      return { status: 0, stdout: `${id}\n` };
    }
    if (cmd === "rex" && args[0] === "block" && args[1] === "ls") return o.lsFails ? { status: 1, stdout: "" } : { status: 0, stdout: JSON.stringify({ blocks: [...live].map((block_id) => ({ block_id })) }) };
    if (cmd === "terminal-browser" && args[0] === "open") {
      if (o.tbMakesPane) live.add("block:00tb");
      return { status: 0, stdout: "" };
    }
    if (cmd === "rex" && args[1] === "close") live.delete(args[2]!);
    return { status: 0, stdout: "" };
  };
  return { run, calls };
};
const base = () => ({ block: "block:aaaa", split: "right", dataDir: mkdtempSync(join(tmpdir(), "cc-pane-")), platform: "darwin", settleMs: 0 });
const memo = (dataDir: string) => readFileSync(join(dataDir, "panes", "block_aaaa-deck"), "utf8");

describe("openInRexPane", () => {
  it("opens Leaf's WebKit browser beside the agent block and remembers the pane", () => {
    const o = base();
    const { run, calls } = fake();
    expect(openInRexPane("http://x/#/", { ...o, run })).toEqual({ opened: true, how: "a Rex pane (leaf, block:0001)" });
    expect(calls.find((c) => c[1] === "split")).toEqual(["rex", "split", "-s", "block:aaaa", "-b", "block:aaaa", "--split=right", "--focus=false", "--", "leaf", "browser", "--webkit", "http://x/#/"]);
    expect(memo(o.dataDir)).toBe("block:0001");
  });

  it("closes the previous pane only after the new one is up", () => {
    const o = base();
    mkdirSync(join(o.dataDir, "panes"), { recursive: true });
    writeFileSync(join(o.dataDir, "panes", "block_aaaa-deck"), "block:0099");
    const { run, calls } = fake({ live: ["block:0099"] });
    expect(openInRexPane("u", { ...o, run }).opened).toBe(true);
    const split = calls.findIndex((c) => c[1] === "split");
    const close = calls.findIndex((c) => c[1] === "block" && c[2] === "close");
    expect(calls[close]).toEqual(["rex", "block", "close", "block:0099"]);
    expect(close).toBeGreaterThan(split);
    expect(memo(o.dataDir)).toBe("block:0001");
  });

  it("keeps the working pane when the replacement fails, and falls back", () => {
    const o = base();
    mkdirSync(join(o.dataDir, "panes"), { recursive: true });
    writeFileSync(join(o.dataDir, "panes", "block_aaaa-deck"), "block:0099");
    const { run, calls } = fake({ live: ["block:0099"], splitFails: true, tbMakesPane: true });
    expect(openInRexPane("u", { ...o, run })).toEqual({ opened: true, how: "a Rex pane (terminal-browser, block:00tb)" });
    expect(calls.some((c) => c[2] === "close")).toBe(false);
    expect(calls).toContainEqual(["terminal-browser", "open", "u", "--split", "right"]);
  });

  it("falls back when the pane dies during startup", () => {
    const { run, calls } = fake({ paneDies: true, missing: ["terminal-browser"] });
    expect(openInRexPane("u", { ...base(), run })).toEqual({ opened: false, why: "the leaf pane block:0001 closed during startup; terminal-browser is not installed" });
    expect(calls.some((c) => c[1] === "split")).toBe(true);
  });

  it("skips Leaf WebKit off macOS", () => {
    const { run, calls } = fake({ tbMakesPane: true });
    expect(openInRexPane("u", { ...base(), platform: "linux", run }).opened).toBe(true);
    expect(calls.some((c) => c[0] === "leaf" || c[1] === "split")).toBe(false);
  });

  it("ignores a memo that is not a block id", () => {
    const o = base();
    mkdirSync(join(o.dataDir, "panes"), { recursive: true });
    writeFileSync(join(o.dataDir, "panes", "block_aaaa-deck"), "null");
    const { run, calls } = fake();
    expect(openInRexPane("u", { ...o, run }).opened).toBe(true);
    expect(calls.some((c) => c[2] === "close")).toBe(false);
  });

  it("returns false when neither browser is available", () => {
    expect(openInRexPane("u", { ...base(), run: fake({ missing: ["leaf", "terminal-browser"] }).run })).toEqual({ opened: false, why: "leaf is not installed; terminal-browser is not installed" });
  });

  it("does not count a terminal-browser run that made no pane", () => {
    expect(openInRexPane("u", { ...base(), run: fake({ missing: ["leaf"] }).run })).toEqual({
      opened: false,
      why: "leaf is not installed; terminal-browser exited 0 but no new Rex pane appeared",
    });
  });

  it("names the real cause when rex split prints no block id or rex can't be asked", () => {
    const noId: Run = (cmd, args) => (cmd === "rex" && args[0] === "split" ? { status: 0, stdout: "ok\n" } : cmd === "terminal-browser" ? { status: 127, stdout: "" } : { status: 0, stdout: "" });
    expect(openInRexPane("u", { ...base(), run: noId })).toEqual({ opened: false, why: 'rex split printed no block id ("ok"); terminal-browser is not installed' });
    const r = openInRexPane("u", { ...base(), run: fake({ lsFails: true, missing: ["terminal-browser"] }).run });
    expect(r).toEqual({ opened: false, why: "rex block ls failed, so the leaf pane could not be checked; terminal-browser is not installed" });
  });

  it("keeps the tutor pane when a card opens", () => {
    const o = base();
    const { run, calls } = fake();
    openInRexPane("http://x/#/tutor/t", { ...o, kind: "tutor", run });
    openInRexPane("http://x/#/card/c", { ...o, kind: "deck", run });
    expect(calls.some((c) => c[2] === "close")).toBe(false);
    expect(readFileSync(join(o.dataDir, "panes", "block_aaaa-tutor"), "utf8")).toBe("block:0001");
    expect(memo(o.dataDir)).toBe("block:0002");
  });

  it("skips terminal-browser when rex can't list blocks first", () => {
    const { run, calls } = fake({ missing: ["leaf"], lsFails: true, tbMakesPane: true });
    expect(openInRexPane("u", { ...base(), run })).toEqual({ opened: false, why: "leaf is not installed; rex block ls failed, so a terminal-browser pane could not be checked" });
    expect(calls.some((c) => c[0] === "terminal-browser" && c[1] === "open")).toBe(false);
  });
});

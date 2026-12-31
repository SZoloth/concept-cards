import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { runExplainer } from "../src/explain.ts";

// The package is for anyone: what an agent reads from it, and what it passes to their commands, assumes no particular user.
const cards = (...args: string[]) => spawnSync(join(__dirname, "../bin/cards"), args, {
  env: { ...process.env, CONCEPT_CARDS_DIR: "/nowhere/cards" }, encoding: "utf8",
});
// One author's own material: domain terms from his own cards, and a learner assumed to be a man.
const PERSONAL = /HRIS|\bWSE\b|\bFEIN\b|payroll|\bPEO\b|\b(he|his|him)\b|samzoloth|Vaults|SamOS/i;

describe("no personal assumptions in the generic path", () => {
  it("keeps one user's material out of everything the CLI prints for an agent", () => {
    for (const args of [["prompt"], ["guide"], ["guide", "tutor"], ["guide", "detector"], ["--help"]]) {
      // The reference card's path is wherever this copy is installed.
      const r = cards(...args);
      expect(r.status, `${args.join(" ")}: ${r.stderr}`).toBe(0);
      const out = r.stdout.replaceAll(join(__dirname, ".."), "<install>");
      expect(out.length, args.join(" ")).toBeGreaterThan(100);
      expect(out.split("\n").filter((l) => PERSONAL.test(l)), args.join(" ")).toEqual([]);
    }
  }, 60_000);

  it("adds no variables of its own to the explainer's environment", async () => {
    const before = process.env.ASK_CALLER;
    delete process.env.ASK_CALLER;
    try {
      expect(await runExplainer(["sh", "-c", 'printf %s "${ASK_CALLER-unset}"'], "")).toBe("unset");
    } finally {
      if (before !== undefined) process.env.ASK_CALLER = before;
    }
  });
});

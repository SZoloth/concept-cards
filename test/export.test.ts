import { describe, it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, rmSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error plain .mjs script
import { archiveAndScan } from "../scripts/export.mjs";

// The public repo is a `git archive` of a commit, so nothing exported may name Sam's real cards,
// companies or people, in a file's text or in its name. The names live in a gitignored file;
// without it (a fresh clone) there is nothing to check.
const DENY = "fixtures/private/denylist.txt";

describe("public export", () => {
  it.skipIf(!existsSync(DENY))("the staged tree names no private card, company or person", () => {
    const tree = execFileSync("git", ["write-tree"], { encoding: "utf8" }).trim();
    const { dir, hits } = archiveAndScan(tree);
    try {
      expect(hits).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("export.mjs refuses to export when the denylist is missing, unless told --unchecked", { timeout: 60_000 }, () => {
    const repo = mkdtempSync(join(tmpdir(), "export-nodeny-"));
    const script = join(process.cwd(), "scripts/export.mjs");
    try {
      const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
      git("init", "-q"); git("config", "user.email", "t@example.com"); git("config", "user.name", "t");
      writeFileSync(join(repo, "a.txt"), "plain\n"); git("add", "."); git("commit", "-qm", "x");
      const refused = spawnSync("node", [script, join(repo, "out"), "HEAD"], { cwd: repo, encoding: "utf8" });
      expect(refused.status).toBe(1);
      expect(refused.stderr).toMatch(/--unchecked/);
      expect(existsSync(join(repo, "out"))).toBe(false);
      const forced = spawnSync("node", [script, join(repo, "out"), "HEAD", "--unchecked"], { cwd: repo, encoding: "utf8" });
      expect(forced.status).toBe(0);
      expect(forced.stderr).toMatch(/warning/);
      expect(existsSync(join(repo, "out/a.txt"))).toBe(true);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  it("export.mjs refuses a commit with a private name in text or in a file name, and exports a clean one", { timeout: 90_000 }, () => {
    const repo = mkdtempSync(join(tmpdir(), "export-fixture-"));
    const script = join(process.cwd(), "scripts/export.mjs");
    const run = (dest: string) => spawnSync("node", [script, dest, "HEAD"], { cwd: repo, encoding: "utf8" });
    try {
      const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
      git("init", "-q");
      git("config", "user.email", "t@example.com");
      git("config", "user.name", "t");
      mkdirSync(join(repo, "fixtures/private"), { recursive: true });
      writeFileSync(join(repo, "fixtures/private/denylist.txt"), "# names\nzzsecret\n"); // never committed
      writeFileSync(join(repo, "a.txt"), "plain\n");
      git("add", "a.txt");
      git("commit", "-qm", "clean");
      const pub = join(repo, "out-ok");
      mkdirSync(pub);
      execFileSync("git", ["-C", pub, "init", "-q"]);
      execFileSync("git", ["-C", pub, "config", "user.email", "t@example.com"]);
      execFileSync("git", ["-C", pub, "config", "user.name", "t"]);
      writeFileSync(join(pub, "stale.txt"), "left over\n");
      execFileSync("git", ["-C", pub, "add", "."]);
      execFileSync("git", ["-C", pub, "commit", "-qm", "old"]);
      execFileSync("git", ["-C", pub, "config", "status.showUntrackedFiles", "no"]); // hides untracked files from a default status
      writeFileSync(join(pub, "draft.txt"), "uncommitted work\n");
      const dirty = run(pub);
      expect(dirty.status).toBe(1);
      expect(dirty.stderr).toContain("draft.txt");
      expect(existsSync(join(pub, "draft.txt"))).toBe(true); // nothing deleted
      rmSync(join(pub, "draft.txt"));
      const ok = run(pub);
      expect(ok.status).toBe(0);
      expect(existsSync(join(pub, "stale.txt"))).toBe(false); // files that left the source leave the clone
      expect(existsSync(join(pub, ".git"))).toBe(true);
      expect(existsSync(join(repo, "out-ok/a.txt"))).toBe(true);

      writeFileSync(join(repo, "b.txt"), "a note about ZZSecret\n");
      git("add", "b.txt");
      git("commit", "-qm", "text");
      const bad = run(join(repo, "out-bad"));
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain("b.txt");
      expect(existsSync(join(repo, "out-bad"))).toBe(false);

      git("rm", "-q", "b.txt");
      writeFileSync(join(repo, "zzsecret-notes.md"), "clean body\n");
      git("add", ".");
      git("commit", "-qm", "name");
      const named = run(join(repo, "out-name"));
      expect(named.status).toBe(1);
      expect(named.stderr).toContain("file name");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

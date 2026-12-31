#!/usr/bin/env node
// Export a commit for the public clone: node scripts/export.mjs <dest> [ref=HEAD]
// Runs git archive on the ref, checks every file name and every text file against the gitignored
// fixtures/private/denylist.txt, and extracts into <dest> only when nothing matches.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DENY = "fixtures/private/denylist.txt";

export function denylist(root = ".") {
  const f = join(root, DENY);
  if (!existsSync(f)) return null;
  return readFileSync(f, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Archive `ref`, extract into a fresh temp dir and scan it. Returns { dir, hits, skipped }. Caller removes dir. */
export function archiveAndScan(ref = "HEAD", root = ".") {
  const names = denylist(root);
  return scanArchive(ref, root, names);
}

export function scanArchive(ref, root, names) {
  const dir = mkdtempSync(join(tmpdir(), "cards-export-"));
  try {
    return scanInto(dir, ref, root, names);
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

function scanInto(dir, ref, root, names) {
  const tar = execFileSync("git", ["-C", root, "archive", "--format=tar", ref], { maxBuffer: 1 << 30 });
  execFileSync("tar", ["-x", "-C", dir], { input: tar });
  const hits = [];
  if (names) {
    for (const f of walk(dir)) {
      const rel = relative(dir, f);
      const lower = names.map((n) => n.toLowerCase());
      for (const n of lower) if (rel.toLowerCase().includes(n)) hits.push(`${rel} (file name): ${n}`);
      const buf = readFileSync(f);
      if (buf.includes(0)) continue; // binary
      const text = buf.toString("utf8").toLowerCase();
      for (const n of lower) if (text.includes(n)) hits.push(`${rel}: ${n}`);
    }
  }
  return { dir, hits, skipped: !names || !names.length };
}

/** Why <dest> can't take the export, or "" when it can: missing or empty, or a git checkout with nothing uncommitted, untracked or ignored. */
function destinationProblem(dest) {
  if (!existsSync(dest) || !readdirSync(dest).length) return "";
  if (!existsSync(join(dest, ".git"))) return `${dest} isn't empty and isn't a git checkout`;
  const status = execFileSync("git", ["-C", dest, "status", "--porcelain", "--ignored", "--untracked-files=all"], { encoding: "utf8" }).trim();
  return status ? `${dest} has local changes, untracked or ignored files; commit or remove them first:\n${status}` : "";
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const unchecked = args.includes("--unchecked");
  const [dest, ref = "HEAD"] = args.filter((a) => a !== "--unchecked");
  if (!dest) {
    console.error("usage: node scripts/export.mjs <dest> [ref=HEAD] [--unchecked]");
    process.exit(2);
  }
  const names = denylist();
  if ((!names || !names.length) && !unchecked) {
    console.error(`export refused: ${DENY} is missing or empty, so private names can't be checked. Restore it, or pass --unchecked to export without the check.`);
    process.exit(1);
  }
  const { dir, hits, skipped } = archiveAndScan(ref);
  try {
    if (skipped) console.error(`warning: ${DENY} is missing or empty, so nothing was checked for private names`);
    if (hits.length) {
      console.error(`export refused: ${hits.length} private name(s) in ${ref}:`);
      for (const h of hits) console.error(`  ${h}`);
      process.exitCode = 1;
    } else {
    const problem = destinationProblem(dest);
    if (problem) {
      console.error(`export refused: ${problem}`);
      process.exitCode = 1;
    } else {
    mkdirSync(dest, { recursive: true });
    // A clean checkout holds only committed files, so clearing it (keeping .git) loses nothing; a file removed here can't linger there.
    for (const e of readdirSync(dest)) if (e !== ".git") rmSync(join(dest, e), { recursive: true, force: true });
    cpSync(dir, dest, { recursive: true });
    console.log(`exported ${ref} to ${dest}`);
    }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

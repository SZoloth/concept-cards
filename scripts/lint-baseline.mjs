// Shrinks lint/outtrue-baseline.json after old findings are fixed. Refuses when any rule's count
// for a file would grow, so a refresh can't approve a new finding; --grow overrides on purpose.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const file = "lint/outtrue-baseline.json";
const lint = () => {
  try { return execFileSync("oxlint", ["-c", "oxlint.config.mjs", "-f", "json", "app", "src"], { env: { ...process.env, OUTTRUE_BASELINE: "off" }, maxBuffer: 64 << 20 }); }
  catch (e) { if (e.stdout?.length) return e.stdout; throw e; } // oxlint exits 1 when it finds anything
};
const raw = lint().toString();
const next = {};
for (const d of JSON.parse(raw).diagnostics) {
  const m = /^outtrue\((.+)\)$/.exec(d.code ?? "");
  if (!m) continue;
  const rule = `outtrue/${m[1]}`;
  (next[rule] ??= {})[d.filename] = (next[rule][d.filename] ?? 0) + 1;
}
const old = JSON.parse(readFileSync(file, "utf8"));
const grew = Object.entries(next).flatMap(([rule, files]) =>
  Object.entries(files).filter(([f, n]) => n > (old[rule]?.[f] ?? 0)).map(([f, n]) => `${rule} ${f}: ${old[rule]?.[f] ?? 0} -> ${n}`));
if (grew.length && !process.argv.includes("--grow")) {
  console.error(`Not written: these would grow the baseline. Fix them instead.\n${grew.join("\n")}`);
  process.exit(1);
}
const sorted = Object.fromEntries(Object.keys(next).sort().map((r) => [r, Object.fromEntries(Object.keys(next[r]).sort().map((f) => [f, next[r][f]]))]));
writeFileSync(file, JSON.stringify(sorted, null, 2) + "\n");
console.log(`Wrote ${file}.`);

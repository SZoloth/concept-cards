// Builds the try-it page: the app's own check screen, playing the given checks, in one HTML file that loads nothing else.
// Beside a check, <id>.md (the pull request's description) and <id>.diff show the change to someone who didn't ship it.
// usage: node scripts/demo.mjs <checks-dir> <out.html>
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tsImport } from "tsx/esm/api";
import { build } from "vite";

const [dir, out] = process.argv.slice(2);
if (!dir || !out) { console.error("usage: node scripts/demo.mjs <checks-dir> <out.html>"); process.exit(2); }
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { parseCheck } = await tsImport("../src/code/store.ts", import.meta.url);
const { opening } = await tsImport("../app/demo-diff.ts", import.meta.url);
const { codeCards } = await tsImport("../src/code/schedule.ts", import.meta.url);

const checks = readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => {
  // Refuses a file whose answer was edited after its run.
  const r = parseCheck(JSON.parse(readFileSync(join(dir, f), "utf8")));
  if (!r.ok) { console.error(`${f} is not a valid check:\n${r.errors.map((e) => `  ${e}`).join("\n")}`); process.exit(1); }
  return r.check;
});
// The same cards the deck would show, so the page holds only what the screen shows: never the probe or a second question.
const { cards } = codeCards(checks, [], [], new Date());
const beside = (id, ext) => (existsSync(join(dir, `${id}.${ext}`)) ? readFileSync(join(dir, `${id}.${ext}`), "utf8") : "");
const changes = Object.fromEntries(checks.flatMap((c) => {
  const about = opening(beside(c.id, "md"), c.title), diff = beside(c.id, "diff");
  return about || diff ? [[c.id, { about, diff }]] : [];
}));
if (!cards.length) { console.error(`no checks in ${dir}`); process.exit(1); }

const built = await build({
  configFile: join(root, "vite.config.ts"),
  root: join(root, "app"),
  publicDir: false,
  logLevel: "warn",
  build: { write: false, emptyOutDir: false, cssCodeSplit: false, assetsInlineLimit: Number.MAX_SAFE_INTEGER, rollupOptions: { input: join(root, "app/demo.tsx") } },
});
const files = (Array.isArray(built) ? built : [built]).flatMap((b) => b.output);
const js = files.filter((f) => f.type === "chunk"), css = files.filter((f) => f.fileName.endsWith(".css"));
if (js.length !== 1 || files.length !== js.length + css.length) { console.error(`expected one script and its styles, got ${files.map((f) => f.fileName).join(", ")}`); process.exit(1); }

const data = JSON.stringify({ cards, changes }).replace(/</g, "\\u003c");
writeFileSync(out, `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>Can you explain the code your agent wrote?</title>
<style>${css.map((f) => String(f.source)).join("\n").replace(/<\/style/gi, "<\\/style")}</style>
</head>
<body>
<div id="root"></div>
<script id="checks" type="application/json">${data}</script>
<script type="module">${js[0].code.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--")}</script>
</body>
</html>
`);
console.log(`built ${out}: ${cards.length} checks, ${Object.keys(changes).length} with their change, ${Math.round(readFileSync(out).length / 1024)} KB`);


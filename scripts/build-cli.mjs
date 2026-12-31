// Bundles the CLI and server into one file, so the published package runs on plain Node with no TypeScript loader.
import { build } from "esbuild";
import { chmodSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const outfile = "bin/cards.mjs";
// One id per build, covering the app it ships with, so a new release always replaces an old server.
const buildId = createHash("sha256").update(readFileSync("dist/index.html")).update(String(Date.now())).digest("hex").slice(0, 16);
await build({
  entryPoints: ["src/cli.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  minify: true,
  outfile,
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: "warning",
  define: { __BUILD_ID__: JSON.stringify(buildId) },
});
chmodSync(outfile, 0o755);
console.log(`built ${outfile}`);

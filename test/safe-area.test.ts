// lint/safe-area.mjs (cards/fixed-edge-safe-area in pnpm lint:ui) on known cases: what it must catch, and what it
// must credit, so the guard can't quietly stop guarding.
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const CASES: Record<string, { src: string; want: string[] }> = {
  bare: { src: `<div className="fixed inset-x-0 top-0 h-1" />`, want: ["top"] },
  backdrop: { src: `<div className="fixed inset-0 grid" />`, want: ["top", "bottom"] },
  variant: { src: `<div className="fixed right-2 sm:bottom-0" />`, want: ["bottom"] },
  wrongEdge: { src: `<div className="fixed bottom-0 pt-[env(safe-area-inset-top)]" />`, want: ["bottom"] },
  splitTemplate: { src: "<div className={`fixed inset-x-0\n  top-0 ${x}`} />", want: ["top"] },
  sibling: { src: `<><div className="fixed top-0" /><p className="pt-[env(safe-area-inset-top)]" /></>`, want: ["top"] },
  panel: { src: `<div className="fixed inset-0"><div className="pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]" /></div>`, want: [] },
  padded: { src: `<div className="fixed inset-x-0 bottom-0 pb-[env(safe-area-inset-bottom)]" />`, want: [] },
  sideways: { src: `<div className="fixed inset-x-4 left-0" />`, want: [] },
  responsiveFixed: { src: `<div className="sm:fixed sm:top-0" />`, want: ["top"] },
  insetOnlyWide: { src: `<div className="fixed top-0 sm:pt-[env(safe-area-inset-top)]" />`, want: ["top"] },
  insetSameVariant: { src: `<div className="sm:fixed sm:top-0 sm:pt-[env(safe-area-inset-top)]" />`, want: [] },
  pseudo: { src: `<div className="fixed left-0 after:absolute after:top-0" />`, want: [] },
  autoReset: { src: `<div className="fixed left-0 top-auto" />`, want: [] },
  notMoving: { src: `<div className="fixed top-0 text-[env(safe-area-inset-top)]" />`, want: ["top"] },
  overridden: { src: `<div className="fixed bottom-[env(safe-area-inset-bottom)] max-[300px]:bottom-0" />`, want: ["bottom"] },
  overriddenPadded: { src: `<div className="fixed bottom-[env(safe-area-inset-bottom)] max-[300px]:bottom-0 max-[300px]:pb-[env(safe-area-inset-bottom)]" />`, want: [] },
  calcOffset: { src: `<div className="fixed inset-x-0 top-[calc(env(safe-area-inset-top)+16px)]" />`, want: [] },
  oneBranchPadded: { src: `<div className={x ? "fixed top-0" : "fixed top-0 pt-[env(safe-area-inset-top)]"} />`, want: ["top"] },
  bothBranchesPadded: { src: "<div className={`pt-[env(safe-area-inset-top)] ${x ? \"fixed top-0\" : \"sticky top-0\"}`} />", want: [] },
  paddingReset: { src: `<div className="fixed bottom-0 pb-[env(safe-area-inset-bottom)] sm:pb-0" />`, want: ["bottom"] },
  insetAuto: { src: `<div className="fixed left-0 inset-y-auto inset-auto" />`, want: [] },
};

describe("cards/fixed-edge-safe-area", () => {
  it("catches each edge left under the notch and credits only the element or a backdrop's own panel", () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-safe-area-"));
    for (const [name, c] of Object.entries(CASES)) writeFileSync(join(dir, `${name}.tsx`), `const x = "";\nexport const C = () => ${c.src};\n`);
    writeFileSync(join(dir, ".oxlintrc.json"), JSON.stringify({ jsPlugins: [{ name: "cards", specifier: join(root, "lint/safe-area.mjs") }], rules: { "cards/fixed-edge-safe-area": "error" } }));
    let out = "";
    try { out = execFileSync(join(root, "node_modules/.bin/oxlint"), ["-c", join(dir, ".oxlintrc.json"), "-f", "json", dir], { encoding: "utf8" }); }
    catch (e) { out = (e as { stdout: string }).stdout; }
    const got: Record<string, string[]> = Object.fromEntries(Object.keys(CASES).map((k) => [k, []]));
    for (const d of JSON.parse(out).diagnostics as { code?: string; filename: string; message: string }[]) {
      if (!d.code?.includes("fixed-edge-safe-area")) continue;
      const name = d.filename.split("/").pop()!.replace(/\.tsx$/, "");
      got[name]!.push(/top edge/.test(d.message) ? "top" : "bottom");
    }
    expect(got).toEqual(Object.fromEntries(Object.entries(CASES).map(([k, c]) => [k, c.want])));
  });
});

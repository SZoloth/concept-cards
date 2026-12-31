import { defineConfig } from "oxlint";
import { withBaseline } from "outtrue";
import recommended from "outtrue/configs/recommended.json" with { type: "json" };
import baseline from "./lint/outtrue-baseline.json" with { type: "json" };

export default defineConfig(withBaseline({
  extends: [recommended],
  jsPlugins: [{ name: "cards", specifier: "./lint/safe-area.mjs" }],
  ignorePatterns: ["dist", "bin", "evals", "fixtures"],
  rules: {
    "cards/fixed-edge-safe-area": "error",
    "outtrue/min-hit-area": "error",
    "outtrue/no-transition-all": "error",
    "outtrue/reduced-motion-guard": "error",
    "outtrue/touch-action-on-drag": "error",
    "outtrue/origin-from-trigger": "error",
    "outtrue/overlay-fits-viewport": "error",
    "outtrue/stable-live-region": "error",
    "outtrue/no-squashed-icons": "error",
    "outtrue/disable-needs-reason": "error",
    // Type is a fluid px scale in app/styles.css by design, and the app has no cn().
    "outtrue/no-raw-values": "off",
    "outtrue/no-template-classname": "off",
    "no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    "no-unused-expressions": ["error", { allowTernary: true }],
  },
}, baseline));

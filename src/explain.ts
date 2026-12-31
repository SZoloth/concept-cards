import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./store.ts";

// Explaining a highlighted phrase that no glossary covers needs a model. The app ships without one: the learner
// names a command (CONCEPT_CARDS_EXPLAIN, or "explain" in config.json in the data folder) that reads a prompt on
// stdin and prints the answer. Nothing is sent anywhere unless they set one up.
export function explainer(): string[] | null {
  const env = process.env.CONCEPT_CARDS_EXPLAIN?.trim();
  if (env) {
    // A bad setting turns the explainer off; it must never take the deck down with it.
    try {
      const cmd: unknown = env.startsWith("[") ? JSON.parse(env) : env.split(/\s+/);
      return Array.isArray(cmd) && cmd.length && cmd.every((x) => typeof x === "string" && x) ? (cmd as string[]) : null;
    } catch {
      return null;
    }
  }
  const file = join(root(), "config.json");
  if (!existsSync(file)) return null;
  try {
    const cmd = JSON.parse(readFileSync(file, "utf8")).explain;
    return Array.isArray(cmd) && cmd.length && cmd.every((x) => typeof x === "string") ? cmd : null;
  } catch {
    return null;
  }
}

export type Intent = "simple" | "example" | "why";
const ASK: Record<Intent, string> = {
  simple: "Say what it means in plain words. Use no jargon. If you must use a technical word, say what it means in the same sentence.",
  example: "Give one concrete example: who does what, on an ordinary Tuesday morning, in this card's situation.",
  why: "Say why it matters on this card: how knowing it changes the right answer.",
};

export function explainPrompt(p: { phrase: string; intent: Intent; concept?: string; correct?: string; context?: string }): string {
  return [
    "You help a learner who is working through a concept card. They highlighted a phrase they don't understand.",
    p.concept && `Card: ${p.concept}`,
    p.correct && `The idea the card teaches: ${p.correct}`,
    p.context && `The screen they are on says: ${p.context}`,
    `The phrase: "${p.phrase}"`,
    ASK[p.intent],
    "Answer in at most 2 sentences, each under 25 words, in active voice. No preamble, no markdown. If the phrase is not something you can explain from this context, say what it most likely means and that you are not sure.",
  ].filter(Boolean).join("\n");
}

export type Grade = { verdict: "right" | "partly" | "wrong"; got: string; missed: string };

const line = (s: string) => s.replace(/\s+/g, " ").trim();

/** The prompt that grades a learner's own words against the card's idea and the wrong beliefs it targets. */
export function gradePrompt(p: { concept: string; correct: string; misconceptions: string[]; question: string; answer: string }): string {
  return [
    "You check a learner's explanation of one idea from a concept card. Be fair and brief.",
    `Card: ${line(p.concept)}`,
    `The idea: ${line(p.correct)}`,
    ...(p.misconceptions.length ? ["Wrong beliefs this card corrects:", ...p.misconceptions.map((m) => `- ${line(m)}`)] : []),
    `The question: ${line(p.question)}`,
    `The learner wrote: ${line(p.answer)}`,
    "Judge only whether their words state the idea's mechanism. Spelling, grammar and length don't matter, and their own wording is fine. Restating the question, a bare answer with no reason, or any wrong belief above is not right. Exact numbers are not needed.",
    'Reply with JSON only, no markdown: {"verdict": "right" | "partly" | "wrong", "got": "what they got right, in plain words, under 20 words, or empty", "missed": "what they missed or got wrong, under 25 words, or empty"}',
  ].join("\n");
}

/** Each balanced {...} in the text, outermost first, skipping braces inside JSON strings. */
function* objects(text: string) {
  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    let depth = 0, quoted = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (quoted) { if (c === "\\") i++; else if (c === '"') quoted = false; continue; }
      if (c === '"') quoted = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) { yield text.slice(start, i + 1); break; }
    }
  }
}

/** The first JSON object in the reply that carries a verdict. Models wrap JSON in chatter, fences or stray braces. */
export function parseGrade(text: string): Grade {
  let seen = false;
  for (const chunk of objects(text)) {
    let raw: any;
    try { raw = JSON.parse(chunk); } catch { continue; }
    seen = true;
    if (!["right", "partly", "wrong"].includes(raw?.verdict)) continue;
    const str = (v: unknown) => (typeof v === "string" ? line(v).slice(0, 300) : "");
    return { verdict: raw.verdict, got: str(raw.got), missed: str(raw.missed) };
  }
  throw new Error(seen ? "the grader's reply had no verdict" : "the grader's reply had no JSON");
}

/** `max` caps what comes back: a short explanation for display, or a whole reply for the grader to parse. */
export function runExplainer(cmd: string[], prompt: string, ms = 20_000, max = 600): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd[0]!, cmd.slice(1), { stdio: ["pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let size = 0, capped = false;
    const timer = setTimeout(() => { child.kill(); reject(new Error("the explainer took too long")); }, ms);
    child.stdout.on("data", (d: Buffer) => {
      if (capped) return;
      chunks.push(d);
      size += d.length;
      // Enough is captured: stop the command and answer with what came, rather than call a long answer a failure.
      if (size > Math.max(max, 8000) * 4) { capped = true; child.kill(); }
    });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (text && (code === 0 || capped)) resolve(text.length > max ? `${text.slice(0, max - 3)}...` : text);
      else reject(new Error(`the explainer exited with ${code ?? "a signal"}`));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
  });
}

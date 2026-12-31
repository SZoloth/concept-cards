import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, readdirSync, statSync, watch, mkdirSync } from "node:fs";
import { join, extname, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { loadReviews, appendReview, appendGuess, guess, review, root } from "./store.ts";
import { appendSignal, calibration, signal } from "./signals.ts";
import { loadDeck } from "./deck.ts";
import { loadMethods, type Method } from "./methods.ts";
import { explainer, explainPrompt, runExplainer, gradePrompt, parseGrade, type Grade } from "./explain.ts";
import { lookup, mergeTerms } from "./terms.ts";
import { queue, statusOf, newTermsToday, DAILY_CAP, TERM_DAILY_CAP, NEW_TERMS_CAP } from "./schedule.ts";
import { appendFlag, codeMap, loadCodeChecks } from "./code/store.ts";
import { codeFlag } from "./code/types.ts";
import { answerCode, hasAnswered, markCode } from "./code/answers.ts";
import { append, listSessions, loadEvents, state, forPane, answer as answerBody } from "./session.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "../dist");

declare const __BUILD_ID__: string | undefined;
// Identifies the running code, so `cards open` can tell when a server holds an older build.
// The published bundle carries a build id; a checkout uses the newest source change.
export function codeVersion(): string {
  if (typeof __BUILD_ID__ !== "undefined") return __BUILD_ID__;
  return String(Math.max(...readdirSync(here, { recursive: true, encoding: "utf8" }).map((f) => statSync(join(here, f)).mtimeMs)));
}
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".webmanifest": "application/manifest+json" };

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const TAILNET_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net(:\d+)?$/i;

/** Who may talk to the server: pages on this machine, and Tailscale Serve, which proxies the tailnet's HTTPS name to the
 *  loopback port and keeps the Host header. The Host check stops DNS rebinding; the Origin check stops another site's page
 *  from writing. A tailnet name counts only on a loopback connection (the proxy), and a tailnet origin only for that same name. */
export function access(req: { host?: string; origin?: string; remote?: string }): "ok" | "forbidden host" | "forbidden origin" {
  const host = req.host ?? "";
  const proxied = LOOPBACK.has(req.remote ?? "") && TAILNET_HOST.test(host);
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) && !proxied) return "forbidden host";
  if (!req.origin || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.origin)) return "ok";
  return proxied && req.origin.toLowerCase() === `https://${host.toLowerCase()}` ? "ok" : "forbidden origin";
}

export function snapshot(now = new Date()) {
  const { cards, invalid, sessions, reviews, signals } = loadDeck(now);
  const lists = (topic?: string) => { const q = queue(cards, reviews, now, topic); return { ...q, due: q.due.map((c) => c.id), fresh: q.fresh.map((c) => c.id) }; };
  return {
    /** The clock the queue was cut with, so the app judges "due later" by the same clock. */
    now: now.toISOString(),
    glossary: Object.fromEntries(sessions.filter((x) => x.terms.length).map((x) => [x.topic, x.terms])),
    calibration: calibration(signals),
    explain: !!explainer(),
    cards,
    invalid,
    status: Object.fromEntries(cards.map((c) => [c.id, statusOf(c.id, reviews)])),
    queue: lists(),
    /** The same queue cut for one topic, so a topic's review never waits behind another topic's cards. */
    topics: Object.fromEntries([...new Set(cards.map((c) => c.topic ?? c.domain))].map((t) => [t, lists(t)])),
    methods: Object.fromEntries(loadMethods().methods.map((m) => [m.id, m])) as Record<string, Method>,
    sessions: sessions.map(({ terms: _, ...x }) => x),
  };
}
export type Snapshot = ReturnType<typeof snapshot>;

// "<" is escaped so card text can never close the script tag.
const page = (html: string) =>
  // A replacer function, not a string: card text can hold "$&" or "$$", which a replacement string would expand.
  html.replace('<div id="root"></div>', () => `<div id="root"></div><script id="snap" type="application/json">${JSON.stringify(snapshot()).replace(/</g, "\\u003c")}</script>`);

// frame-src: the app's only frame is an Interactive's srcdoc, which frame-src doesn't block. It does stop that frame's
// script from taking the frame to another site, the one way out its own policy can't close.
const HTML_HEADERS = { "content-type": "text/html", "cache-control": "no-store", "content-security-policy": "frame-ancestors 'none'; frame-src 'none'", "x-frame-options": "DENY" };
const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

function readJson(req: IncomingMessage, res: ServerResponse, limit: number, then: (body: unknown) => void) {
  if (!req.headers["content-type"]?.startsWith("application/json")) return json(res, 415, { ok: false, error: "send application/json" });
  // Collect bytes and decode once: decoding chunk by chunk corrupts a character split across two chunks.
  const chunks: Buffer[] = [];
  let size = 0;
  req.on("data", (d: Buffer) => {
    size += d.length;
    if (size > limit) { json(res, 413, { ok: false, error: "body too large" }); req.destroy(); return; }
    chunks.push(d);
  });
  req.on("end", () => {
    if (res.headersSent) return;
    let parsed: unknown;
    try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return json(res, 400, { ok: false, error: "not JSON" }); }
    try { then(parsed); } catch (e) { if (!res.headersSent) json(res, 400, { ok: false, error: (e as Error).message }); }
  });
}

const GUESS_WINDOW_MS = 3_600_000;

/** Words that miss the idea after a right pick: the pick was a guess. Marks the review like "I guessed" does, once,
 *  and only a fresh saved right answer. True when the review now counts as a guess. */
function countAsGuess(cardId: string, of: string): boolean {
  const r = loadReviews().find((x) => x.id === of && x.cardId === cardId);
  if (!r || r.rating !== 3) return false;
  if (r.guessed) return true;
  if (Date.now() - Date.parse(r.at) > GUESS_WINDOW_MS) return false;
  appendGuess({ id: randomUUID(), at: new Date().toISOString(), cardId, of: r.id });
  return true;
}

export function serve(port: number) {
  mkdirSync(root(), { recursive: true });
  const version = codeVersion();
  const clients = new Set<ServerResponse>();
  let timer: NodeJS.Timeout | undefined;
  watch(root(), { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => clients.forEach((c) => c.write("data: change\n\n")), 60);
  });

  const server = createServer((req, res) => {
    try {
      handle(req, res);
    } catch (e) {
      if (!res.headersSent) json(res, 500, { ok: false, error: (e as Error).message });
      else res.end();
    }
  });

  function handle(req: IncomingMessage, res: ServerResponse) {
    // Requiring JSON on POST forces a CORS preflight that other origins can't pass.
    const allowed = access({ host: req.headers.host, origin: req.headers.origin, remote: req.socket.remoteAddress });
    if (allowed === "forbidden host") return json(res, 403, { ok: false, error: allowed });
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/api/state") return json(res, 200, snapshot());
    if (url.pathname === "/api/map") return json(res, 200, { rows: codeMap() });
    if (url.pathname === "/api/version") return json(res, 200, { app: "concept-cards", version, data: root() });
    if (allowed === "forbidden origin" && req.method !== "GET") return json(res, 403, { ok: false, error: allowed });
    if (url.pathname === "/api/shutdown" && req.method === "POST" && req.headers["content-type"]?.startsWith("application/json")) {
      json(res, 200, { ok: true });
      return setTimeout(() => process.exit(0), 50);
    }
    if (url.pathname === "/api/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": hi\n\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    const tutor = /^\/api\/tutor\/([a-z0-9-]+)(?:\/(answer|dispute|flag))?$/.exec(url.pathname);
    if (tutor && !tutor[2] && req.method === "GET") return json(res, 200, forPane(state(loadEvents(tutor[1]!))));
    if (tutor?.[2] && req.method === "POST") {
      // The learner's side of a session: an answer to the open turn, a flag on it, or a dispute of a level. Everything else is the tutor's, via the CLI.
      return readJson(req, res, 65_536, (body: any) => {
        const s = tutor[1]!;
        if (!state(loadEvents(s)).topic) return json(res, 404, { ok: false, error: "no such session" });
        try {
          if (tutor[2] === "answer") append(s, { type: "answer", turn: String(body.turn ?? ""), answer: answerBody.parse(body.answer ?? {}), via: "pane", ...(body.rev !== undefined ? { rev: body.rev } : {}) });
          else if (tutor[2] === "flag") append(s, { type: "flag", turn: String(body.turn ?? ""), rev: body.rev });
          else append(s, { type: "dispute", skill: body.skill, level: body.level, reason: body.reason });
          json(res, 200, { ok: true });
        } catch (e) {
          const msg = (e as Error).message;
          json(res, /already answered|just changed|was withdrawn/.test(msg) ? 409 : 400, { ok: false, error: msg.length > 400 ? msg.slice(0, 400) : msg });
        }
      });
    }
    if (url.pathname === "/api/signal" && req.method === "POST") {
      // The learner's side outside an answer: a calibration before a deck, or a phrase sent to the tutor.
      return readJson(req, res, 16_384, (body: any) => {
        try {
          // An ask with another intent only logs a lookup the app already answered from a glossary.
          if (body?.type !== "calibrate" && body?.type !== "ask") return json(res, 400, { ok: false, error: "send {type:\"calibrate\", topic, unclear, known} or {type:\"ask\", topic, phrase, intent}" });
          if (body.cardId && !loadDeck().cards.some((c) => c.id === body.cardId)) return json(res, 400, { ok: false, error: `no card "${body.cardId}"` });
          appendSignal(body);
          json(res, 200, { ok: true });
        } catch (e) {
          json(res, 400, { ok: false, error: (e as Error).message.slice(0, 400) });
        }
      });
    }
    if (url.pathname === "/api/code-answer" && req.method === "POST") {
      return readJson(req, res, 16_384, (body) => void answerCode(body).then((r) => json(res, r.status, r.body), (e) => json(res, 500, { ok: false, error: (e as Error).message })));
    }
    if (url.pathname === "/api/code-mark" && req.method === "POST") {
      return readJson(req, res, 4096, (body) => { const r = markCode(body); json(res, r.status, r.body); });
    }
    if (url.pathname === "/api/code-flag" && req.method === "POST") {
      // After the reveal the learner can say a code question was unfair, trivial or wrong; null takes it back.
      return readJson(req, res, 4096, (body: any) => {
        const f = codeFlag.safeParse({ id: body?.id, variant: body?.variant, reason: body?.reason, at: new Date().toISOString() });
        if (!f.success) return json(res, 400, { ok: false, error: 'send {id, variant: 0 or 1, reason: "unfair", "trivial", "wrong" or null}' });
        const check = loadCodeChecks().checks.find((c) => c.id === f.data.id);
        if (!check?.questions[f.data.variant]) return json(res, 400, { ok: false, error: `no code check "${f.data.id}" with question ${f.data.variant}` });
        if (!hasAnswered(check.id, f.data.variant)) return json(res, 409, { ok: false, error: "answer the question before flagging it" });
        appendFlag(f.data);
        json(res, 200, { ok: true });
      });
    }
    if (url.pathname === "/api/guessed" && req.method === "POST") {
      // A right answer the learner says was a guess. When it points at a fresh saved review it also marks that
      // review, so replay schedules a miss; either way the tutor hears it. `undo` takes the mark back.
      return readJson(req, res, 16_384, (body: any) => {
        const card = loadDeck().cards.find((c) => c.id === body?.cardId);
        if (!card) return json(res, 400, { ok: false, error: `no card "${body?.cardId}"` });
        if (card.kind === "code") return json(res, 400, { ok: false, error: "mark a code check with /api/code-mark" });
        const r = typeof body.of === "string" ? loadReviews().find((x) => x.id === body.of && x.cardId === card.id) : undefined;
        if (r && r.rating !== 3) return json(res, 400, { ok: false, error: "only a right answer can be a guess" });
        // Only a fresh answer can be relabeled: an hour later it is a memory, not a confession.
        const fresh = !!r && Date.now() - Date.parse(r.at) <= GUESS_WINDOW_MS;
        if (body.undo === true) {
          if (r?.guessed) {
            if (!fresh) return json(res, 400, { ok: false, error: "that answer is over an hour old" });
            appendGuess({ id: randomUUID(), at: new Date().toISOString(), cardId: card.id, of: r.id, undo: true });
          }
          return json(res, 200, { ok: true, scheduled: false });
        }
        if (r?.guessed) return json(res, 200, { ok: true, scheduled: true }); // already marked: the tutor heard it once
        try {
          // Check both lines before writing either, so a refused signal never leaves the schedule changed.
          const g = fresh ? guess.parse({ id: randomUUID(), at: new Date().toISOString(), cardId: card.id, of: r!.id }) : undefined;
          const flag = signal.parse({ id: randomUUID(), at: new Date().toISOString(), type: "guessed", topic: card.topic ?? card.domain, cardId: card.id, question: String(body.question ?? "").slice(0, 200), scheduled: fresh, ...(g ? { guess: g.id } : {}) });
          if (g) appendGuess(g);
          const { id: _, at: __, ...draft } = flag;
          appendSignal(draft);
        } catch (e) {
          return json(res, 400, { ok: false, error: (e as Error).message.slice(0, 400) });
        }
        json(res, 200, { ok: true, scheduled: fresh });
      });
    }
    if (url.pathname === "/api/explained" && req.method === "POST") {
      // The learner's own words for a card's idea. A configured grader checks them; either way the tutor hears them.
      return readJson(req, res, 16_384, (body: any) => {
        if (typeof body?.cardId !== "string" || typeof body.answer !== "string" || (body.question !== undefined && typeof body.question !== "string") || (body.of !== undefined && typeof body.of !== "string")) return json(res, 400, { ok: false, error: "send cardId, question and answer as strings" });
        const card = loadDeck().cards.find((c) => c.id === body.cardId);
        if (!card) return json(res, 400, { ok: false, error: `no card "${body.cardId}"` });
        const answer = body.answer.replace(/\s+/g, " ").trim().slice(0, 600);
        if (!answer) return json(res, 400, { ok: false, error: "write an answer first" });
        const question = (body.question ?? "").slice(0, 200);
        // The learner is told the tutor has it, so success waits for the append; a failed save keeps their draft.
        const save = (g?: Grade, extra: object = {}) => {
          try {
            appendSignal({ type: "explained", topic: card.topic ?? card.domain, cardId: card.id, question, answer, ...(g ? { verdict: g.verdict, ...(g.got ? { got: g.got } : {}), ...(g.missed ? { missed: g.missed } : {}) } : {}) });
          } catch (e) {
            return json(res, 500, { ok: false, error: `couldn't save it: ${(e as Error).message}` });
          }
          let scheduled = false;
          try { scheduled = g?.verdict === "wrong" && typeof body.of === "string" && countAsGuess(card.id, body.of); } catch {}
          json(res, 200, { ok: true, graded: !!g, ...g, ...extra, ...(g ? { scheduled } : {}) });
        };
        const cmd = explainer();
        if (!cmd) return save();
        const prompt = gradePrompt({ concept: card.concept, correct: card.correct, misconceptions: card.misconceptions.map((m) => m.statement), question, answer });
        runExplainer(cmd, prompt, 45_000, 8000)
          .then(parseGrade)
          .then((g) => save(g), (e) => save(undefined, { error: (e as Error).message }));
      });
    }
    if (url.pathname === "/api/explain" && req.method === "POST") {
      return readJson(req, res, 16_384, (body: any) => {
        const intent = body?.intent;
        const phrase = typeof body?.phrase === "string" ? body.phrase.trim().slice(0, 200) : "";
        if (!["simple", "example", "why"].includes(intent) || !phrase) return json(res, 400, { ok: false, error: "send a phrase and an intent: simple, example or why" });
        const card = body.cardId ? loadDeck().cards.find((c) => c.id === body.cardId) : undefined;
        const topic = card?.topic ?? card?.domain ?? (typeof body.topic === "string" ? body.topic : "");
        if (!topic) return json(res, 400, { ok: false, error: "send a cardId or a topic" });
        const context = typeof body.context === "string" ? body.context.slice(0, 600) : undefined;
        // Asking is a signal too: a phrase the learner had to look up is a gap the tutor should probe.
        try { appendSignal({ type: "ask", topic, cardId: card?.id, phrase, intent, context }); } catch (e) {
          return json(res, 500, { ok: false, error: `couldn't save the lookup: ${(e as Error).message.slice(0, 200)}` });
        }
        const pinned = listSessions().find((x) => x.topic === topic)?.terms ?? [];
        const glossed = lookup(mergeTerms(card?.terms, pinned), phrase);
        if (glossed) return json(res, 200, { ok: true, text: intent === "example" ? glossed.example : intent === "why" ? glossed.why ?? glossed.plain : glossed.plain, from: "glossary" });
        const cmd = explainer();
        if (!cmd) return json(res, 501, { ok: false, error: "no explainer is set up" });
        runExplainer(cmd, explainPrompt({ phrase, intent, concept: card?.concept, correct: card?.correct, context }))
          .then((text) => json(res, 200, { ok: true, text, from: "model" }))
          .catch((e) => json(res, 502, { ok: false, error: (e as Error).message }));
      });
    }
    if (url.pathname === "/api/review" && req.method === "POST") {
      // A review is a few hundred bytes; stop a runaway body before it fills memory.
      return readJson(req, res, 16_384, (body) => {
        try {
          // The server owns the clock: a client can't backdate a review to bend the schedule.
          const r = review.parse({ id: randomUUID(), ...(body as object), at: new Date().toISOString() });
          const deck = loadDeck();
          const reviews = deck.reviews;
          // Stored reviews only: the deck's list holds synthetic nudge ids too, and "I guessed" points at the client's own id.
          if (loadReviews().some((x) => x.id === r.id)) return json(res, 200, { ok: true, duplicate: true });
          const card = deck.cards.find((c) => c.id === r.cardId);
          if (!card) return json(res, 400, { ok: false, error: `no card "${r.cardId}"` });
          if (r.misconception && !card.misconceptions.some((m) => m.id === r.misconception)) return json(res, 400, { ok: false, error: `card has no misconception "${r.misconception}"` });
          if (card.kind === "code") return json(res, 400, { ok: false, error: "a code check is answered in words: /api/code-answer" });
          // Two panes can hold the same due card; only the first answer may move the schedule.
          const st = statusOf(r.cardId, reviews);
          const now = new Date(r.at);
          // A term a miss elsewhere just made due (scheduled, no answer of its own yet) still takes the first answer a pane loaded as "new".
          // It is saved and capped as a review, which is what it now is.
          if (r.mode === "learn" && st.kind === "scheduled" && st.reps === 0) r.mode = "review";
          const eligible = r.mode === "learn" ? st.kind === "new" : st.kind === "scheduled" && st.due <= now;
          if (!eligible) return json(res, 409, { ok: false, error: `card is not ${r.mode === "learn" ? "new" : "due"}` });
          // The cap is a count of today's reviews. Checking membership in today's ordered list instead would refuse a
          // card a running review already holds whenever a nudge moves a term ahead of it.
          // A topic's room for new terms holds wherever the answer comes from, not only in the queue the deck offers.
          if (r.mode === "learn" && card.kind === "term" && (newTermsToday(deck.cards, reviews, now).get(card.topic ?? card.domain) ?? 0) >= NEW_TERMS_CAP)
            return json(res, 429, { ok: false, error: "today's new terms for this topic are done" });
          if (r.mode === "review") {
            const q = queue(deck.cards, reviews, now);
            if (card.kind === "term" ? q.termsReviewedToday >= TERM_DAILY_CAP : q.reviewedToday >= DAILY_CAP) return json(res, 429, { ok: false, error: "daily review cap reached" });
          }
          appendReview(r);
          json(res, 200, { ok: true });
        } catch (e) {
          json(res, 400, { ok: false, error: (e as Error).message });
        }
      });
    }
    const index = join(dist, "index.html");
    if (!statSync(index, { throwIfNoEntry: false })?.isFile()) {
      res.writeHead(503, { "content-type": "text/plain" });
      return res.end("concept-cards: the app isn't built. Run `pnpm build` in the repo, or `cards open`, which builds it.\n");
    }
    const file = join(dist, url.pathname);
    if (!file.startsWith(dist + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
      res.writeHead(200, HTML_HEADERS);
      return res.end(page(readFileSync(index, "utf8")));
    }
    const immutable = url.pathname.startsWith("/assets/");
    const type = MIME[extname(file)] ?? "application/octet-stream";
    res.writeHead(200, { ...(type === "text/html" ? HTML_HEADERS : { "content-type": type }), "cache-control": immutable ? "public, max-age=31536000, immutable" : type === "text/html" ? "no-store" : "no-cache" });
    res.end(type === "text/html" ? page(readFileSync(file, "utf8")) : readFileSync(file));
  }

  server.listen(port, "127.0.0.1");
  return server;
}

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, readdirSync, statSync, watch, mkdirSync } from "node:fs";
import { join, extname, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { loadCards, loadReviews, appendReview, review, root } from "./store.ts";
import { queue, statusOf } from "./schedule.ts";
import { append, listSessions, loadEvents, state, answer as answerBody } from "./session.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "../dist");

declare const __BUILD_ID__: string | undefined;
// Identifies the running code, so `cards open` can tell when a server holds an older build.
// The published bundle carries a build id; a checkout uses the newest source change.
export function codeVersion(): string {
  if (typeof __BUILD_ID__ !== "undefined") return __BUILD_ID__;
  return String(Math.max(...readdirSync(here).map((f) => statSync(join(here, f)).mtimeMs)));
}
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

export function snapshot(now = new Date()) {
  const { cards, invalid } = loadCards();
  const sessions = listSessions();
  const reviews = loadReviews();
  const q = queue(cards, reviews, now);
  return {
    cards,
    invalid,
    status: Object.fromEntries(cards.map((c) => [c.id, statusOf(c.id, reviews)])),
    queue: { due: q.due.map((c) => c.id), overflow: q.overflow, fresh: q.fresh.map((c) => c.id), reviewedToday: q.reviewedToday },
    sessions,
  };
}
export type Snapshot = ReturnType<typeof snapshot>;

// "<" is escaped so card text can never close the script tag.
const page = (html: string) =>
  // A replacer function, not a string: card text can hold "$&" or "$$", which a replacement string would expand.
  html.replace('<div id="root"></div>', () => `<div id="root"></div><script id="snap" type="application/json">${JSON.stringify(snapshot()).replace(/</g, "\\u003c")}</script>`);

const HTML_HEADERS = { "content-type": "text/html", "cache-control": "no-store", "content-security-policy": "frame-ancestors 'none'", "x-frame-options": "DENY" };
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
    then(parsed);
  });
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
    // Only this machine's pages may talk to the server: a Host check stops DNS rebinding,
    // and requiring JSON on POST forces a CORS preflight that other origins can't pass.
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (host !== "127.0.0.1" && host !== "localhost") return json(res, 403, { ok: false, error: "forbidden host" });
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/api/state") return json(res, 200, snapshot());
    if (url.pathname === "/api/version") return json(res, 200, { app: "concept-cards", version, data: root() });
    const foreign = !!req.headers.origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.origin);
    if (foreign && req.method !== "GET") return json(res, 403, { ok: false, error: "forbidden origin" });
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
    const tutor = /^\/api\/tutor\/([a-z0-9-]+)(?:\/(answer|dispute))?$/.exec(url.pathname);
    if (tutor && !tutor[2] && req.method === "GET") return json(res, 200, state(loadEvents(tutor[1]!)));
    if (tutor?.[2] && req.method === "POST") {
      // The learner's side of a session: an answer to the open turn, or a dispute of a level. Everything else is the tutor's, via the CLI.
      return readJson(req, res, 65_536, (body: any) => {
        const s = tutor[1]!;
        if (!state(loadEvents(s)).topic) return json(res, 404, { ok: false, error: "no such session" });
        try {
          if (tutor[2] === "answer") append(s, { type: "answer", turn: String(body.turn ?? ""), answer: answerBody.parse(body.answer ?? {}), via: "pane" });
          else append(s, { type: "dispute", skill: body.skill, level: body.level, reason: body.reason });
          json(res, 200, { ok: true });
        } catch (e) {
          const msg = (e as Error).message;
          json(res, /already answered/.test(msg) ? 409 : 400, { ok: false, error: msg.length > 400 ? msg.slice(0, 400) : msg });
        }
      });
    }
    if (url.pathname === "/api/review" && req.method === "POST") {
      // A review is a few hundred bytes; stop a runaway body before it fills memory.
      return readJson(req, res, 16_384, (body) => {
        try {
          // The server owns the clock: a client can't backdate a review to bend the schedule.
          const r = review.parse({ id: randomUUID(), ...(body as object), at: new Date().toISOString() });
          const reviews = loadReviews();
          if (reviews.some((x) => x.id === r.id)) return json(res, 200, { ok: true, duplicate: true });
          const card = loadCards().cards.find((c) => c.id === r.cardId);
          if (!card) return json(res, 400, { ok: false, error: `no card "${r.cardId}"` });
          if (r.misconception && !card.misconceptions.some((m) => m.id === r.misconception)) return json(res, 400, { ok: false, error: `card has no misconception "${r.misconception}"` });
          // Two panes can hold the same due card; only the first answer may move the schedule.
          const st = statusOf(r.cardId, reviews);
          const now = new Date(r.at);
          const eligible = r.mode === "learn" ? st.kind === "new" : st.kind === "scheduled" && st.due <= now;
          if (!eligible) return json(res, 409, { ok: false, error: `card is not ${r.mode === "learn" ? "new" : "due"}` });
          if (r.mode === "review") {
            const { cards } = loadCards();
            if (!queue(cards, reviews, now).due.some((c) => c.id === r.cardId)) return json(res, 409, { ok: false, error: "daily review cap reached" });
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

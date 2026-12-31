// The feed's order and the server's door for Tailscale Serve.
import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { feedEnd, feedQueue, feedTopics, NEW_MAX, WILD_MAX, type FeedInput } from "../src/feed.ts";
import { access, serve } from "../src/server.ts";

const card = (id: string, topic: string) => ({ id, topic, domain: "d" });
const NOW = new Date("2026-12-15T12:00:00Z");
const past = { kind: "scheduled" as const, due: "2026-12-14T12:00:00Z" };
const later = { kind: "scheduled" as const, due: "2026-12-20T12:00:00Z" };
const input = (): FeedInput => ({
  cards: [card("d1", "A"), card("d2", "A"), card("d3", "B"), card("n1", "A"), card("n2", "B"), card("w1", "A"), card("w2", "B"), card("later", "A")],
  status: { d1: past, d2: past, d3: past, n1: { kind: "new" }, n2: { kind: "new" }, w1: later, w2: later, later: { kind: "new" } },
  due: ["d1", "d2", "d3"],
  fresh: ["n1", "n2"],
});

describe("feedQueue", () => {
  it("interleaves due, new and wildcards, two due checks for each of the others, topics taking turns", () => {
    const q = feedQueue(input(), { now: NOW, seed: "day" });
    expect(q.slice(0, 4).map((x) => x.kind)).toEqual(["due", "new", "due", "wild"]);
    // Due checks alternate topics: A, B, then A again.
    expect(q.filter((x) => x.kind === "due").map((x) => x.id)).toEqual(["d1", "d3", "d2"]);
    expect(q.map((x) => x.id).sort()).toEqual(["d1", "d2", "d3", "n1", "n2", "w1", "w2"]);
  });

  it("never offers a new card the schedule is holding back, and keeps wildcards to learned cards", () => {
    const q = feedQueue(input(), { now: NOW, seed: "day" });
    expect(q.some((x) => x.id === "later")).toBe(false);
    expect(q.filter((x) => x.kind === "wild").map((x) => x.id).sort()).toEqual(["w1", "w2"]);
  });

  it("filters by topic, skips snoozed cards, and caps wildcards", () => {
    expect(feedQueue(input(), { now: NOW, seed: "day", topic: "B" }).map((x) => x.id).sort()).toEqual(["d3", "n2", "w2"]);
    expect(feedQueue(input(), { now: NOW, seed: "day", skip: new Set(["d1", "w1"]) }).some((x) => x.id === "d1" || x.id === "w1")).toBe(false);
    const many: FeedInput = { cards: Array.from({ length: 20 }, (_, i) => card(`w${i}`, "A")), status: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`w${i}`, later])), due: [], fresh: [] };
    expect(feedQueue(many, { now: NOW, seed: "day" })).toHaveLength(WILD_MAX);
  });

  it("holds a few new cards a round, and the next round, which skips the answered ones, brings the rest", () => {
    const ids = Array.from({ length: 7 }, (_, i) => `n${i}`);
    const lots: FeedInput = { cards: ids.map((id) => card(id, "A")), status: Object.fromEntries(ids.map((id) => [id, { kind: "new" as const }])), due: [], fresh: ids };
    expect(NEW_MAX).toBe(3);
    const first = feedQueue(lots, { now: NOW, seed: "day" });
    expect(first.map((x) => x.id)).toEqual(ids.slice(0, NEW_MAX));
    const next = feedQueue(lots, { now: NOW, seed: "day", skip: new Set(first.map((x) => x.id)) });
    expect(next.map((x) => x.id)).toEqual(ids.slice(NEW_MAX, NEW_MAX * 2));
  });

  it("offers Keep going whenever another round has cards, even when he snoozed this whole round", () => {
    expect(feedEnd({ empty: true, more: true })).toBe("more");
    expect(feedEnd({ empty: false, more: true })).toBe("more");
    expect(feedEnd({ empty: false, more: false })).toBe("done");
    expect(feedEnd({ empty: true, more: false })).toBe("nothing");
  });

  it("leaves a card that is due but over today's cap out, rather than offering it as practice", () => {
    const capped = input();
    capped.cards.push(card("over", "A"));
    capped.status.over = past; // due, but the queue's daily cap left it out of `due`
    expect(feedQueue(capped, { now: NOW, seed: "day" }).some((x) => x.id === "over")).toBe(false);
  });

  it("never offers a queued card twice, even when the clock it is given runs behind the server's", () => {
    const behind = new Date("2026-12-13T12:00:00Z"); // every due card looks "due later" from here
    const ids = feedQueue(input(), { now: behind, seed: "day" }).map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(feedQueue(input(), { now: behind, seed: "day" }).filter((x) => x.kind === "wild").map((x) => x.id).sort()).toEqual(["w1", "w2"]);
  });

  it("gives a chip to every topic with a card, even one whose only card the wildcard cap left out", () => {
    const many: FeedInput = { cards: Array.from({ length: 8 }, (_, i) => card(`w${i}`, `T${i}`)), status: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`w${i}`, later])), due: [], fresh: [] };
    expect(feedQueue(many, { now: NOW, seed: "day" })).toHaveLength(WILD_MAX);
    expect(feedTopics(many, { now: NOW, seed: "day" })).toHaveLength(8);
  });

  it("keeps the same order for the same day, so the feed doesn't reshuffle under him", () => {
    expect(feedQueue(input(), { now: NOW, seed: "Mon" })).toEqual(feedQueue(input(), { now: NOW, seed: "Mon" }));
    expect(feedTopics(input(), { now: NOW, seed: "Mon" })).toEqual(["A", "B"]);
  });
});

describe("access", () => {
  const tail = "my-mac.tail0000.ts.net:4517";
  it("lets this machine's pages in", () => {
    expect(access({ host: "127.0.0.1:4517", remote: "127.0.0.1" })).toBe("ok");
    expect(access({ host: "localhost:4517", origin: "http://localhost:4518", remote: "::1" })).toBe("ok");
  });
  it("lets Tailscale Serve in: a tailnet name on a loopback connection, and a page from that same name", () => {
    expect(access({ host: tail, origin: `https://${tail}`, remote: "127.0.0.1" })).toBe("ok");
    expect(access({ host: tail, origin: `https://${tail}`, remote: "::ffff:127.0.0.1" })).toBe("ok");
  });
  it("refuses a tailnet name that didn't come through the loopback proxy", () => {
    expect(access({ host: tail, remote: "100.105.67.64" })).toBe("forbidden host");
  });
  it("refuses foreign hosts and foreign origins, another tailnet's included", () => {
    expect(access({ host: "evil.example", remote: "127.0.0.1" })).toBe("forbidden host");
    expect(access({ host: "attacker.ts.net.evil.example", remote: "127.0.0.1" })).toBe("forbidden host");
    expect(access({ host: tail, origin: "https://evil.example", remote: "127.0.0.1" })).toBe("forbidden origin");
    expect(access({ host: tail, origin: "https://other.tailabcd.ts.net", remote: "127.0.0.1" })).toBe("forbidden origin");
    expect(access({ host: tail, origin: `http://${tail}`, remote: "127.0.0.1" })).toBe("forbidden origin");
    expect(access({ host: "127.0.0.1:4517", origin: `https://${tail}`, remote: "127.0.0.1" })).toBe("forbidden origin");
  });
});

describe("the server behind Tailscale Serve", () => {
  beforeEach(() => { process.env.CONCEPT_CARDS_DIR = mkdtempSync(join(tmpdir(), "cc-feed-")); });
  const call = (port: number, path: string, headers: Record<string, string>, method = "GET") =>
    new Promise<number>((ok, fail) => {
      const r = request({ host: "127.0.0.1", port, path, method, headers }, (res) => { res.resume(); ok(res.statusCode!); });
      r.on("error", fail);
      r.end(method === "POST" ? "{}" : undefined);
    });

  it("answers a proxied tailnet request and refuses a foreign Host or Origin with 403", async () => {
    const server = serve(0);
    await new Promise((ok) => server.once("listening", ok));
    const port = (server.address() as { port: number }).port;
    const tail = `my-mac.tail0000.ts.net:${port}`;
    try {
      expect(await call(port, "/api/version", { host: tail })).toBe(200);
      expect(await call(port, "/api/version", { host: "evil.example" })).toBe(403);
      const json = { host: tail, "content-type": "application/json" };
      // A proxied page may write (400: the empty review is refused on its merits, past the door).
      expect(await call(port, "/api/review", { ...json, origin: `https://${tail}` }, "POST")).toBe(400);
      expect(await call(port, "/api/review", { ...json, origin: "https://evil.example" }, "POST")).toBe(403);
      expect(await call(port, "/api/review", { ...json, origin: "https://other.tailabcd.ts.net" }, "POST")).toBe(403);
    } finally {
      server.close();
    }
  });
});

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { JSONUIProvider, Renderer } from "@json-render/react";
import type { Card, Spec } from "../src/card.ts";
import type { Snapshot } from "../src/server.ts";
import { registry } from "./registry.tsx";
import { BeatContext, type Answer, type Mode } from "./beat.ts";

type Route = { name: "deck" } | { name: "card"; id: string; all: boolean } | { name: "review" };
const parse = (h: string): Route => {
  const m = /^#\/card\/([\w-]+)(\/all)?/.exec(h);
  if (m) return { name: "card", id: m[1]!, all: !!m[2] };
  return h.startsWith("#/review") ? { name: "review" } : { name: "deck" };
};

function useSnapshot() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const load = useCallback(() => fetch("/api/state").then((r) => r.json()).then(setSnap), []);
  useEffect(() => {
    load();
    const es = new EventSource("/api/events");
    es.onmessage = () => load();
    // Time passing makes cards due without any file changing, so also refresh on focus, on navigation and every few minutes.
    const onShow = () => document.visibilityState === "visible" && load();
    addEventListener("focus", onShow);
    addEventListener("hashchange", load);
    document.addEventListener("visibilitychange", onShow);
    const tick = setInterval(load, 5 * 60_000);
    return () => {
      es.close();
      removeEventListener("focus", onShow);
      removeEventListener("hashchange", load);
      document.removeEventListener("visibilitychange", onShow);
      clearInterval(tick);
    };
  }, [load]);
  return snap;
}

function useRoute() {
  const [route, setRoute] = useState(() => parse(location.hash));
  useEffect(() => {
    const on = () => { setRoute(parse(location.hash)); window.scrollTo(0, 0); };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

// The review id is made here, so a retry after a dropped connection can't log the answer twice.
async function postReview(cardId: string, mode: Mode, a: Answer) {
  const body = JSON.stringify({ id: crypto.randomUUID(), cardId, mode, rating: a.correct ? 3 : 1, optionIndex: a.optionIndex, misconception: a.misconception });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("/api/review", { method: "POST", headers: { "content-type": "application/json" }, body });
      if (res.ok || res.status === 409) return; // 409: another pane already counted this card
    } catch {}
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  console.error("concept-cards: review not saved", body);
  dispatchEvent(new CustomEvent("review-failed"));
}

function SaveError() {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const on = () => setFailed(true);
    addEventListener("review-failed", on);
    return () => removeEventListener("review-failed", on);
  }, []);
  if (!failed) return null;
  return (
    <div role="alert" className="rise fixed inset-x-4 bottom-4 z-20 mx-auto max-w-[640px] rounded-lg border border-miss/40 bg-surface px-3.5 py-2.5 text-[13px] text-fg">
      Your last answer wasn't saved, so it won't count toward the schedule. Check that <code className="font-mono">cards serve</code> is running.
    </div>
  );
}

const relDay = (iso: string | Date) => {
  const d = Math.round((new Date(iso).getTime() - Date.now()) / 86_400_000);
  return d <= 0 ? "today" : d === 1 ? "tomorrow" : `in ${d} days`;
};

export function App() {
  const snap = useSnapshot();
  const route = useRoute();
  if (!snap) return null;
  const byId = new Map(snap.cards.map((c) => [c.id, c]));
  return (
    <>
      {/* The query container gives cqw = page width without the scrollbar, for the full-bleed header. */}
      <div className="@container/page">
        <div className="gutter mx-auto max-w-[620px]">
          {route.name === "deck" && <Deck snap={snap} />}
          {route.name === "card" && (byId.get(route.id)
            ? route.all ? <AllBeats card={byId.get(route.id)!} /> : <CardRoute key={route.id} card={byId.get(route.id)!} snap={snap} />
            : <Missing id={route.id} />)}
          {route.name === "review" && <Review snap={snap} />}
        </div>
      </div>
      <SaveError />
    </>
  );
}

function Bar({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <header className="sticky top-0 z-10 border-b border-line bg-canvas/85 backdrop-blur-md" style={{ marginInline: "calc(50% - 50cqw)" }}>
      <div className="gutter mx-auto flex h-12 max-w-[620px] items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 text-[13px]">{children}</div>
        <div className={`shrink-0 whitespace-nowrap text-[12px] text-fg-3 [overflow-wrap:normal] ${typeof right === "string" ? "max-w-[45%] truncate max-[300px]:hidden" : ""}`}>{right}</div>
      </div>
    </header>
  );
}

const Back = () => <a href="#/" className="press -ml-1.5 shrink-0 whitespace-nowrap rounded-md px-1.5 py-1 text-fg-3 hover:text-fg">Deck</a>;
const Crumb = ({ text }: { text: string }) => (
  <>
    <span className="shrink-0 text-fg-3">/</span>
    <span className="min-w-0 truncate text-fg-2 [overflow-wrap:normal]">{text}</span>
  </>
);

function Deck({ snap }: { snap: Snapshot }) {
  const { due, fresh } = snap.queue;
  const byId = new Map(snap.cards.map((c) => [c.id, c]));
  const meta = (id: string) => {
    const s = snap.status[id]!;
    if (s.kind !== "scheduled") return fresh.includes(id) ? "new" : "";
    return due.includes(id) ? (s.lapses ? `missed ${s.lapses}×` : "due") : relDay(s.due);
  };
  // Cards group by the tutoring topic they came from; the topic touched most recently comes first.
  const topics = new Map<string | undefined, Card[]>();
  for (const c of [...snap.cards].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
    topics.set(c.topic, [...(topics.get(c.topic) ?? []), c]);
  }
  return (
    <>
      <Bar right={due.length > 0 && <a href="#/review" className="press rounded-lg bg-fg px-3 py-1.5 text-[13px] font-medium text-canvas hover:opacity-90">Review {due.length}</a>}>
        <span className="font-medium">Concept cards</span>
      </Bar>
      <div className="pb-16 pt-7">
        {snap.cards.length === 0 && <p className="wrap-pretty mt-16 text-center text-fg-3">No cards yet. When a tutoring session finds an idea you're missing, it lands here.</p>}
        <Group title="Due" ids={due} byId={byId} meta={meta} due />
        {[...topics].map(([t, cs]) => <Group key={t ?? ""} title={t ?? "No topic"} ids={cs.map((c) => c.id)} byId={byId} meta={meta} isDue={(id) => due.includes(id)} />)}
        {snap.invalid.length > 0 && (
          <p className="mt-10 text-[13px] text-miss">{snap.invalid.length} card file{snap.invalid.length > 1 ? "s" : ""} failed validation. Run <code className="font-mono">cards validate</code>.</p>
        )}
      </div>
    </>
  );
}

// Due cards sit in their own accent panel at the top, so they read as today's work, not one more list.
function Group({ title, ids, byId, meta, due = false, isDue }: { title: string; ids: string[]; byId: Map<string, Card>; meta: (id: string) => string; due?: boolean; isDue?: (id: string) => boolean }) {
  if (!ids.length) return null;
  return (
    <section className={due ? "-mx-2.5 mb-9 rounded-xl border border-accent/35 bg-accent-soft px-2.5 pb-1.5 pt-3" : "mb-8"}>
      <h2 className={`mb-1 text-[12px] font-medium ${due ? "text-accent" : "text-fg-3"}`}>
        {due && <span className="mb-px mr-1.5 inline-block size-1.5 rounded-full bg-accent align-middle" aria-hidden />}
        {title}<span className="tnum whitespace-nowrap"> · {ids.length}</span>
      </h2>
      <ul>
        {ids.map((id) => {
          const c = byId.get(id)!;
          return (
            <li key={id}>
              <a href={`#/card/${id}`} className={`press -mx-2.5 flex items-baseline justify-between gap-4 rounded-lg px-2.5 py-2.5 max-[300px]:flex-col max-[300px]:gap-0.5 ${due ? "hover:bg-accent-soft" : "hover:bg-surface"}`}>
                <span className="block min-w-0 font-medium line-clamp-2">{c.concept}</span>
                <span className={`tnum shrink-0 text-[12px] ${isDue?.(id) ? "text-accent" : "text-fg-3"} ${due ? "max-w-[40%] truncate [overflow-wrap:normal]" : ""} ${due || meta(id) === "new" ? "max-[300px]:hidden" : ""}`}>{due ? (c.topic ?? "") : meta(id)}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function beatSpec(spec: Spec, key: string): Spec {
  return { root: "__beat", elements: { __beat: { type: "Beats", props: {}, children: [key] }, [key]: spec.elements[key]! } };
}

// One beat per screen. Continue unlocks when the beat on screen says it's done.
// Beats already seen stay mounted (hidden), so Back returns to them as he left them.
function Player({ card, keys, mode, onAnswer, after }: { card: Card; keys: string[]; mode: Mode; onAnswer: (a: Answer) => void; after?: ReactNode }) {
  const [i, setI] = useState(0);
  const [reached, setReached] = useState(0);
  const [done, setDone] = useState<boolean[]>([]);
  const ctxs = useMemo(() => keys.map((_, n) => ({
    card, mode, onAnswer,
    ready: (d: boolean) => setDone((prev) => (prev[n] === d ? prev : Object.assign([...prev], { [n]: d }))),
  })), [keys, card, mode, onAnswer]);
  const isReady = !!done[i];
  const last = i === keys.length - 1;
  const go = useCallback((n: number) => {
    setI(n);
    setReached((r) => Math.max(r, n));
    window.scrollTo(0, 0);
  }, []);
  const next = useCallback(() => {
    if (isReady && !last) go(i + 1);
  }, [isReady, last, i, go]);
  const nextBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isReady && !last) nextBtn.current?.focus({ preventScroll: true });
  }, [isReady, last, i]);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === "Enter" && !(e.target as HTMLElement).closest("button,input")) next();
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [next]);
  return (
    <div className="flex min-h-[calc(100dvh-3rem)] flex-col">
      {keys.length > 1 && (
        <div className="flex gap-1 pt-5" aria-label={`Beat ${i + 1} of ${keys.length}`}>
          {keys.map((k, n) => <span key={k} className={`h-[3px] flex-1 rounded-full transition-colors duration-300 ${n <= i ? "bg-fg/80" : "bg-line-strong"}`} />)}
        </div>
      )}
      <JSONUIProvider registry={registry}>
        {keys.slice(0, reached + 1).map((k, n) => (
          <div key={k} hidden={n !== i} className="rise flex-1 pt-9">
            <BeatContext.Provider value={{ ...ctxs[n]!, active: n === i }}>
              <Renderer spec={beatSpec(card.spec, k) as never} registry={registry} />
            </BeatContext.Provider>
            {n === i && last && isReady && after}
          </div>
        ))}
      </JSONUIProvider>
      {(keys.length > 1 && !last) || i > 0 ? (
        <div className={`${last ? "" : "sticky bottom-0 bg-gradient-to-t from-canvas via-canvas to-canvas/0"} bleed mt-8 flex items-center justify-between gap-2 pb-6 pt-6`}>
          <button type="button" onClick={() => go(Math.max(0, i - 1))} className={`press -ml-2 rounded-lg px-2 py-2 text-[13px] text-fg-3 hover:text-fg ${i === 0 ? "invisible max-[300px]:hidden" : ""}`}>Back</button>
          {!last && (
            <button ref={nextBtn} type="button" onClick={next} disabled={!isReady}
              className="press ml-auto min-w-0 whitespace-nowrap rounded-lg bg-fg px-4 py-2 text-[14px] [overflow-wrap:normal] min-[300px]:px-5 font-medium text-canvas transition-opacity disabled:opacity-20 max-[300px]:flex-1">
              Continue <span className="ml-1 font-mono text-[11px] opacity-60 max-[300px]:hidden">↵</span>
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}

const beatKeys = (spec: Spec) => spec.elements[spec.root]?.children ?? [];
const checkKey = (spec: Spec) => beatKeys(spec).at(-1)!;

function Provenance({ card }: { card: Card }) {
  return (
    <footer className="rise mt-12 space-y-5 border-t border-line pt-6 text-[13px]">
      <div>
        <div className="mb-1.5 font-medium text-fg-3">From</div>
        <div className="select-all font-mono text-[11.5px] text-fg-3 [overflow-wrap:anywhere]">{card.evidence.source}</div>
      </div>
      <div>
        <div className="mb-1.5 font-medium text-fg-3">Sources</div>
        <ul className="space-y-1">
          {card.sources.map((s) => (
            <li key={s.url}><a href={s.url} target="_blank" rel="noreferrer" className="text-fg-2 underline decoration-line-strong underline-offset-[3px] hover:text-fg hover:decoration-fg-3">{s.label}</a></li>
          ))}
        </ul>
      </div>
    </footer>
  );
}

// A due card is a review: the check comes first, so the lesson can't prompt the answer.
// Decided once on arrival; answering refreshes the snapshot, and the screen must not switch under him.
function CardRoute({ card, snap }: { card: Card; snap: Snapshot }) {
  const [due] = useState(() => snap.queue.due.includes(card.id));
  return due ? <Review snap={snap} only={card.id} /> : <CardPage card={card} snap={snap} />;
}

function CardPage({ card, snap }: { card: Card; snap: Snapshot }) {
  const st = snap.status[card.id]!;
  const due = snap.queue.due.includes(card.id);
  // Only the first attempt moves the schedule here; due cards go through Review, and replaying is practice.
  const counts = useRef(st.kind === "new");
  const onAnswer = useCallback((a: Answer) => {
    if (counts.current) postReview(card.id, st.kind === "new" ? "learn" : "review", a);
    counts.current = false;
  }, [card.id, st.kind]);
  return (
    <>
      <Bar right={st.kind === "scheduled" && !due ? `Next review ${relDay(st.due)}` : (card.topic ?? card.domain)}>
        <Back /><Crumb text={card.concept} />
      </Bar>
      <Player card={card} keys={beatKeys(card.spec)} mode={st.kind === "new" ? "learn" : "review"} onAnswer={onAnswer} after={<Provenance card={card} />} />
    </>
  );
}

// Reviews rotate through the card's check and its retests, so the same wording doesn't come back each time.
function reviewCard(card: Card, reps: number): Card {
  const retests = card.retests ?? [];
  const v = reps % (retests.length + 1);
  if (!v) return card;
  const key = checkKey(card.spec);
  const el = card.spec.elements[key]!;
  return { ...card, spec: { ...card.spec, elements: { ...card.spec.elements, [key]: { ...el, props: { ...retests[v - 1]!, role: "check" } } } } };
}

function Review({ snap, only }: { snap: Snapshot; only?: string }) {
  const [ids] = useState(only ? [only] : snap.queue.due);
  const [i, setI] = useState(0);
  const [results, setResults] = useState<boolean[]>([]);
  const [replay, setReplay] = useState(false);
  const byId = new Map(snap.cards.map((c) => [c.id, c]));
  // Which question each card asks is fixed on arrival, so a save (which bumps reps) can't swap it mid-answer.
  const [reps] = useState(() => Object.fromEntries(ids.map((id) => { const st = snap.status[id]; return [id, st?.kind === "scheduled" ? st.reps : 0]; })));
  const base = ids[i] ? byId.get(ids[i]!) : undefined;
  const card = useMemo(() => base && reviewCard(base, reps[base.id] ?? 0), [base, reps]);
  const answered = results.length > i;
  const onAnswer = useCallback((a: Answer) => {
    if (!card) return;
    postReview(card.id, "review", a);
    setResults((r) => [...r, a.correct]);
  }, [card]);

  if (!card) {
    const right = results.filter(Boolean).length;
    return (
      <>
        <Bar><Back /><Crumb text="Review" /></Bar>
        <div className="rise mt-20 text-center">
          <div className="tnum text-big font-semibold tracking-[-0.03em]">{right}/{results.length}</div>
          <p className="mt-1 text-fg-2">{!results.length ? "Nothing due." : only ? "Reviewed." : "Done for today."}</p>
          <a href="#/" className="press mt-6 inline-block rounded-lg border border-line px-3.5 py-1.5 text-[13px] hover:border-line-strong">Back to deck</a>
        </div>
      </>
    );
  }
  return (
    <>
      <Bar right={<span className="tnum">{i + 1} of {ids.length}</span>}><Back /><Crumb text={card.concept} /></Bar>
      <Player key={card.id} card={card} keys={[checkKey(card.spec)]} mode="review" onAnswer={onAnswer}
        after={answered && (
          <div className="rise mt-8 flex items-center justify-between gap-3">
            <button type="button" onClick={() => setReplay(!replay)} className="text-[13px] text-fg-3 hover:text-fg">{replay ? "Hide the card" : "Replay the card"}</button>
            <button type="button" autoFocus onClick={() => { setI(i + 1); setReplay(false); window.scrollTo(0, 0); }}
              className="press whitespace-nowrap rounded-lg bg-fg px-4 py-2 text-[14px] [overflow-wrap:normal] min-[300px]:px-5 font-medium text-canvas hover:opacity-90">
              {i + 1 < ids.length ? "Next card" : "Finish"} <span className="ml-1 font-mono text-[11px] opacity-60 max-[300px]:hidden">↵</span>
            </button>
          </div>
        )} />
      {answered && replay && <BeatStack card={card} keys={beatKeys(card.spec).slice(0, -1)} />}
    </>
  );
}

// Beats stacked on one page, nothing gated and nothing logged: for replaying a card or reviewing its design.
function BeatStack({ card, keys, labels = false }: { card: Card; keys: string[]; labels?: boolean }) {
  const ctx = useMemo(() => ({ card, mode: "learn" as Mode, ready: () => {}, onAnswer: () => {}, active: false }), [card]);
  return (
    <BeatContext.Provider value={ctx}>
      <JSONUIProvider registry={registry}>
        {keys.map((k, n) => (
          <div key={k} className="rise border-b border-line py-10 [&:has(+footer)]:border-b-0">
            {labels && <div className="mb-6 font-mono text-[11px] text-fg-3">{n + 1} · {card.spec.elements[k]!.type}</div>}
            <Renderer spec={beatSpec(card.spec, k) as never} registry={registry} />
          </div>
        ))}
      </JSONUIProvider>
    </BeatContext.Provider>
  );
}

function AllBeats({ card }: { card: Card }) {
  return (
    <>
      <Bar right="all beats"><Back /><Crumb text={card.concept} /></Bar>
      <BeatStack card={card} keys={beatKeys(card.spec)} labels />
      <Provenance card={card} />
    </>
  );
}

function Missing({ id }: { id: string }) {
  return (
    <>
      <Bar><Back /></Bar>
      <p className="mt-16 text-center text-fg-3">No card called <code className="font-mono">{id}</code>.</p>
    </>
  );
}

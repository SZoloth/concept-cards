import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type FC, type ReactNode } from "react";
import type { Card, Spec } from "../src/card.ts";
import type { Snapshot } from "../src/server.ts";
import { beats, derived } from "./registry.tsx";
import { BeatContext, LocalGrader, type Action, type Answer, type Mode } from "./beat.ts";
import { go, here, useKeys, Pill, Key, Top, transition, type Btn } from "./chrome.tsx";
import { Kicker } from "./registry.tsx";
import { Tutor } from "./Tutor.tsx";
import { Feed, defaultFeedMode, type FeedMode } from "./Feed.tsx";
import { MapPage } from "./code.tsx";
import { count } from "./code-text.ts";
import { MethodAgain, MethodRow, withMethod } from "./method.tsx";
import type { Method } from "../src/methods.ts";
import { deckOrder, inTopic, opensAsReview, splitTopic } from "../src/order.ts";
import { revealed } from "../src/scenario.ts";
import { postGuessed, postJson, postReview, reviewCard, savesInFlight } from "./reviews.ts";
import { ScenarioList, ScenarioRow, ScenarioSheet } from "./scenario.tsx";
import { DeeperList, DeeperRow, DeeperSheet } from "./deeper.tsx";
import { SelectionBar, TermSheet, TermsButton, TermsProvider, logLookup, useTermSheet } from "./terms.tsx";
import { cardGlossary, mergeTerms, type Term } from "../src/glossary.ts";

type Route = { name: "deck" } | { name: "feed"; mode: FeedMode } | { name: "card"; id: string; all: boolean } | { name: "review" } | { name: "tutor"; slug: string } | { name: "map" };
const parse = (full: string): Route => {
  const h = splitTopic(full).hash;
  const m = /^#\/card\/([\w-]+)(\/all)?/.exec(h);
  if (m) return { name: "card", id: m[1]!, all: !!m[2] };
  const t = /^#\/tutor\/([a-z0-9-]+)/.exec(h);
  if (t) return { name: "tutor", slug: t[1]! };
  const f = /^#\/feed(?:\/(snap|timeline))?/.exec(h);
  if (f) return { name: "feed", mode: (f[1] as FeedMode | undefined) ?? defaultFeedMode() };
  if (h.startsWith("#/map")) return { name: "map" };
  return h.startsWith("#/review") ? { name: "review" } : { name: "deck" };
};

const booted: Snapshot | null = (() => {
  try { return JSON.parse(document.getElementById("snap")?.textContent || "null"); } catch { return null; }
})();

const DUE_RECHECK_MS = 5 * 60_000;

function useSnapshot() {
  const [snap, setSnap] = useState<Snapshot | null>(booted);
  const load = useCallback(() => fetch("/api/state").then((r) => r.json()).then(setSnap), []);
  useEffect(() => {
    if (!booted) load();
    const es = new EventSource("/api/events");
    es.onopen = () => { load(); dispatchEvent(new Event("cc-change")); };
    es.onmessage = () => { load(); dispatchEvent(new Event("cc-change")); };
    addEventListener("review-settled", load);
    const onShow = () => document.visibilityState === "visible" && load();
    addEventListener("focus", onShow);
    document.addEventListener("visibilitychange", onShow);
    const recheckDue = setInterval(load, DUE_RECHECK_MS);
    return () => {
      es.close();
      removeEventListener("focus", onShow);
      removeEventListener("review-settled", load);
      document.removeEventListener("visibilitychange", onShow);
      clearInterval(recheckDue);
    };
  }, [load]);
  return snap;
}


function useRoute() {
  const [route, setRoute] = useState(() => parse(location.hash));
  useEffect(() => {
    const on = () => transition(parse(location.hash).name === "deck" ? "back" : "fwd", () => { setRoute(parse(location.hash)); window.scrollTo(0, 0); });
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

function SaveError() {
  const [failed, setFailed] = useState<"failed" | "capped" | null>(null);
  useEffect(() => {
    const on = () => setFailed("failed");
    const capped = () => setFailed("capped");
    addEventListener("review-failed", on);
    addEventListener("review-capped", capped);
    return () => { removeEventListener("review-failed", on); removeEventListener("review-capped", capped); };
  }, []);
  if (!failed) return null;
  return (
    <div role="alert" className="rise fixed inset-x-4 top-[calc(env(safe-area-inset-top)+16px)] z-30 mx-auto max-w-[640px] rounded-2xl bg-raised px-4 py-3 text-[13px] text-fg shadow-[inset_0_0_0_1px_var(--wrong)]">
      {failed === "capped"
        ? "Today's limit for this kind of card is reached, so that answer didn't count. It comes back tomorrow."
        : <>Your last answer wasn't saved, so it won't count toward the schedule. Check that <code className="font-mono">cards serve</code> is running.</>}
    </div>
  );
}

const relDay = (iso: string | Date) => {
  const d = Math.round((new Date(iso).getTime() - Date.now()) / 86_400_000);
  return d <= 0 ? "today" : d === 1 ? "tomorrow" : `in ${d} days`;
};


/** The deck cut down to one topic, or the whole deck: what is due, new and scheduled all come from the cut. */
const EMPTY: Snapshot["queue"] = { due: [], overflow: 0, fresh: [], reviewedToday: 0, termsReviewedToday: 0 };
function cut(snap: Snapshot, topic?: string): Snapshot {
  if (topic === undefined) return snap;
  const cards = snap.cards.filter((c) => topicOf(c) === topic);
  return { ...snap, cards, invalid: [], queue: own(snap.topics, topic) ?? EMPTY, sessions: snap.sessions.filter((x) => x.topic === topic), status: Object.fromEntries(cards.map((c) => [c.id, snap.status[c.id]!])) };
}

/** What comes after this screen. With a topic it stops where the topic does: another topic's cards never follow. */
const nextUp = (snap: Snapshot, skip: string[] = [], topic?: string) => {
  const { queue } = cut(snap, topic);
  const done = [...skip, ...savesInFlight];
  const due = queue.due.filter((id) => !done.includes(id));
  if (due.length) return { hash: inTopic("#/review", topic), label: `Review ${due.length}` };
  const id = queue.fresh.find((id) => !done.includes(id));
  return id ? { hash: inTopic(`#/card/${id}`, topic), label: "Next card" } : null;
};

export function App() {
  const all = useSnapshot();
  const route = useRoute();
  const { topic } = splitTopic(location.hash);
  const snap = useMemo(() => all && cut(all, topic), [all, topic]);
  const [help, setHelp] = useState(false);
  const closeHelp = useCallback(() => setHelp(false), []);
  useKeys({
    "?": () => setHelp((h) => !h),
    Escape: () => (help ? setHelp(false) : go(route.name === "deck" ? "#/" : here("#/"))),
  });
  if (!snap) return null;
  const byId = new Map(snap.cards.map((c) => [c.id, c]));
  const card = route.name === "card" ? byId.get(route.id) : undefined;
  return (
    <>
      <main className={route.name === "feed" ? "[view-transition-name:beat]" : `gutter mx-auto pt-[env(safe-area-inset-top)] [view-transition-name:beat] ${route.name === "tutor" ? "max-w-[760px]" : "max-w-[640px]"}`}>
        {route.name === "deck" && <Deck snap={snap} topic={topic} />}
        {route.name === "feed" && <Feed snap={snap} mode={route.mode} />}
        {route.name === "card" && (card ? (route.all ? <Explainable key={card.id} snap={snap} card={card} why><AllBeats card={card} method={methodOf(snap, card)} /></Explainable> : <CardRoute key={card.id} card={card} snap={snap} />) : <Missing id={route.id} />)}
        {route.name === "map" && <MapPage />}
        {route.name === "review" && <Review key={topic ?? ""} snap={snap} topic={topic} />}
        {route.name === "tutor" && <Tutor key={route.slug} slug={route.slug} cardTerms={topicTerms(snap, snap.sessions.find((x) => x.slug === route.slug)?.topic ?? "")} unclear={own(snap.calibration, snap.sessions.find((x) => x.slug === route.slug)?.topic ?? "")?.unclear} />}
      </main>
      {help && <KeyHelp close={closeHelp} route={route.name} />}
      <SaveError />
    </>
  );
}



function Deck({ snap, topic }: { snap: Snapshot; topic?: string }) {
  const { due, fresh } = snap.queue;
  const byId = new Map(snap.cards.map((c) => [c.id, c]));
  const meta = (id: string) => {
    const s = snap.status[id]!;
    // A new term or code check past today's room waits; its row shows when, and doesn't open.
    if (s.kind !== "scheduled") return fresh.includes(id) ? "new" : byId.get(id)?.kind ? "tomorrow" : "";
    return s.lapses ? `${relDay(s.due)} · missed ${s.lapses}×` : relDay(s.due);
  };
  const kindOf = (id: string) => byId.get(id)?.kind;
  const hasCode = snap.cards.some((c) => c.kind === "code");
  const topics = new Map<string, { title?: string; code: boolean; cards: Card[] }>();
  // Within a topic, its idea cards (newest first), then its term cards.
  // Code checks group by repository, apart from a tutoring topic of the same name; an explained one is finished and leaves.
  for (const c of deckOrder(snap.cards)) {
    if (due.includes(c.id) || snap.status[c.id]!.kind === "done") continue;
    const code = c.kind === "code", key = `${code}:${c.topic ?? ""}`;
    const g = topics.get(key) ?? { title: c.topic, code, cards: [] };
    topics.set(key, { ...g, cards: [...g.cards, c] });
  }
  const up = nextUp(snap, [], topic);
  const freshOf = (kind?: Card["kind"]) => fresh.filter((id) => kindOf(id) === kind).length;
  const freshLine = ([["idea", freshOf()], ["term", freshOf("term")], ["code check", freshOf("code")]] as const).filter(([, n]) => n)
    .map(([word, n], i) => (i ? count(n, word).toLowerCase() : count(n, `new ${word}`))).join(", ") + ".";
  const [line1, line2] = due.length
    ? [`${count(due.length, "card")} to review.`, fresh.length ? freshLine : ""]
    : fresh.length ? [freshLine, "Nothing due."]
    : snap.queue.overflow ? ["Done for today.", `${count(snap.queue.overflow, "card")} waiting for tomorrow.`]
    : snap.cards.length ? ["All caught up.", nextDue(snap)] : ["No cards yet.", ""];
  const step = (d: number) => {
    const rows = [...document.querySelectorAll<HTMLAnchorElement>("a[data-row]")];
    const at = rows.indexOf(document.activeElement as HTMLAnchorElement);
    rows[at < 0 ? (d > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + d))]?.focus();
  };
  useKeys({
    j: () => step(1), ArrowDown: (e) => { e.preventDefault(); step(1); },
    k: () => step(-1), ArrowUp: (e) => { e.preventDefault(); step(-1); },
    Enter: (e) => { if (!(e.target as HTMLElement).closest("a,button") && up) go(up.hash); },
    r: () => { if (due.length) go(here("#/review")); },
    f: () => { if (!topic && snap.cards.length) go("#/feed"); },
    m: () => { if (!topic && hasCode) go("#/map"); },
  });
  return (
    <div className="pb-40 pt-[max(40px,9vh)]">
      <div className="-my-3 flex items-center justify-between gap-3 text-[13px] text-fg-3">
        <span className="min-w-0 truncate">{topic ?? new Date().toLocaleDateString("en-US", { weekday: "long" })}</span>
        {topic !== undefined && <a href="#/" className="press -mr-2 flex h-11 shrink-0 items-center rounded-full px-2 hover:text-fg">All topics<kbd className="ml-1.5 max-[440px]:hidden">esc</kbd></a>}
        {topic === undefined && snap.cards.length > 0 && (
          <span className="-mr-2 flex shrink-0">
            {hasCode && <a href="#/map" className="press flex h-11 items-center rounded-full px-2 hover:text-fg">Map<kbd className="ml-1.5 max-[440px]:hidden">m</kbd></a>}
            <a href="#/feed" className="press flex h-11 items-center rounded-full px-2 hover:text-fg">Feed<kbd className="ml-1.5 max-[440px]:hidden">f</kbd></a>
          </span>
        )}
      </div>
      <h1 className="wrap-balance mt-2 text-big font-semibold leading-[1.02] tracking-[-0.045em] max-[300px]:text-head">
        {line1}{line2 && <><br /><span className="text-fg-3">{line2}</span></>}
      </h1>
      {snap.cards.length === 0 && <p className="wrap-pretty mt-6 text-fg-2">When a tutoring session finds an idea you're missing, it lands here as a card.</p>}
      <div className="mt-12">
        <Sessions sessions={snap.sessions} />
        <Group title="Due" ids={due} byId={byId} meta={() => ""} lit={() => true} sub={(c) => (topic === undefined ? c.topic : undefined)} />
        {[...topics].map(([key, { title: t, code, cards: cs }]) => <Group key={key} title={topic === undefined ? t ?? "No topic" : code ? "Code" : "Cards"} href={topic === undefined && t !== undefined ? inTopic("#/", t) : undefined} ids={cs.map((c) => c.id)} byId={byId} meta={meta} lit={(id) => fresh.includes(id)}
          waits={(id) => !!byId.get(id)?.kind && snap.status[id]?.kind === "new" && !fresh.includes(id)} />)}
      </div>
      {snap.invalid.length > 0 && (
        <p className="mt-10 text-[13px] text-miss">{snap.invalid.length} card file{snap.invalid.length > 1 ? "s" : ""} failed validation. Run <code className="font-mono">cards validate</code>.</p>
      )}
      {snap.cards.length > 0 && <p className="mt-10 text-[12px] text-fg-3 max-[440px]:hidden"><kbd>j</kbd> <kbd>k</kbd> to move · <kbd>?</kbd> for keys</p>}
      <Pill primary={up ? { label: <>{due.length ? up.label : "Begin"}<Key k="↵" /></>, run: () => go(up.hash) } : undefined} />
    </div>
  );
}

function Sessions({ sessions }: { sessions: Snapshot["sessions"] }) {
  if (!sessions.length) return null;
  return (
    <section className="mb-9">
      <h2 className="mb-2 text-[12.5px] font-medium text-fg-3">Tutoring</h2>
      <ul className="rows-end">
        {sessions.map((x) => (
          <li key={x.slug}>
            <a data-row href={here(`#/tutor/${x.slug}`)} className="press bleed flex items-center gap-3.5 border-t border-line py-3.5 hover:bg-surface focus-visible:rounded-none focus-visible:bg-surface focus-visible:outline-none">
              <span className={`size-2 shrink-0 rounded-full ${x.open ? "bg-accent shadow-[0_0_10px_var(--accent)]" : "bg-line-strong"}`} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 block text-[16.5px] font-medium leading-snug tracking-[-0.01em]">{x.topic}</span>
                {x.open && <span className="mt-0.5 block text-[13px] text-accent">Your turn</span>}
              </span>
              <span className="tnum shrink-0 text-[12.5px] text-fg-3 max-[300px]:hidden">{Math.round(x.overall * 100)}%</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function nextDue(snap: Snapshot) {
  const next = Object.values(snap.status).flatMap((s) => (s.kind === "scheduled" ? [new Date(s.due).getTime()] : [])).sort((a, b) => a - b)[0];
  return next ? `Next review ${relDay(new Date(next))}.` : "";
}

function Group({ title, href, ids, byId, meta, lit, sub, waits }: { title: string; href?: string; ids: string[]; byId: Map<string, Card>; meta: (id: string) => string; lit: (id: string) => boolean; sub?: (c: Card) => string | undefined; waits?: (id: string) => boolean }) {
  if (!ids.length) return null;
  return (
    <section className="mb-9">
      <h2 className={`mb-2 text-[12.5px] font-medium ${title === "Due" ? "text-accent" : "text-fg-3"}`}>{href ? <a href={href} className="press -my-3 inline-flex min-h-11 items-center gap-1.5 hover:text-fg">{title}<span aria-hidden>›</span></a> : title}</h2>
      <ul className="rows-end">
        {ids.map((id) => {
          const c = byId.get(id)!;
          const on = lit(id);
          const Row = waits?.(id) ? "div" : "a";
          return (
            <li key={id}>
              <Row {...(Row === "a" ? { "data-row": true, href: here(`#/card/${id}`) } : { "aria-disabled": true })} className={`bleed flex items-center gap-3.5 border-t border-line py-3.5 ${Row === "a" ? "press hover:bg-surface focus-visible:rounded-none focus-visible:bg-surface focus-visible:outline-none" : "opacity-60"}`}>
                <span className={`size-2 shrink-0 rounded-full ${on ? "bg-accent shadow-[0_0_10px_var(--accent)]" : "bg-line-strong"}`} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 block text-[16.5px] font-medium leading-snug tracking-[-0.01em]">
                    {c.kind && <span className="mr-2 align-[1px] text-[12px] font-normal tracking-normal text-fg-3">{c.kind === "term" ? "Term" : "Code"}</span>}{c.concept}
                  </span>
                  {sub?.(c) && <span className="mt-0.5 block truncate text-[13px] text-fg-3 [overflow-wrap:normal]">{sub(c)}</span>}
                </span>
                {meta(id) && <span className={`tnum shrink-0 text-[12.5px] max-[300px]:hidden ${on ? "text-accent" : "text-fg-3"}`}>{meta(id)}</span>}
              </Row>
            </li>
          );
        })}
      </ul>
    </section>
  );
}


export const topicOf = (card: Card) => card.topic ?? card.domain;
// Topic-keyed snapshot data is read with own-property lookups: a topic may be called "constructor".
export const own = <T,>(o: Record<string, T>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined);
/** A card's glossary: its own terms first, then its topic's (see cardGlossary).
 *  A term card never glosses its own term: the popover would give the answer away. */
export const cardTerms = (snap: Snapshot, card: Card) =>
  cardGlossary(card, own(snap.glossary, topicOf(card)), snap.cards.filter((c) => !c.kind && c.id !== card.id && topicOf(c) === topicOf(card)))
    .filter((t) => card.kind !== "term" || t.term.toLowerCase() !== card.concept.toLowerCase());
/** A topic's glossary across the session and every card in it, for the calibration before its first card. */
const topicTerms = (snap: Snapshot, topic: string) => mergeTerms(own(snap.glossary, topic), ...snap.cards.filter((c) => topicOf(c) === topic).map((c) => c.terms));

/** Terms, the selection bar and the term sheet around anything that shows card text. */
function Explainable({ snap, card, children, why: whyFirst = false }: { snap: Snapshot; card: Card; children: ReactNode; why?: boolean }) {
  const [sheet, setSheet] = useState(false);
  // A term's why waits until the card stops asking (the Player says when); the page with every beat shows it all.
  const [why, setWhy] = useState(whyFirst);
  const terms = useMemo(() => cardTerms(snap, card), [snap, card]);
  const topic = topicOf(card);
  const close = useCallback(() => setSheet(false), []);
  useTermSheet(terms.length > 0, setSheet);
  // Selected code is being read or copied: no bar to look a phrase up, and none that could give the answer away.
  if (card.kind === "code") return <>{children}</>;
  return (
    <TermsProvider terms={terms} unclear={own(snap.calibration, topic)?.unclear} why={why} onLookup={(t) => logLookup(topic, t.term, card.id)}>
      <RevealWhy.Provider value={setWhy}><LocalGrader.Provider value={snap.explain}><div data-explainable>{children}</div></LocalGrader.Provider></RevealWhy.Provider>
      <SelectionBar cardId={card.id} topic={topic} explain={snap.explain} tutorLive={snap.sessions.some((x) => x.topic === topic)} />
      {sheet && <TermSheet close={close} />}
    </TermsProvider>
  );
}

const RevealWhy = createContext<(on: boolean) => void>(() => {});


/** The library method a card names; undefined when it names none, or one the library no longer has. */
export const methodOf = (snap: Snapshot, card: Card) => (card.method ? own(snap.methods, card.method) : undefined);

export const beatKeys = (spec: Spec) => spec.elements[spec.root]?.children ?? [];
export const checkKey = (spec: Spec) => beatKeys(spec).at(-1)!;

export function Beat({ card, k }: { card: Card; k: string }) {
  const el = card.spec.elements[k];
  const C = el && ((beats as Record<string, FC<{ props: unknown }> | undefined>)[el.type] ?? derived[el.type]);
  return C ? <C props={el.props} /> : null;
}

/** A code check names its change on the screen itself, so the bar says which repository. */
const barTitle = (card: Card) => (card.kind === "code" ? topicOf(card) : card.concept);

type Done = { primary: { label: ReactNode; run: () => void; tone?: "ok" }; secondary?: { label: ReactNode; run: () => void }; note?: ReactNode };

/** top: what stands in for the bar with the way back to the deck. */
export function Player({ card, keys, mode, onAnswer, onMark, done, below, title, terms = 0, method, top }: { card: Card; keys: string[]; mode: Mode; onAnswer: (a: Answer) => void; onMark?: (right: boolean) => void; done: Done; below?: ReactNode; title: string; terms?: number; method?: Method; top?: ReactNode }) {
  const [i, setI] = useState(0);
  const [mountedThrough, setMountedThrough] = useState(0);
  const [ready, setReady] = useState<boolean[]>([]);
  const [actions, setActions] = useState<Action[]>([]);
  const guessed = useCallback((a: Answer, q: string, undo?: boolean) => postGuessed(card.id, a, q, undo), [card.id]);
  const ctxs = useMemo(() => keys.map((_, n) => ({
    card, mode, onAnswer, onMark, guessed,
    ready: (d: boolean) => setReady((prev) => (prev[n] === d ? prev : Object.assign([...prev], { [n]: d }))),
    action: (a: Action) => setActions((prev) => (prev[n] === a ? prev : Object.assign([...prev], { [n]: a }))),
  })), [keys, card, mode, onAnswer, onMark, guessed]);
  const isReady = !!ready[i];
  const last = i === keys.length - 1;
  const act = actions[i];
  const move = useCallback((n: number) => {
    transition(n > i ? "fwd" : "back", () => {
      setI(n);
      setMountedThrough((r) => Math.max(r, n));
      window.scrollTo(0, 0);
    });
  }, [i]);
  const own = isReady ? null : act; // the beat's own act, until it is done
  const forward = () => {
    if (own && "run" in own) { if (!own.even) own.run(); }
    else if (isReady && !last) move(i + 1);
    else if (isReady && last) done.primary.run();
  };
  const back = () => { if (i > 0) move(i - 1); };
  const primaryRef = useRef<HTMLButtonElement>(null);
  // Once the card stops asking, a term's why may show, and stays shown: he has seen the answer.
  const revealWhy = useContext(RevealWhy);
  const open = revealed(card, keys, i, isReady);
  // The card's workday walk-through and its long explanation, once they can't give an answer away.
  const day = open ? card.scenario : undefined, deep = open ? card.deeper : undefined;
  useEffect(() => { if (open) revealWhy(true); }, [open, revealWhy]);
  const [sheet, setSheet] = useState<"day" | "deep" | null>(null);
  const closeSheet = useCallback(() => setSheet(null), []);
  const inField = (e: KeyboardEvent) => !!(e.target as HTMLElement).closest("input");
  const controlCanAct = (e: KeyboardEvent, sel: string) => { const t = (e.target as HTMLElement).closest<HTMLButtonElement>(sel); return !!t && !t.disabled && t !== primaryRef.current; };
  useKeys({
    // A toggle (a Matrix cell) takes Space; Enter runs the pill's act, as on every other beat.
    Enter: (e) => { if (!e.repeat && !controlCanAct(e, "button:not([aria-pressed]),a") && !(e.target as HTMLElement).closest("[data-stack]")) { e.preventDefault(); forward(); } },
    " ": (e) => { if (!e.repeat && !controlCanAct(e, "button,a,input:not([type=range])") && !(e.target as HTMLElement).closest("[data-stack]")) { e.preventDefault(); forward(); } },
    Backspace: () => back(),
    ArrowLeft: (e) => { if (!inField(e)) back(); },
    ArrowRight: (e) => { if (!inField(e) && isReady && !last) move(i + 1); },
    t: () => { if (day) setSheet("day"); },
    d: () => { if (deep) setSheet("deep"); },
  });
  const primary: Btn = last && isReady
    ? { ...done.primary, label: <>{done.primary.label}<Key k="↵" /></>, ref: primaryRef }
    : own?.even && "run" in own ? { label: own.label, run: own.run }
    : { label: <>{own && "run" in own ? own.label : own && "hint" in own ? own.hint : "Continue"}<Key k="↵" /></>, run: forward, disabled: !isReady && !(own && "run" in own), ref: primaryRef };
  const secondary = act?.other ? act.other : last && isReady && done.secondary ? done.secondary : i > 0 ? { label: "Back", run: back } : undefined;
  // Focus moves to the pill when a beat is done, unless the learner is steering a control with the keys
  // (a slider, a tab or a radio): taking focus then would send their next arrow to the beat order instead.
  useEffect(() => {
    const busy = (document.activeElement as HTMLElement | null)?.closest?.('input,textarea,[role="tab"],[role="radio"]');
    if (isReady && !busy) primaryRef.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
  }, [isReady, i]);
  return (
    <div className="pb-40">
      {top ?? <Top title={title} step={i} of={keys.length} extra={terms > 0 && <TermsButton />} />}
      {keys.slice(0, mountedThrough + 1).map((k, n) => (
        <div key={k} hidden={n !== i} className="pt-[max(28px,5vh)]">
          {n === keys.length - 1 && method && <MethodRow m={method} />}
          <BeatContext.Provider value={{ ...ctxs[n]!, active: n === i }}>
            <Beat card={card} k={k} />
          </BeatContext.Provider>
          {n === i && day && <ScenarioRow className="mt-10" scenario={day} open={() => setSheet("day")} />}
          {n === i && deep && <DeeperRow className={day ? "-mt-px" : "mt-10"} deeper={deep} open={() => setSheet("deep")} />}
          {n === i && last && isReady && below}
        </div>
      ))}
      {sheet === "day" && day && <ScenarioSheet scenario={day} close={closeSheet} />}
      {sheet === "deep" && deep && <DeeperSheet deeper={deep} close={closeSheet} />}
      <Pill primary={primary} secondary={secondary} even={own?.even} note={act?.note ?? (last && isReady ? done.note : undefined)} />
    </div>
  );
}

function Provenance({ card }: { card: Card }) {
  return (
    <footer className="rise mt-14 space-y-5 text-[13px]">
      <div>
        <div className="mb-1.5 text-fg-3">From</div>
        <div className="select-all font-mono text-[11.5px] text-fg-3 [overflow-wrap:anywhere]">{card.evidence.source}</div>
      </div>
      <div>
        <div className="mb-1.5 text-fg-3">Sources</div>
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
  const [due] = useState(() => opensAsReview(snap, card));
  return due ? <Review snap={snap} only={card.id} topic={topicOf(card)} /> : <CardPage card={card} snap={snap} />;
}

function CardPage({ card: stored, snap }: { card: Card; snap: Snapshot }) {
  // The method is fixed on arrival: a library edit mid-card must not shift the screens under him.
  const [method] = useState(() => methodOf(snap, stored));
  const card = useMemo(() => withMethod(stored, method), [stored, method]);
  const st = snap.status[card.id]!;
  const firstAttemptPending = useRef(st.kind === "new");
  const [right, setRight] = useState(false);
  const onAnswer = useCallback((a: Answer) => {
    if (firstAttemptPending.current) postReview(card.id, st.kind === "new" ? "learn" : "review", a);
    firstAttemptPending.current = false;
    setRight(a.correct);
  }, [card.id, st.kind]);
  const up = nextUp(snap, [card.id], topicOf(card));
  const tone = right ? ("ok" as const) : undefined;
  const done: Done = {
    primary: up ? { label: up.label, run: () => go(up.hash), tone } : { label: "Done", run: () => go(here("#/")), tone },
    note: st.kind === "scheduled" && card.kind !== "code" ? `Back ${relDay(st.due)}` : undefined,
  };
  // Before the first card of a topic, he says which of its terms he couldn't explain. Decided on arrival, like due.
  const [calibrate, setCalibrate] = useState(() => {
    if (st.kind !== "new" || card.kind) return [] as Term[];
    const seen = new Set(own(snap.calibration, topicOf(card))?.seen ?? []);
    // This card's own terms first, so the cap never drops the ones he is about to meet.
    return mergeTerms(card.terms, topicTerms(snap, topicOf(card))).filter((t) => !seen.has(t.term.toLowerCase())).slice(0, 12);
  });
  if (calibrate.length) return <Calibrate topic={topicOf(card)} terms={calibrate} done={() => transition("fwd", () => { setCalibrate([]); window.scrollTo(0, 0); })} />;
  return (
    <Explainable snap={snap} card={card}>
      <Player card={card} title={barTitle(card)} keys={beatKeys(card.spec)} mode={st.kind === "new" ? "learn" : "review"} onAnswer={onAnswer} onMark={setRight} done={done} below={card.kind ? undefined : <>{method && <MethodAgain m={method} />}<Provenance card={card} /></>} method={method} terms={cardTerms(snap, card).length} />
    </Explainable>
  );
}

// Diagnose before drilling: a deck that leans on terms he can't explain turns its questions into guesses.
// Enter with nothing tapped means he knows them all; tapped terms get a short primer, and the tutor hears about them.
function Calibrate({ topic, terms, done }: { topic: string; terms: Term[]; done: () => void }) {
  const [unclear, setUnclear] = useState<Set<string>>(new Set());
  const [primer, setPrimer] = useState(false);
  const toggle = (t: string) => setUnclear((u) => { const n = new Set(u); n.has(t) ? n.delete(t) : n.add(t); return n; });
  const save = () => postJson("/api/signal", { type: "calibrate", topic, unclear: [...unclear], known: terms.map((t) => t.term).filter((t) => !unclear.has(t)) }).catch(() => {});
  const next = () => {
    if (primer) return done();
    save();
    if (unclear.size) transition("fwd", () => { setPrimer(true); window.scrollTo(0, 0); });
    else done();
  };
  useKeys({
    Enter: (e) => { if (!(e.target as HTMLElement).closest("button:not([aria-pressed]),a")) { e.preventDefault(); next(); } }, // a term toggle takes Space
    ...(primer ? {} : Object.fromEntries(terms.slice(0, 9).map((t, i) => [String(i + 1), () => toggle(t.term)]))),
  });
  const picked = terms.filter((t) => unclear.has(t.term));
  return (
    <div className="pb-40">
      <Top title={topic} />
      {!primer ? (
        <section className="pt-[max(28px,5vh)]">
          <Kicker>Before you start</Kicker>
          <h1 className="wrap-balance text-head font-semibold leading-[1.15] tracking-[-0.03em]">Tap any term you couldn't explain to a friend.</h1>
          <p className="wrap-pretty mt-3 text-[15px] text-fg-2">These cards lean on them. Guessing past a term looks like knowing it.</p>
          <div className="mt-8 flex flex-wrap gap-2" role="group" aria-label="Terms">
            {terms.map((t, i) => {
              const on = unclear.has(t.term);
              return (
                <button key={t.term} type="button" aria-pressed={on} onClick={() => toggle(t.term)}
                  className={`press rounded-full px-3.5 py-2 text-[15px] ${on ? "bg-accent-soft text-accent shadow-[inset_0_0_0_1px_var(--accent)]" : "text-fg shadow-[inset_0_0_0_1px_var(--line-strong)] hover:bg-surface"}`}>
                  {t.term}{i < 9 && <kbd className="ml-2 max-[440px]:hidden">{i + 1}</kbd>}
                </button>
              );
            })}
          </div>
        </section>
      ) : (
        <section className="pt-[max(28px,5vh)]">
          <Kicker>Primer</Kicker>
          <h1 className="wrap-balance text-head font-semibold leading-[1.15] tracking-[-0.03em]">{picked.length === 1 ? "One term, in plain words." : `${picked.length} terms, in plain words.`}</h1>
          <dl className="mt-7 border-b border-line">
            {picked.map((t) => (
              <div key={t.term} className="rise border-t border-line py-4">
                <dt className="text-[16px] font-semibold">{t.term}</dt>
                <dd className="wrap-pretty mt-1 text-[16px] leading-snug">{t.plain}</dd>
                <dd className="wrap-pretty mt-2 text-[14.5px] leading-snug text-fg-2"><span className="mr-1.5 text-[12px] font-medium text-fg-3">For example</span>{t.example}</dd>
                {t.contrast && <dd className="wrap-pretty mt-1.5 text-[14.5px] leading-snug text-fg-2"><span className="mr-1.5 text-[12px] font-medium text-fg-3">Not the same as</span>{t.contrast}</dd>}
              </div>
            ))}
          </dl>
          <p className="mt-5 text-[13px] text-fg-3">They stay underlined in the cards. Your tutor will check them.</p>
        </section>
      )}
      <Pill primary={{ label: <>{primer ? "Start" : unclear.size ? `Explain ${unclear.size}` : "I know these"}<Key k="↵" /></>, run: next }} />
    </div>
  );
}

function Review({ snap, only, topic }: { snap: Snapshot; only?: string; topic?: string }) {
  const [ids] = useState(only ? [only] : snap.queue.due.filter((id) => !savesInFlight.has(id)));
  const [i, setI] = useState(0);
  const [results, setResults] = useState<boolean[]>([]);
  const [replay, setReplay] = useState(false);
  const byId = new Map(snap.cards.map((c) => [c.id, c]));
  // Which question each card asks is fixed on arrival, so a save (which bumps reps) can't swap it mid-answer.
  const [reps] = useState(() => Object.fromEntries(ids.map((id) => { const st = snap.status[id]; return [id, st?.kind === "scheduled" ? st.reps : 0]; })));
  const base = ids[i] ? byId.get(ids[i]!) : undefined;
  const card = useMemo(() => base && reviewCard(base, reps[base.id] ?? 0), [base, reps]);
  const onAnswer = useCallback((a: Answer) => {
    if (!card) return;
    postReview(card.id, "review", a);
    setResults((r) => [...r, a.correct]);
  }, [card]);
  const onMark = useCallback((right: boolean) => setResults((r) => Object.assign([...r], { [i]: right })), [i]);

  if (!card) {
    const right = results.filter(Boolean).length;
    const marked = results.filter((r) => r !== undefined).length; // a code check left before its grade came has no result here
    const up = nextUp(snap, ids, topic);
    const learn = up && up.label === "Next card" ? up : null;
    return (
      <div className="pb-40 pt-[max(40px,14vh)] text-center">
        {marked > 0 && <div className="rise tnum text-big font-semibold leading-none tracking-[-0.045em]">{right}<span className="text-fg-3">/{marked}</span></div>}
        <p className="rise mt-3 text-fg-2">{!marked ? (ids.length ? "Done." : "Nothing due.") : only ? "Reviewed." : topic ? `Done with ${topic}.` : "Done for today."}</p>
        <Pill primary={learn ? { label: <>{learn.label}<Key k="↵" /></>, run: () => go(learn.hash) } : { label: <>Deck<Key k="↵" /></>, run: () => go(here("#/")) }}
          secondary={learn ? { label: "Deck", run: () => go(here("#/")) } : undefined} />
        <EnterTo hash={learn?.hash ?? here("#/")} />
      </div>
    );
  }
  const answered = results.length > i;
  const method = methodOf(snap, card);
  const done: Done = {
    primary: { label: i + 1 >= ids.length ? "Finish" : "Next card", run: () => transition("fwd", () => { setI(i + 1); setReplay(false); window.scrollTo(0, 0); }), tone: answered && results[i] ? "ok" : undefined },
    secondary: card.kind === "code" ? undefined : { label: replay ? "Hide card" : "Replay card", run: () => setReplay((r) => !r) },
  };
  return (
    <Explainable key={card.id} snap={snap} card={card}>
      <Player card={card} title={`${i + 1} of ${ids.length} · ${barTitle(card)}`} keys={[checkKey(card.spec)]} mode="review" onAnswer={onAnswer} onMark={onMark} done={done}
        method={method} below={answered && <>{replay && <BeatStack card={card} keys={beatKeys(card.spec).slice(0, -1)} />}{method && <MethodAgain m={method} />}</>} terms={cardTerms(snap, card).length} />
    </Explainable>
  );
}

function EnterTo({ hash }: { hash: string }) {
  useKeys({ Enter: (e) => { if (!(e.target as HTMLElement).closest("a,button")) go(hash); } });
  return null;
}

function BeatStack({ card, keys, labels = false }: { card: Card; keys: string[]; labels?: boolean }) {
  return (
    <div data-stack>
      {keys.map((k, n) => (
        <div key={k} className="rise border-b border-line py-12 last:border-b-0 flat">
          {labels && <div className="mb-6 font-mono text-[11px] text-fg-3">{n + 1} · {card.spec.elements[k]!.type}</div>}
          <Stacked card={card} k={k} />
        </div>
      ))}
    </div>
  );
}

function Stacked({ card, k }: { card: Card; k: string }) {
  const [act, setAct] = useState<Action>(null);
  const ctx = useMemo(() => ({ card, mode: "learn" as Mode, ready: () => {}, action: setAct, onAnswer: () => {}, active: false }), [card]);
  return (
    <BeatContext.Provider value={ctx}>
      <Beat card={card} k={k} />
      {act && "run" in act && <button type="button" onClick={act.run} className="press mt-6 rounded-full bg-fg px-5 py-2 text-[14px] font-semibold text-canvas">{act.label}</button>}
    </BeatContext.Provider>
  );
}

function AllBeats({ card: stored, method }: { card: Card; method?: Method }) {
  const card = withMethod(stored, method);
  return (
    <div className="pb-24">
      <Top title={`${card.concept} · all beats`} />
      <BeatStack card={card} keys={beatKeys(card.spec)} labels />
      {method && <MethodAgain m={method} />}
      {card.scenario && <ScenarioList scenario={card.scenario} />}
      {card.deeper && <DeeperList deeper={card.deeper} />}
      {!card.kind && <Provenance card={card} />}
    </div>
  );
}

function Missing({ id }: { id: string }) {
  return (
    <div className="pb-40">
      <Top title="" />
      <p className="mt-16 text-center text-fg-3">No card called <code className="font-mono">{id}</code>.</p>
      <Pill primary={{ label: "Deck", run: () => go("#/") }} />
    </div>
  );
}

const KEYS: Record<Route["name"], [string, string][]> = {
  deck: [["j k  ↑ ↓", "move"], ["↵", "open, or begin"], ["r", "review due cards"], ["f", "feed"], ["m", "map of explained code"]],
  map: [["esc", "deck"]],
  feed: [["j k  ↑ ↓", "next or previous card"], ["1–4", "answer"], ["← →", "steps of the card in view"], ["m", "flip the belief and what happens"], ["g", "say a right answer was a guess"], ["v", "switch Snap and Timeline"], ["esc", "deck"]],
  card: [["↵  space", "continue, or the beat's next step"], ["← ⌫", "back a beat"], ["→", "next beat"], ["1–4", "answer"], ["space", "toggle a focused cell"], ["g", "say a right answer was a guess"], ["i", "terms on this card"], ["e x w a", "on selected text: explain, example, why here, ask tutor"], ["m", "flip the belief and what happens, or the two cases"], ["t", "the idea on a workday, once offered"], ["d", "go deeper, once offered"], ["← →", "move a focused slider"], ["esc", "deck"]],
  review: [["1–4", "answer"], ["g", "say a right answer was a guess"], ["i", "terms on this card"], ["t", "the idea on a workday, after you answer"], ["d", "go deeper, after you answer"], ["↵", "next card"], ["esc", "deck"]],
  tutor: [["↵", "send (⇧↵ for a new line)"], ["1–5", "pick an option"], ["← →", "steps of a lesson, once one has the focus"], ["d", "go deeper on the feedback"], ["r", "what happened last time, once shown"], ["i", "terms in this session"], ["esc", "deck"]],
};
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);
function KeyHelp({ close, route }: { close: () => void; route: Route["name"] }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const on = (e: KeyboardEvent) => {
      e.stopImmediatePropagation();
      if (SCROLL_KEYS.has(e.key)) return; // the list scrolls on a short screen
      e.preventDefault();
      if (e.key === "Escape" || e.key === "?" || e.key === "Enter") close();
    };
    addEventListener("keydown", on, true);
    return () => { removeEventListener("keydown", on, true); prev?.focus({ preventScroll: true }); };
  }, [close]);
  return (
    <div ref={box} tabIndex={-1} className="fixed inset-0 z-40 grid place-items-center overflow-y-auto overscroll-contain bg-canvas/70 p-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-[max(16px,env(safe-area-inset-top))] outline-none backdrop-blur-md" onClick={close} role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
      <div className="rise w-full max-w-[340px] rounded-3xl bg-raised p-5 shadow-[inset_0_0_0_1px_var(--line-strong),0_24px_60px_-20px_rgb(0_0_0/0.7)]" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 text-[13px] text-fg-3">Keys</div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[14px]">
          {[...KEYS[route], ["?", "this list"] as [string, string]].map(([k, v]) => (
            <div key={k + v} className="contents"><dt className="whitespace-nowrap font-mono text-[12.5px] text-fg">{k}</dt><dd className="text-fg-2">{v}</dd></div>
          ))}
        </dl>
      </div>
    </div>
  );
}

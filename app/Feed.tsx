import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Card } from "../src/card.ts";
import type { Snapshot } from "../src/server.ts";
import { feedEnd, feedQueue, feedTopics, type FeedItem } from "../src/feed.ts";
import { BeatContext, LocalGrader, remember, remembered, type Action, type Answer, type BeatCtx } from "./beat.ts";
import { go, useKeys } from "./chrome.tsx";
import { postGuessed, postReview, reviewCard } from "./reviews.ts";
import { TermsProvider, logLookup } from "./terms.tsx";
import { Inline } from "./inline.tsx";
import { MethodRow } from "./method.tsx";
import { ownBelief } from "../src/belief.ts";
import { Beat, beatKeys, cardTerms, checkKey, methodOf, own, topicOf } from "./App.tsx";
import { useEdgeFade } from "./registry.tsx";

export type FeedMode = "snap" | "timeline";
/** The feed's mode when the hash doesn't name one: Snap on a phone, Timeline on anything wider. */
export const defaultFeedMode = (): FeedMode => (matchMedia("(max-width: 639px)").matches ? "snap" : "timeline");

// Beats that draw the learner's belief and flip to what happens.
const MODEL = new Set(["Split", "Flow", "Plot", "Delta", "Loop", "Dots", "Compare"]);
type PostState = { correct: boolean; visual: boolean };

const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
// The rail's Flip presses the key the drawing already answers to, on the post in view.
const press = (key: string) => document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
/** The rail's Guessed: the post brings its check back on screen, then marks it, so no lesson beat can take the key. */
const GUESS = "feed-guess";
/** Flip the drawing on the post in view, bringing it on screen first: a flip he can't see teaches nothing. */
const flip = (id: string) => {
  document.querySelector(`[data-card="${CSS.escape(id)}"] [data-visual]`)?.scrollIntoView({ block: "nearest", behavior: reduceMotion() ? "auto" : "smooth" });
  press("m");
};
const inControl = (e: KeyboardEvent) => !!(e.target as HTMLElement).closest('input,textarea,[role="tab"],[role="radio"]');

export function Feed({ snap, mode }: { snap: Snapshot; mode: FeedMode }) {
  const seed = new Date().toDateString();
  // The server's clock, the one that cut the due list: a browser clock that runs behind would offer a due card as practice.
  const now = new Date(snap.now);
  const input = { cards: snap.cards, status: snap.status, due: snap.queue.due, fresh: snap.queue.fresh };
  const [topic, setTopic] = useState<string | null>(() => remembered("cc-feed-topic", null));
  const [snoozed, setSnoozed] = useState<string[]>(() => remembered("cc-feed-snoozed", []));
  const [round, setRound] = useState(0);
  // Cards answered here leave later rounds: once answered they are no longer due, and would come back as wildcards.
  const answered = useRef(new Set<string>());
  // Leaving to a card and coming back must not bring one he answered today back as a wildcard. Only wildcards: if the
  // server still lists it as due or new (a failed save, or due again), it comes back.
  const queued = new Set([...snap.queue.due, ...snap.queue.fresh]);
  const today = () => { const a = remembered<{ day?: string; ids: string[] }>("cc-feed-answered", { ids: [] }); return a.day === new Date().toDateString() ? a.ids : []; };
  const skip = () => new Set([...snoozed, ...answered.current, ...today().filter((id) => !queued.has(id))]);
  // Fixed per topic and round: an answer refreshes the snapshot, and the feed must not move under his thumb.
  const items = useMemo(() => feedQueue(input, { topic: topic ?? undefined, skip: skip(), seed, now }), [topic, round]); // eslint-disable-line react-hooks/exhaustive-deps -- fixed per topic and round, so an answer never moves the feed
  const topics = useMemo(() => feedTopics(input, { seed, now }), [round]); // eslint-disable-line react-hooks/exhaustive-deps -- the chips change with the round, like the order
  const visible = items.filter((x) => !snoozed.includes(x.id));
  // An empty feed has nothing to keep still, so it fills as soon as a card comes due or arrives.
  useEffect(() => { if (!visible.length) setRound((r) => r + 1); }, [snap]); // eslint-disable-line react-hooks/exhaustive-deps -- an empty feed refills only when a new snapshot arrives
  // Which question a review asks is fixed on arrival, as in a review, so a save can't swap it mid-answer.
  const [reps] = useState(() => Object.fromEntries(Object.entries(snap.status).map(([id, s]) => [id, s.kind === "scheduled" ? s.reps : 0])));
  const byId = new Map(snap.cards.map((c) => [c.id, c]));
  const [states, setStates] = useState<Record<string, PostState>>({});
  const onState = useCallback((id: string, s: PostState) => { answered.current.add(id); remember("cc-feed-answered", { day: new Date().toDateString(), ids: [...new Set([...today(), id])] }); setStates((p) => ({ ...p, [id]: s })); }, []);
  const done = visible.filter((x) => states[x.id]).length;
  // What another round would hold now: the cards answered here and the snoozed ones stay out.
  const more = feedQueue(input, { topic: topic ?? undefined, skip: skip(), seed, now }).length;

  const scroller = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const posts = () => [...document.querySelectorAll<HTMLElement>("[data-post]")];
  useEffect(() => {
    const target: HTMLElement | Window = mode === "snap" ? scroller.current! : window;
    let frame = 0;
    const on = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const line = innerHeight * 0.4;
        let at = 0;
        posts().forEach((p, i) => { if (p.getBoundingClientRect().top <= line) at = i; });
        setActive(at);
      });
    };
    on();
    target.addEventListener("scroll", on, { passive: true });
    return () => { target.removeEventListener("scroll", on); cancelAnimationFrame(frame); };
  }, [mode, visible.length]);
  // Switching modes keeps the post he was on in view.
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => { requestAnimationFrame(() => posts()[activeRef.current]?.scrollIntoView({ block: "start" })); }, [mode]);

  const step = (d: number) => posts()[Math.max(0, Math.min(posts().length - 1, active + d))]?.scrollIntoView({ block: "start", behavior: reduceMotion() ? "auto" : "smooth" });
  useKeys({
    j: () => step(1), k: () => step(-1),
    ArrowDown: (e) => { if (!inControl(e)) { e.preventDefault(); step(1); } },
    ArrowUp: (e) => { if (!inControl(e)) { e.preventDefault(); step(-1); } },
    v: () => go(mode === "snap" ? "#/feed/timeline" : "#/feed/snap"),
  });
  const pickTopic = (t: string | null) => {
    setTopic(t);
    remember("cc-feed-topic", t);
    (mode === "snap" ? scroller.current : document.scrollingElement)?.scrollTo({ top: 0 });
  };
  const [undo, setUndo] = useState<string | null>(null);
  useEffect(() => { if (!undo) return; const t = setTimeout(() => setUndo(null), 6000); return () => clearTimeout(t); }, [undo]);
  const snooze = (id: string) => { const next = [...snoozed, id]; setSnoozed(next); remember("cc-feed-snoozed", next); setUndo(id); };
  const unsnooze = (id: string) => {
    const next = snoozed.filter((x) => x !== id);
    setSnoozed(next); remember("cc-feed-snoozed", next); setUndo(null);
    requestAnimationFrame(() => document.querySelector(`[data-card="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "start" }));
  };
  const current = visible[active];
  const state = current ? states[current.id] : undefined;
  const snapMode = mode === "snap";

  return (
    <LocalGrader.Provider value={snap.explain}>
      {visible.length > 0 && (
        <div className="fixed inset-x-0 top-[env(safe-area-inset-top)] z-30 h-[3px] bg-line" role="progressbar" aria-valuemin={0} aria-valuemax={visible.length} aria-valuenow={done} aria-label="Answered">
          <div className="h-full bg-fg transition-[width] duration-500 ease-[var(--ease-drawer)]" style={{ width: `${(done / visible.length) * 100}%` }} />
        </div>
      )}
      <FeedTop mode={mode} topics={topics} topic={topic} pick={pickTopic} />
      <div ref={scroller} className={snapMode ? "h-[100dvh] snap-y snap-mandatory overflow-y-auto overscroll-y-contain" : "pb-24"}>
        {items.map((item) => {
          const n = visible.indexOf(item);
          if (n < 0) return !snapMode && undo === item.id ? <Snoozed key={item.id} undo={() => unsnooze(item.id)} /> : null;
          const base = byId.get(item.id);
          return base ? <Post key={item.id} item={item} base={base} reps={reps[item.id] ?? 0} snap={snap} mode={mode} active={n === active} onState={onState} snooze={() => snooze(item.id)} /> : null;
        })}
        <End mode={mode} empty={!visible.length} topic={topic} answered={Object.keys(states).length} more={more > 0} again={() => { setRound((r) => r + 1); (snapMode ? scroller.current : document.scrollingElement)?.scrollTo({ top: 0 }); }} all={() => pickTopic(null)} />
      </div>
      {snapMode && (current || undo) && <Rail id={current?.id} state={state} snooze={current ? () => snooze(current.id) : undefined} undo={undo ? () => unsnooze(undo) : undefined} />}
    </LocalGrader.Provider>
  );
}

// Mounted with the row, so the fade tracks it from the first paint.
function Chips({ children }: { children: ReactNode }) {
  const [chips, fade] = useEdgeFade<HTMLDivElement>();
  return <div ref={chips} className={`gutter flex gap-1 overflow-x-auto ${fade} [scrollbar-width:none] [&::-webkit-scrollbar]:hidden`} role="group" aria-label="Topic">{children}</div>;
}

function FeedTop({ mode, topics, topic, pick }: { mode: FeedMode; topics: string[]; topic: string | null; pick: (t: string | null) => void }) {
  const chip = (label: string, on: boolean, run: () => void) => (
    <button key={label} type="button" aria-pressed={on} onClick={run} className="press flex h-11 shrink-0 items-center px-0.5">
      <span className={`max-w-[200px] truncate whitespace-nowrap rounded-full px-3 py-1.5 text-[13px] [overflow-wrap:normal] ${on ? "bg-fg text-canvas" : "text-fg-2 shadow-[inset_0_0_0_1px_var(--line-strong)] hover:text-fg"}`}>{label}</span>
    </button>
  );
  return (
    <header className={`z-20 pt-[env(safe-area-inset-top)] ${mode === "snap" ? "pointer-events-none fixed inset-x-0 top-0 bg-canvas after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-5 after:bg-gradient-to-b after:from-canvas after:to-canvas/0" : "sticky top-0 bg-canvas/85 backdrop-blur-xl"}`}>
      <div className="pointer-events-auto mx-auto max-w-[640px]">
        <div className="gutter flex flex-wrap items-center justify-between gap-x-2 text-[13px]">
          <a href="#/" className="press -ml-2 flex h-11 shrink-0 items-center whitespace-nowrap rounded-full px-2 text-fg-3 hover:text-fg">← Deck<kbd className="ml-1.5 max-[440px]:hidden">esc</kbd></a>
          <nav className="flex shrink-0 rounded-full bg-raised p-[3px]" aria-label="Feed layout">
            {(["snap", "timeline"] as const).map((m) => (
              <a key={m} href={`#/feed/${m}`} aria-current={mode === m ? "page" : undefined}
                className={`press flex h-9 items-center rounded-full px-3 text-[12.5px] max-[300px]:px-1.5 max-[300px]:text-[12px] ${mode === m ? "bg-surface text-fg shadow-[0_1px_2px_rgb(0_0_0/0.3)]" : "text-fg-3 hover:text-fg-2"}`}>
                {m === "snap" ? "Snap" : "Timeline"}
              </a>
            ))}
          </nav>
        </div>
        {topics.length > 1 && (
          <Chips>
            {chip("All", topic === null, () => pick(null))}
            {topics.map((t) => chip(t, t === topic, () => pick(t)))}
          </Chips>
        )}
      </div>
    </header>
  );
}

/** A wildcard without any ask for own words: practice is between him and the card, so it writes nothing. */
function practice(card: Card): Card {
  const elements = Object.fromEntries(Object.entries(card.spec.elements).map(([k, el]) => [k, el.type === "Choice" ? { ...el, props: { ...el.props, explain: false } } : el]));
  return { ...card, spec: { ...card.spec, elements } };
}

const KIND: Record<FeedItem["kind"], { label: string; tone: string }> = {
  due: { label: "Due", tone: "text-accent" },
  new: { label: "New", tone: "text-fg-2" },
  wild: { label: "Practice", tone: "text-fg-3" },
};

function Post({ item, base, reps, snap, mode, active, onState, snooze }: { item: FeedItem; base: Card; reps: number; snap: Snapshot; mode: FeedMode; active: boolean; onState: (id: string, s: PostState) => void; snooze: () => void }) {
  // Fixed on arrival, like the order: a refreshed snapshot must not swap the question he is answering.
  const [card] = useState(() => (item.kind === "new" ? base : item.kind === "due" ? reviewCard(base, reps) : practice(reviewCard(base, reps))));
  const keys = beatKeys(card.spec);
  const check = checkKey(card.spec);
  const visual = keys.find((k) => k !== check && MODEL.has(card.spec.elements[k]!.type));
  // A new post already opens on its Claim's quote, so the steps skip that Claim.
  const lesson = keys.filter((k) => k !== check && k !== visual && !(item.kind === "new" && card.spec.elements[k]!.type === "Claim"));
  const [answer, setAnswer] = useState<Answer | null>(null);
  // Once the check holds its idea for his own words ("I guessed"), the post's idea stays off: the check shows its own after.
  const [held, setHeld] = useState(false);
  const answeredRef = useRef(false);
  const [acts, setActs] = useState<Record<string, Action>>({});
  const [slide, setSlide] = useState(0);
  const strip = useRef<HTMLDivElement>(null);
  const topic = topicOf(card);
  const terms = useMemo(() => cardTerms(snap, card), [snap, card]);

  const onAnswer = useCallback((a: Answer) => {
    // A wildcard isn't due, so its answer is practice: the server would refuse it, and the schedule shouldn't hear it.
    if (item.kind !== "wild") postReview(card.id, item.kind === "new" ? "learn" : "review", a);
    answeredRef.current = true;
    setAnswer(a);
    onState(card.id, { correct: a.correct && item.kind !== "wild", visual: !!visual });
  }, [card.id, item.kind, visual, onState]);
  const guessed = useCallback((a: Answer, q: string, undo?: boolean) => postGuessed(card.id, a, q, undo), [card.id]);
  const ctx = useMemo(() => {
    const make = (k: string): Omit<BeatCtx, "active"> => ({
      card, guessed: item.kind === "wild" ? undefined : guessed, mode: k === check ? (item.kind === "new" ? "learn" : "review") : "learn",
      onAnswer: k === check ? onAnswer : () => {},
      ready: k === check ? (r: boolean) => { if (!r && answeredRef.current) setHeld(true); } : () => {},
      action: (a: Action) => setActs((p) => (p[k] === a ? p : { ...p, [k]: a })),
    });
    return Object.fromEntries(keys.map((k) => [k, make(k)]));
  }, [card, keys.join(), check, item.kind, onAnswer, guessed]); // eslint-disable-line react-hooks/exhaustive-deps -- keys.join() stands in for keys, a new array each render

  // The flip: once he has committed, his model shows first, then turns into what happens a beat after he sees it.
  const actsRef = useRef(acts);
  actsRef.current = acts;
  const drawing = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!answer || !visual || !drawing.current) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const io = new IntersectionObserver(([e]) => {
      // Half the drawing, or half the screen for a drawing taller than two screens.
      if (!e?.isIntersecting || (e.intersectionRatio < 0.5 && e.intersectionRect.height < innerHeight / 2)) return;
      io.disconnect();
      t = setTimeout(() => { const a = actsRef.current[visual]; if (a && "run" in a && a.label === "See what happens") a.run(); }, reduceMotion() ? 0 : 700);
    }, { threshold: [0.25, 0.5, 0.75, 1] });
    io.observe(drawing.current);
    return () => { io.disconnect(); clearTimeout(t); };
  }, [answer, visual]);

  const slides = answer ? 1 + lesson.length : 1;
  const slideEls = useRef<(HTMLDivElement | null)[]>([]);
  const [stripH, setStripH] = useState<number>();
  useEffect(() => {
    const el = slideEls.current[slide];
    if (slides < 2 || !el) return setStripH(undefined);
    const ro = new ResizeObserver(() => setStripH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [slide, slides]);
  const article = useRef<HTMLElement>(null);
  const lastSlide = useRef(slide);
  useEffect(() => {
    if (lastSlide.current === slide) return;
    lastSlide.current = slide;
    const top = article.current?.getBoundingClientRect().top ?? 0;
    if (top < 0) article.current?.scrollIntoView({ block: "start", behavior: reduceMotion() ? "auto" : "smooth" });
  }, [slide]);
  const toSlide = (n: number) => {
    const el = strip.current;
    if (el) el.scrollTo({ left: Math.max(0, Math.min(slides - 1, n)) * el.clientWidth, behavior: reduceMotion() ? "auto" : "smooth" });
  };
  const [guessing, setGuessing] = useState(false);
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== card.id) return;
      strip.current?.scrollTo({ left: 0 });
      setSlide(0);
      setGuessing(true);
    };
    addEventListener(GUESS, on);
    return () => removeEventListener(GUESS, on);
  }, [card.id]);
  // Runs after the commit that made the check active: a child's effects (its key listener) run before its parent's.
  useEffect(() => { if (guessing && slide === 0) { setGuessing(false); press("g"); } }, [guessing, slide]);
  useKeys({
    ArrowLeft: (e) => { if (active && !inControl(e)) toSlide(slide - 1); },
    ArrowRight: (e) => { if (active && !inControl(e)) toSlide(slide + 1); },
  });
  const run = (k: string) => {
    const a = acts[k];
    return a && "run" in a ? <button type="button" onClick={a.run} className="press mt-6 min-h-11 rounded-full bg-fg px-5 py-2.5 text-[14px] font-semibold text-canvas">{a.label}</button> : null;
  };
  const beat = (k: string, on: boolean) => (
    <BeatContext.Provider value={{ ...ctx[k]!, active: on }}>
      <Beat card={card} k={k} />
      {run(k)}
    </BeatContext.Provider>
  );
  // A new post opens on its Claim (the steps skip it), setup included: the setup can hold the numbers the check assumes.
  const claim = item.kind === "new" ? Object.values(card.spec.elements).find((e) => e.type === "Claim")?.props as { quote: string; setup?: string } | undefined : undefined;
  const ownWords = ownBelief(card);
  const [method] = useState(() => methodOf(snap, card));
  const snapMode = mode === "snap";

  return (
    <article ref={article} data-post data-card={card.id} aria-label={card.concept}
      className={snapMode
        ? "flex min-h-[100dvh] snap-start snap-always flex-col justify-start pb-[calc(env(safe-area-inset-bottom)+32px)] pt-[calc(env(safe-area-inset-top)+108px)] max-[300px]:pb-[calc(env(safe-area-inset-bottom)+96px)] max-[300px]:pt-[calc(env(safe-area-inset-top)+150px)]"
        : "scroll-mt-28 border-b border-line py-7"}>
      <TermsProvider terms={terms} unclear={own(snap.calibration, topic)?.unclear} why={!!answer} onLookup={item.kind === "wild" ? undefined : (t) => logLookup(topic, t.term, card.id)}>
        <div className={`mx-auto w-full max-w-[640px] ${snapMode ? "min-[301px]:max-[760px]:pr-14" : ""}`}>
          <div className="gutter flex min-w-0 items-center gap-1.5 text-[12.5px] text-fg-3">
            <span className="shrink-0">@past-you</span><span aria-hidden>·</span>
            <span className="min-w-0 truncate [overflow-wrap:normal]">{topic}</span><span aria-hidden>·</span>
            <span className={`shrink-0 ${KIND[item.kind].tone}`}>{KIND[item.kind].label}</span>
          </div>
          {claim && <p className="gutter wrap-pretty mt-3 text-[16px] leading-snug text-fg-2">{ownWords ? <>“<Inline text={claim.quote} />”</> : <><span className="mr-1.5 text-[12px] font-medium text-fg-3">A common guess</span><Inline text={claim.quote} /></>}</p>}
          {claim?.setup && <p className="gutter wrap-pretty mt-2 text-[14px] leading-snug text-fg-3"><Inline text={claim.setup} /></p>}
          <div ref={strip} onScroll={(e) => setSlide(Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth)))} style={{ height: stripH }}
            className="mt-4 flex snap-x snap-mandatory items-start overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <div ref={(el) => { slideEls.current[0] = el; }} className="gutter w-full shrink-0 snap-start overflow-x-clip" aria-hidden={slide !== 0 || undefined}>
              {method && <MethodRow m={method} answered={!!answer} />}
              {beat(check, active && slide === 0)}
              {answer && visual && <div ref={drawing} data-visual className="rise mt-8 scroll-mb-28 scroll-mt-32">{beat(visual, active && slide === 0)}</div>}
              {answer && !held && card.kind !== "term" && (
                <p className="rise wrap-pretty mt-6 border-t border-line pt-5 text-[16px] leading-snug"><span className="mr-1.5 text-[12px] font-medium text-fg-3">The idea</span><Inline text={card.correct} /></p>
              )}
            </div>
            {answer && lesson.map((k, n) => (
              <div key={k} ref={(el) => { slideEls.current[n + 1] = el; }} className="gutter w-full shrink-0 snap-start overflow-x-clip flat" aria-hidden={slide !== n + 1 || undefined}>{beat(k, active && slide === n + 1)}</div>
            ))}
          </div>
          {slides > 1 && (
            <div className="gutter mt-4 flex items-center gap-1 text-[12.5px] text-fg-3">
              <span className="mr-1">Steps</span>
              <button type="button" aria-label="Previous step" disabled={slide === 0} onClick={() => toSlide(slide - 1)} className="press grid size-11 place-items-center rounded-full hover:text-fg disabled:opacity-35">‹</button>
              <span className="tnum">{slide + 1} of {slides}</span>
              <button type="button" aria-label="Next step" disabled={slide >= slides - 1} onClick={() => toSlide(slide + 1)} className="press grid size-11 place-items-center rounded-full hover:text-fg disabled:opacity-35">›</button>
            </div>
          )}
          {!snapMode && (
            <div className="gutter -ml-2 mt-2 flex flex-wrap items-center gap-x-1 text-[13px] text-fg-3">
              {answer && visual && <InlineAct label="Flip" k="m" run={() => flip(card.id)} disabled={!active} />}
              <a href={`#/card/${card.id}`} className="press flex h-11 items-center rounded-full px-2 hover:text-fg">Open card</a>
              {!answer && <InlineAct label="Snooze" run={snooze} />}
            </div>
          )}
        </div>
      </TermsProvider>
    </article>
  );
}

function InlineAct({ label, k, run, disabled }: { label: string; k?: string; run: () => void; disabled?: boolean }) {
  return <button type="button" onClick={run} disabled={disabled} className="press flex h-11 items-center rounded-full px-2 hover:text-fg disabled:opacity-35">{label}{k && <kbd className="ml-1.5 max-[440px]:hidden">{k}</kbd>}</button>;
}

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" className="size-[22px]" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>
);
const ICONS = {
  flip: "M7 7h11l-3-3M17 17H6l3 3",
  guessed: "M9.2 9a2.9 2.9 0 1 1 3.9 2.7c-.7.3-1.1.9-1.1 1.6V14M12 17.6v.1",
  open: "M14 5h5v5M19 5l-8 8M18 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4",
  snooze: "M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z",
  undo: "M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11",
};

// One rail for the post in view: monochrome, thumb-side, each target at least 44 points.
function Rail({ id, state, snooze, undo }: { id?: string; state?: PostState; snooze?: () => void; undo?: () => void }) {
  const item = (label: string, icon: keyof typeof ICONS, run: (() => void) | string, disabled = false, hint?: string): ReactNode => {
    const inner = <><span className="grid size-11 place-items-center rounded-full max-[200px]:size-10 bg-[var(--pill)] shadow-[inset_0_0_0_1px_var(--line-strong)] backdrop-blur-xl"><Icon d={ICONS[icon]} /></span><span className="text-[10.5px] leading-none max-[300px]:hidden">{label}</span></>;
    const cls = "press flex min-w-11 max-[200px]:min-w-10 flex-col items-center gap-1 text-fg-2 hover:text-fg disabled:opacity-35";
    return typeof run === "string"
      ? <a key={label} href={run} aria-label={label} className={cls}>{inner}</a>
      : <button key={label} type="button" aria-label={hint ?? label} onClick={run} disabled={disabled} className={cls}>{inner}</button>;
  };
  return (
    <nav aria-label="Card actions"
      className="fixed bottom-[calc(env(safe-area-inset-bottom)+24px)] right-[max(8px,calc(50vw-390px),env(safe-area-inset-right))] z-20 flex flex-col gap-3.5 max-[300px]:inset-x-0 max-[300px]:bottom-0 max-[300px]:flex-row max-[300px]:justify-center max-[300px]:gap-2 max-[200px]:gap-0 max-[300px]:bg-gradient-to-t max-[300px]:from-canvas max-[300px]:from-60% max-[300px]:to-canvas/0 max-[300px]:pb-[calc(env(safe-area-inset-bottom)+10px)] max-[300px]:pt-6">
      {id && state?.visual && item("Flip", "flip", () => flip(id), false, "Flip the belief and what happens")}
      {id && state?.correct && item("Guessed", "guessed", () => dispatchEvent(new CustomEvent(GUESS, { detail: id })), false, "I guessed it")}
      {undo ? item("Undo", "undo", undo, false, "Undo snooze") : snooze && !state && item("Snooze", "snooze", snooze, false, "Snooze for this session")}
      {id && item("Open", "open", `#/card/${id}`)}
    </nav>
  );
}

function Snoozed({ undo }: { undo: () => void }) {
  return (
    <div className="gutter mx-auto flex max-w-[640px] items-center gap-2 border-b border-line py-2 text-[13px] text-fg-3" role="status">
      Snoozed for this session.
      <button type="button" onClick={undo} className="press flex h-11 items-center rounded-full px-2 text-fg-2 hover:text-fg">Undo</button>
    </div>
  );
}

function End({ mode, empty, topic, answered, more, again, all }: { mode: FeedMode; empty: boolean; topic: string | null; answered: number; more: boolean; again: () => void; all: () => void }) {
  const end = feedEnd({ empty, more });
  return (
    <section data-post className={mode === "snap" ? "flex min-h-[100dvh] snap-start flex-col items-center justify-center px-6 text-center" : "px-6 py-20 text-center"}>
      <h2 className="wrap-balance text-head font-semibold tracking-[-0.03em]">{end === "nothing" ? (topic ? `Nothing in ${topic} right now.` : "Nothing in the feed right now.") : end === "more" ? "That's the feed." : "That's everything for today."}</h2>
      {answered > 0 && <p className="mt-2 text-fg-2">{answered} answered.</p>}
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        {topic && <button type="button" onClick={all} className="press min-h-11 rounded-full px-5 text-[14px] text-fg-2 shadow-[inset_0_0_0_1px_var(--line-strong)] hover:text-fg">All topics</button>}
        {end === "more" && <button type="button" onClick={again} className="press min-h-11 rounded-full bg-fg px-5 text-[14px] font-semibold text-canvas">Keep going</button>}
        <a href="#/" className="press flex min-h-11 items-center rounded-full px-5 text-[14px] text-fg-2 shadow-[inset_0_0_0_1px_var(--line-strong)] hover:text-fg">Deck</a>
      </div>
    </section>
  );
}

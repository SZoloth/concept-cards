import { useCallback, useEffect, useMemo, useRef, useState, type FC, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";
import type { Card, Spec } from "../src/card.ts";
import type { Snapshot } from "../src/server.ts";
import { beats } from "./registry.tsx";
import { BeatContext, useLatest, type Action, type Answer, type Mode } from "./beat.ts";

type Route = { name: "deck" } | { name: "card"; id: string; all: boolean } | { name: "review" };
const parse = (h: string): Route => {
  const m = /^#\/card\/([\w-]+)(\/all)?/.exec(h);
  if (m) return { name: "card", id: m[1]!, all: !!m[2] };
  return h.startsWith("#/review") ? { name: "review" } : { name: "deck" };
};

const booted: Snapshot | null = (() => {
  try { return JSON.parse(document.getElementById("snap")?.textContent || "null"); } catch { return null; }
})();

const DUE_RECHECK_MS = 5 * 60_000;

const savesInFlight = new Set<string>();

function useSnapshot() {
  const [snap, setSnap] = useState<Snapshot | null>(booted);
  const load = useCallback(() => fetch("/api/state").then((r) => r.json()).then(setSnap), []);
  useEffect(() => {
    if (!booted) load();
    const es = new EventSource("/api/events");
    es.onopen = () => load();
    es.onmessage = () => load();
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

function transition(dir: "fwd" | "back", update: () => void) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (!doc.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return update();
  document.documentElement.dataset.dir = dir;
  doc.startViewTransition(() => flushSync(update));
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

// The review id is made here, so a retry after a dropped connection can't log the answer twice.
async function postReview(cardId: string, mode: Mode, a: Answer) {
  savesInFlight.add(cardId);
  try {
    await sendReview(cardId, mode, a);
  } finally {
    savesInFlight.delete(cardId);
    dispatchEvent(new CustomEvent("review-settled"));
  }
}

async function sendReview(cardId: string, mode: Mode, a: Answer) {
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
    <div role="alert" className="rise fixed inset-x-4 top-4 z-30 mx-auto max-w-[640px] rounded-2xl bg-raised px-4 py-3 text-[13px] text-fg shadow-[inset_0_0_0_1px_var(--wrong)]">
      Your last answer wasn't saved, so it won't count toward the schedule. Check that <code className="font-mono">cards serve</code> is running.
    </div>
  );
}

const relDay = (iso: string | Date) => {
  const d = Math.round((new Date(iso).getTime() - Date.now()) / 86_400_000);
  return d <= 0 ? "today" : d === 1 ? "tomorrow" : `in ${d} days`;
};
const go = (hash: string) => { location.hash = hash; };
const typing = (e: KeyboardEvent) => e.metaKey || e.ctrlKey || e.altKey || !!(e.target as HTMLElement).closest("textarea,select,[contenteditable]");

function useKeys(map: Record<string, (e: KeyboardEvent) => void>) {
  const ref = useLatest(map);
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (!typing(e) && !e.defaultPrevented) ref.current[e.key]?.(e); };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [ref]);
}

const nextUp = (snap: Snapshot, skip: string[] = []) => {
  const done = [...skip, ...savesInFlight];
  const due = snap.queue.due.filter((id) => !done.includes(id));
  if (due.length) return { hash: "#/review", label: `Review ${due.length}` };
  const id = snap.queue.fresh.find((id) => !done.includes(id));
  return id ? { hash: `#/card/${id}`, label: "Next card" } : null;
};

export function App() {
  const snap = useSnapshot();
  const route = useRoute();
  const [help, setHelp] = useState(false);
  const closeHelp = useCallback(() => setHelp(false), []);
  useKeys({
    "?": () => setHelp((h) => !h),
    Escape: () => (help ? setHelp(false) : route.name !== "deck" && go("#/")),
  });
  if (!snap) return null;
  const byId = new Map(snap.cards.map((c) => [c.id, c]));
  const card = route.name === "card" ? byId.get(route.id) : undefined;
  return (
    <>
      <main className="gutter mx-auto max-w-[640px] [view-transition-name:beat]">
        {route.name === "deck" && <Deck snap={snap} />}
        {route.name === "card" && (card ? (route.all ? <AllBeats card={card} /> : <CardRoute key={card.id} card={card} snap={snap} />) : <Missing id={route.id} />)}
        {route.name === "review" && <Review snap={snap} />}
      </main>
      {help && <KeyHelp close={closeHelp} route={route.name} />}
      <SaveError />
    </>
  );
}

type Btn = { label: ReactNode; run?: () => void; disabled?: boolean; tone?: "ok"; ref?: Ref<HTMLButtonElement> };

function Pill({ primary, secondary, note }: { primary?: Btn; secondary?: { label: ReactNode; run: () => void }; note?: ReactNode }) {
  if (!primary && !secondary && !note) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center bg-gradient-to-t from-canvas via-canvas/80 to-canvas/0 px-3 pb-[max(18px,env(safe-area-inset-bottom))] pt-10">
      <div className="pointer-events-auto flex max-w-full items-center gap-1 rounded-full bg-[var(--pill)] p-[5px] shadow-[inset_0_0_0_1px_var(--line-strong),0_12px_32px_-10px_rgb(0_0_0/0.6)] backdrop-blur-xl [view-transition-name:pill] max-[300px]:w-full max-[300px]:flex-col-reverse max-[300px]:items-stretch max-[300px]:rounded-[24px]">
        {note && <span className="min-w-0 truncate pl-3.5 pr-2 text-[13px] text-fg-2 [overflow-wrap:normal] max-[300px]:hidden">{note}</span>}
        {secondary && (
          <button type="button" onClick={secondary.run} className="press shrink-0 whitespace-nowrap rounded-full px-4 py-2.5 text-[14px] text-fg-2 hover:text-fg">{secondary.label}</button>
        )}
        {primary && (
          <button ref={primary.ref} type="button" onClick={primary.run} disabled={primary.disabled}
            className={`press min-w-0 whitespace-nowrap rounded-full px-6 py-2.5 text-[14px] font-semibold text-canvas [overflow-wrap:normal] disabled:opacity-35 max-[300px]:flex-1 max-[300px]:px-3 ${primary.tone === "ok" ? "bg-ok" : "bg-fg"}`}>
            {primary.label}
          </button>
        )}
      </div>
    </div>
  );
}
const Key = ({ k }: { k: string }) => <kbd className="ml-2 max-[440px]:hidden">{k}</kbd>;

const count = (k: number, word: string) => `${["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"][k] ?? k} ${word}${k === 1 ? "" : "s"}`;

function Deck({ snap }: { snap: Snapshot }) {
  const { due, fresh } = snap.queue;
  const byId = new Map(snap.cards.map((c) => [c.id, c]));
  const meta = (id: string) => {
    const s = snap.status[id]!;
    if (s.kind !== "scheduled") return fresh.includes(id) ? "new" : "";
    return s.lapses ? `${relDay(s.due)} · missed ${s.lapses}×` : relDay(s.due);
  };
  const topics = new Map<string | undefined, Card[]>();
  for (const c of [...snap.cards].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
    if (!due.includes(c.id)) topics.set(c.topic, [...(topics.get(c.topic) ?? []), c]);
  }
  const up = nextUp(snap);
  const [line1, line2] = due.length
    ? [`${count(due.length, "card")} to review.`, fresh.length ? `${count(fresh.length, "new idea")}.` : ""]
    : fresh.length ? [`${count(fresh.length, "new idea")}.`, "Nothing due."]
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
    r: () => { if (due.length) go("#/review"); },
  });
  return (
    <div className="pb-40 pt-[max(40px,9vh)]">
      <div className="text-[13px] text-fg-3">{new Date().toLocaleDateString("en-US", { weekday: "long" })}</div>
      <h1 className="wrap-balance mt-2 text-big font-semibold leading-[1.02] tracking-[-0.045em] max-[300px]:text-head">
        {line1}{line2 && <><br /><span className="text-fg-3">{line2}</span></>}
      </h1>
      {snap.cards.length === 0 && <p className="wrap-pretty mt-6 text-fg-2">When a tutoring session finds an idea you're missing, it lands here as a card.</p>}
      <div className="mt-12">
        <Group title="Due" ids={due} byId={byId} meta={() => ""} lit={() => true} sub={(c) => c.topic} />
        {[...topics].map(([t, cs]) => <Group key={t ?? ""} title={t ?? "No topic"} ids={cs.map((c) => c.id)} byId={byId} meta={meta} lit={(id) => fresh.includes(id)} />)}
      </div>
      {snap.invalid.length > 0 && (
        <p className="mt-10 text-[13px] text-miss">{snap.invalid.length} card file{snap.invalid.length > 1 ? "s" : ""} failed validation. Run <code className="font-mono">cards validate</code>.</p>
      )}
      {snap.cards.length > 0 && <p className="mt-10 text-[12px] text-fg-3 max-[440px]:hidden"><kbd>j</kbd> <kbd>k</kbd> to move · <kbd>?</kbd> for keys</p>}
      <Pill primary={up ? { label: <>{due.length ? up.label : "Begin"}<Key k="↵" /></>, run: () => go(up.hash) } : undefined} />
    </div>
  );
}

function nextDue(snap: Snapshot) {
  const next = Object.values(snap.status).flatMap((s) => (s.kind === "scheduled" ? [new Date(s.due).getTime()] : [])).sort((a, b) => a - b)[0];
  return next ? `Next review ${relDay(new Date(next))}.` : "";
}

function Group({ title, ids, byId, meta, lit, sub }: { title: string; ids: string[]; byId: Map<string, Card>; meta: (id: string) => string; lit: (id: string) => boolean; sub?: (c: Card) => string | undefined }) {
  if (!ids.length) return null;
  return (
    <section className="mb-9">
      <h2 className={`mb-2 text-[12.5px] font-medium ${title === "Due" ? "text-accent" : "text-fg-3"}`}>{title}</h2>
      <ul className="border-b border-line">
        {ids.map((id) => {
          const c = byId.get(id)!;
          const on = lit(id);
          return (
            <li key={id}>
              <a data-row href={`#/card/${id}`} className="press bleed flex items-center gap-3.5 border-t border-line py-3.5 hover:bg-surface focus-visible:rounded-none focus-visible:bg-surface focus-visible:outline-none">
                <span className={`size-2 shrink-0 rounded-full ${on ? "bg-accent shadow-[0_0_10px_var(--accent)]" : "bg-line-strong"}`} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 block text-[16.5px] font-medium leading-snug tracking-[-0.01em]">{c.concept}</span>
                  {sub?.(c) && <span className="mt-0.5 block truncate text-[13px] text-fg-3 [overflow-wrap:normal]">{sub(c)}</span>}
                </span>
                {meta(id) && <span className={`tnum shrink-0 text-[12.5px] max-[300px]:hidden ${on ? "text-accent" : "text-fg-3"}`}>{meta(id)}</span>}
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Top({ title, step, of }: { title: string; step?: number; of?: number }) {
  return (
    <>
      {of !== undefined && of > 1 && step !== undefined && (
        <div className="fixed inset-x-0 top-0 z-20 h-[3px] bg-line [view-transition-name:progress]" role="progressbar" aria-valuemin={1} aria-valuemax={of} aria-valuenow={step + 1} aria-label="Progress">
          <div className="h-full bg-fg transition-[width] duration-500 ease-[var(--ease-drawer)]" style={{ width: `${((step + 1) / of) * 100}%` }} />
        </div>
      )}
      <div className="flex items-center justify-between gap-3 pt-5 text-[12.5px] text-fg-3">
        <a href="#/" className="press -ml-2 shrink-0 whitespace-nowrap rounded-full px-2 py-1 hover:text-fg">← Deck<kbd className="ml-1.5 max-[440px]:hidden">esc</kbd></a>
        <span className="min-w-0 truncate text-right [overflow-wrap:normal]">{title}</span>
      </div>
    </>
  );
}

const beatKeys = (spec: Spec) => spec.elements[spec.root]?.children ?? [];
const checkKey = (spec: Spec) => beatKeys(spec).at(-1)!;

function Beat({ card, k }: { card: Card; k: string }) {
  const el = card.spec.elements[k];
  const C = el && (beats as Record<string, FC<{ props: unknown }> | undefined>)[el.type];
  return C ? <C props={el.props} /> : null;
}

type Done = { primary: { label: ReactNode; run: () => void; tone?: "ok" }; secondary?: { label: ReactNode; run: () => void }; note?: ReactNode };

function Player({ card, keys, mode, onAnswer, done, below, title }: { card: Card; keys: string[]; mode: Mode; onAnswer: (a: Answer) => void; done: Done; below?: ReactNode; title: string }) {
  const [i, setI] = useState(0);
  const [mountedThrough, setMountedThrough] = useState(0);
  const [ready, setReady] = useState<boolean[]>([]);
  const [actions, setActions] = useState<Action[]>([]);
  const ctxs = useMemo(() => keys.map((_, n) => ({
    card, mode, onAnswer,
    ready: (d: boolean) => setReady((prev) => (prev[n] === d ? prev : Object.assign([...prev], { [n]: d }))),
    action: (a: Action) => setActions((prev) => (prev[n] === a ? prev : Object.assign([...prev], { [n]: a }))),
  })), [keys, card, mode, onAnswer]);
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
  const forward = () => {
    if (act && "run" in act && !isReady) act.run();
    else if (isReady && !last) move(i + 1);
    else if (isReady && last) done.primary.run();
  };
  const back = () => { if (i > 0) move(i - 1); };
  const primaryRef = useRef<HTMLButtonElement>(null);
  const inField = (e: KeyboardEvent) => !!(e.target as HTMLElement).closest("input");
  const controlCanAct = (e: KeyboardEvent, sel: string) => { const t = (e.target as HTMLElement).closest<HTMLButtonElement>(sel); return !!t && !t.disabled && t !== primaryRef.current; };
  useKeys({
    Enter: (e) => { if (!e.repeat && !controlCanAct(e, "button,a") && !(e.target as HTMLElement).closest("[data-stack]")) { e.preventDefault(); forward(); } },
    " ": (e) => { if (!e.repeat && !controlCanAct(e, "button,a,input:not([type=range])") && !(e.target as HTMLElement).closest("[data-stack]")) { e.preventDefault(); forward(); } },
    Backspace: () => back(),
    ArrowLeft: (e) => { if (!inField(e)) back(); },
    ArrowRight: (e) => { if (!inField(e) && isReady && !last) move(i + 1); },
  });
  const primary: Btn = last && isReady
    ? { ...done.primary, label: <>{done.primary.label}<Key k="↵" /></>, ref: primaryRef }
    : { label: <>{act && !isReady ? ("run" in act ? act.label : act.hint) : "Continue"}<Key k="↵" /></>, run: forward, disabled: !isReady && !(act && "run" in act), ref: primaryRef };
  const secondary = last && isReady && done.secondary ? done.secondary : i > 0 ? { label: "Back", run: back } : undefined;
  useEffect(() => {
    if (isReady && !(document.activeElement instanceof HTMLInputElement)) primaryRef.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
  }, [isReady, i]);
  return (
    <div className="pb-40">
      <Top title={title} step={i} of={keys.length} />
      {keys.slice(0, mountedThrough + 1).map((k, n) => (
        <div key={k} hidden={n !== i} className="pt-[max(28px,5vh)]">
          <BeatContext.Provider value={{ ...ctxs[n]!, active: n === i }}>
            <Beat card={card} k={k} />
          </BeatContext.Provider>
          {n === i && last && isReady && below}
        </div>
      ))}
      <Pill primary={primary} secondary={secondary} note={last && isReady ? done.note : undefined} />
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
  const [due] = useState(() => snap.queue.due.includes(card.id));
  return due ? <Review snap={snap} only={card.id} /> : <CardPage card={card} snap={snap} />;
}

function CardPage({ card, snap }: { card: Card; snap: Snapshot }) {
  const st = snap.status[card.id]!;
  const firstAttemptPending = useRef(st.kind === "new");
  const [right, setRight] = useState(false);
  const onAnswer = useCallback((a: Answer) => {
    if (firstAttemptPending.current) postReview(card.id, st.kind === "new" ? "learn" : "review", a);
    firstAttemptPending.current = false;
    setRight(a.correct);
  }, [card.id, st.kind]);
  const up = nextUp(snap, [card.id]);
  const tone = right ? ("ok" as const) : undefined;
  const done: Done = {
    primary: up ? { label: up.label, run: () => go(up.hash), tone } : { label: "Done", run: () => go("#/"), tone },
    note: st.kind === "scheduled" ? `Back ${relDay(st.due)}` : undefined,
  };
  return <Player card={card} title={card.concept} keys={beatKeys(card.spec)} mode={st.kind === "new" ? "learn" : "review"} onAnswer={onAnswer} done={done} below={<Provenance card={card} />} />;
}

function reviewCard(card: Card, reps: number): Card {
  const retests = card.retests ?? [];
  const v = reps % (retests.length + 1);
  if (!v) return card;
  const key = checkKey(card.spec);
  const el = card.spec.elements[key]!;
  return { ...card, spec: { ...card.spec, elements: { ...card.spec.elements, [key]: { ...el, props: { ...retests[v - 1]!, role: "check" } } } } };
}

function Review({ snap, only }: { snap: Snapshot; only?: string }) {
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

  if (!card) {
    const right = results.filter(Boolean).length;
    const up = nextUp(snap, ids);
    const learn = up && !up.hash.startsWith("#/review") ? up : null;
    return (
      <div className="pb-40 pt-[max(40px,14vh)] text-center">
        <div className="rise tnum text-big font-semibold leading-none tracking-[-0.045em]">{right}<span className="text-fg-3">/{results.length}</span></div>
        <p className="rise mt-3 text-fg-2">{!results.length ? "Nothing due." : only ? "Reviewed." : "Done for today."}</p>
        <Pill primary={learn ? { label: <>{learn.label}<Key k="↵" /></>, run: () => go(learn.hash) } : { label: <>Deck<Key k="↵" /></>, run: () => go("#/") }}
          secondary={learn ? { label: "Deck", run: () => go("#/") } : undefined} />
        <EnterTo hash={learn?.hash ?? "#/"} />
      </div>
    );
  }
  const answered = results.length > i;
  const done: Done = {
    primary: { label: i + 1 >= ids.length ? "Finish" : "Next card", run: () => transition("fwd", () => { setI(i + 1); setReplay(false); window.scrollTo(0, 0); }), tone: answered && results[i] ? "ok" : undefined },
    secondary: { label: replay ? "Hide card" : "Replay card", run: () => setReplay((r) => !r) },
  };
  return (
    <Player key={card.id} card={card} title={`${i + 1} of ${ids.length} · ${card.concept}`} keys={[checkKey(card.spec)]} mode="review" onAnswer={onAnswer} done={done}
      below={answered && replay && <BeatStack card={card} keys={beatKeys(card.spec).slice(0, -1)} />} />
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
        <div key={k} className="rise border-b border-line py-12 last:border-b-0 [&>section]:!min-h-0">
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

function AllBeats({ card }: { card: Card }) {
  return (
    <div className="pb-24">
      <Top title={`${card.concept} · all beats`} />
      <BeatStack card={card} keys={beatKeys(card.spec)} labels />
      <Provenance card={card} />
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
  deck: [["j k  ↑ ↓", "move"], ["↵", "open, or begin"], ["r", "review due cards"]],
  card: [["↵  space", "continue, or the beat's next step"], ["← ⌫", "back a beat"], ["→", "next beat"], ["1–4", "answer"], ["m", "flip your model and what happens"], ["← →", "move a focused slider"], ["esc", "deck"]],
  review: [["1–4", "answer"], ["↵", "next card"], ["esc", "deck"]],
};
function KeyHelp({ close, route }: { close: () => void; route: Route["name"] }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const on = (e: KeyboardEvent) => {
      e.stopImmediatePropagation();
      e.preventDefault();
      if (e.key === "Escape" || e.key === "?" || e.key === "Enter") close();
    };
    addEventListener("keydown", on, true);
    return () => { removeEventListener("keydown", on, true); prev?.focus({ preventScroll: true }); };
  }, [close]);
  return (
    <div ref={box} tabIndex={-1} className="fixed inset-0 z-40 grid place-items-center bg-canvas/70 p-4 outline-none backdrop-blur-md" onClick={close} role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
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

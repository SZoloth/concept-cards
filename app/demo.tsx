import { StrictMode, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Card } from "../src/card.ts";
import { Change } from "./demo-change.tsx";
import { beatKeys, Player } from "./App.tsx";
import { FIELD, Key, Pill, Top, transition, useKeys } from "./chrome.tsx";
import { Lead, MapRows } from "./code.tsx";
import { answersJson, checkProps, demoMap, demoServer, FLAG_WORDS, seconds, type Played } from "./demo-log.ts";
import "./styles.css";

// The try-it page: the app's own check screen, played over checks baked into the file by scripts/demo.mjs.
const { cards, changes }: { cards: Card[]; changes: Record<string, { about?: string; diff?: string }> } = JSON.parse(document.getElementById("checks")!.textContent!);
/** Without the changes beside them, the checks are for the person who shipped them. */
const yours = !Object.keys(changes).length;
const server = demoServer(cards);
globalThis.fetch = server.fetch as typeof fetch;
// Missing on a page served over plain http.
if (!crypto.randomUUID) crypto.randomUUID = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("") as ReturnType<Crypto["randomUUID"]>;

function Demo() {
  // After a refresh it goes on at the first question without a finished answer.
  const [at, setAt] = useState(() => server.played().filter((p) => p.mark).length || -1);
  const next = () => transition("fwd", () => { setAt((n) => n + 1); window.scrollTo(0, 0); });
  const card = cards[at];
  return (
    <main className="gutter mx-auto max-w-[640px] pt-[env(safe-area-inset-top)] [view-transition-name:beat]">
      {at < 0 ? <Intro start={next} /> : card ? <Check key={card.id} card={card} at={at} next={next} /> : <Result />}
    </main>
  );
}

function Intro({ start }: { start: () => void }) {
  useKeys({ Enter: (e) => { if (!(e.target as HTMLElement).closest("button")) start(); } });
  return (
    <section className="flex min-h-[min(80dvh,640px)] flex-col justify-center pb-40 pt-10">
      <h1 className="wrap-balance text-quote font-semibold leading-[1.12] tracking-[-0.035em]">Can you explain the code your agent wrote?</h1>
      <p className="wrap-pretty mt-6 text-[16px] text-fg-2">Each screen shows a change and asks what it does in one situation. Answer in your own words, then see what happened when the code ran.</p>
      <p className="wrap-pretty mt-3 text-[16px] text-fg-2">{yours ? `You shipped these ${cards.length} changes, so answer from memory.` : `These ${cards.length} changes are someone else's, so read each one first. In your own repository, they're the ones you just shipped, and you answer from memory.`} There is no model on this page, so you mark your answers yourself.</p>
      <p className="mt-6 text-[13px] text-fg-3">Your answers stay on this page.</p>
      <Pill primary={{ label: <>Start<Key k="↵" /></>, run: start }} />
    </section>
  );
}

const noAnswer = () => {}; // a code check sends its own answer
function Check({ card, at, next }: { card: Card; at: number; next: () => void }) {
  const [right, setRight] = useState(false);
  const keys = useMemo(() => beatKeys(card.spec), [card]);
  const change = changes[card.id];
  return (
    <Lead.Provider value={change ? <Change {...change} check={checkProps(card)} /> : null}>
      <Player card={card} keys={keys} mode="learn" onAnswer={noAnswer} onMark={setRight} title="" top={<Top title={`${at + 1} of ${cards.length}`} step={at} of={cards.length} home={false} />}
        done={{ primary: { label: at + 1 < cards.length ? "Next" : "See how you did", run: next, tone: right ? "ok" : undefined } }} />
    </Lead.Provider>
  );
}

function Result() {
  const [played] = useState(server.played);
  const right = played.filter((p) => p.mark === "right").length;
  return (
    <div className="pb-24 pt-[max(40px,9vh)]">
      <h1 className="text-big font-semibold leading-none tracking-[-0.045em]"><span className="tnum">{right}<span className="text-fg-3">/{played.length}</span></span></h1>
      <p className="mt-3 text-fg-2">{right === played.length ? "You had all of them, by your own marks." : `That's how many you had, by your own marks.${yours ? "" : " In your own repository, a miss comes back in a week."}`}</p>
      <ol className="rows-end mt-8">{played.map((p, i) => <ResultRow key={i} p={p} />)}</ol>
      <CopyAnswers text={answersJson(played)} />
      <h2 className="mt-14 text-sub font-semibold leading-tight tracking-[-0.02em]">What your team would see</h2>
      <p className="wrap-pretty mb-6 mt-2 text-[15px] text-fg-2">Which files someone can explain. Never who, and never a miss.</p>
      <MapRows rows={demoMap(played)} />
    </div>
  );
}

function ResultRow({ p }: { p: Played }) {
  const good = p.mark === "right";
  return (
    <li className="bleed flex items-start gap-3 border-t border-line py-3.5">
      <span className={`mt-[3px] w-4 shrink-0 text-center font-mono text-[12px] ${good ? "text-ok" : "text-fg-3"}`}><span aria-hidden>{good ? "✓" : "•"}</span><span className="sr-only">{good ? "Had it" : "Missed something"}</span></span>
      <span className="min-w-0 flex-1">
        <span className="wrap-pretty block text-[16px] leading-snug">{p.title}</span>
        {p.flag && <span className="mt-1 block text-[13.5px] text-fg-3">You said: {FLAG_WORDS[p.flag]}.</span>}
      </span>
      <span className="tnum shrink-0 pt-px text-[13px] text-fg-3">{seconds(p.ms)}</span>
    </li>
  );
}

/** A framed page may not be allowed the clipboard; then the text is shown, already selected. */
function CopyAnswers({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "select">("idle");
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (state === "select") area.current?.select(); }, [state]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setState("copied"); } catch { setState("select"); }
  };
  return (
    <div className="mt-5">
      <div className="sr-only" role="status">{state === "copied" ? "Copied." : ""}</div>
      {state === "select" ? (
        <>
          <label htmlFor="answers" className="text-[14px] text-fg-2">This page can't copy for you. Copy the selected text.</label>
          <textarea ref={area} id="answers" readOnly value={text} rows={8} className={`mt-2.5 block w-full resize-none font-mono text-[13px] text-fg ${FIELD}`} />
        </>
      ) : (
        <button type="button" onClick={copy} className="press min-h-11 rounded-full px-5 text-[14px] text-fg-2 shadow-[inset_0_0_0_1px_var(--line-strong)] hover:text-fg">{state === "copied" ? "Copied" : "Copy my answers"}</button>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><Demo /></StrictMode>);

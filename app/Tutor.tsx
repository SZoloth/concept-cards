import { useCallback, useEffect, useMemo, useRef, useState, type FC, type ReactNode } from "react";
import type { Card } from "../src/card.ts";
import type { State, Turn, SkillState, AnswerBody } from "../src/session.ts";
import type { Method as LibraryMethod } from "../src/methods.ts";
import { GUESS_START } from "../src/expr.ts";
import { beats } from "./registry.tsx";
import { BeatContext, type Action } from "./beat.ts";
import { Key, Top, useKeys, transition, WordsBox } from "./chrome.tsx";
import { Inline, Prose } from "./inline.tsx";
import { After, Source } from "./method.tsx";
import { DeeperSheet } from "./deeper.tsx";
import { Sheet } from "./sheet.tsx";
import { Payoffs, type Cell } from "./payoffs.tsx";
import type { Deeper } from "../src/deeper.ts";
import type { Explored } from "../src/lesson.ts";
import { LessonSteps, useLesson } from "./lesson.tsx";
import { SelectionBar, TermSheet, TermText, TermsButton, TermsProvider, logLookup, useTermSheet } from "./terms.tsx";
import { said } from "../src/said.ts";
import { mergeTerms, type Term } from "../src/glossary.ts";

const LEVELS = ["unaware", "heard of it", "can follow along", "can do with help", "can do independently", "can teach it"];

// The turn on screen: the open question, else the last one answered. A new id slides in like a new card.
const current = (st: State | null | undefined) => st?.open ?? st?.turns.at(-1) ?? null;

/** The reveal this turn shows: in full on the answered turn the tutor released it on, which is often a probe a few turns
 *  after the one that held it; behind a link on the question that follows, or on one still open. */
export function reveals(st: Pick<State, "turns" | "released">, turn: Turn): { turn: Turn; full: boolean } | null {
  const from = st.released && st.turns.find((t) => t.turn === st.released!.turn);
  if (!from) return null;
  if (st.released!.during === turn.turn) return { turn: from, full: !!turn.answer };
  const at = st.turns.findIndex((t) => t.turn === turn.turn);
  return st.turns[at - 1]?.turn === st.released!.during ? { turn: from, full: false } : null;
}

/** A turn's notes, split at Just tell me: a hint given before it is not the telling. */
export const hints = ({ notes = [], answeredAt }: Pick<Turn, "notes" | "answeredAt">) => ({
  before: notes.filter((n) => !answeredAt || n.at <= answeredAt),
  telling: notes.filter((n) => !!answeredAt && n.at > answeredAt),
});

function useSession(slug: string) {
  const [st, setSt] = useState<State | null | undefined>(undefined);
  const shown = useRef<string | null>(null);
  const latest = useRef(0);
  const load = useCallback(async () => {
    const ask = ++latest.current;
    let next: State | null;
    // A failed refresh keeps the last good state on screen; a first load that fails shows "no session".
    const keep = () => setSt((s) => s ?? null);
    try {
      const r = await fetch(`/api/tutor/${slug}`);
      if (!r.ok) return keep();
      next = await r.json();
    } catch { return keep(); }
    if (ask !== latest.current) return; // a newer refresh already answered
    const id = current(next)?.turn ?? null;
    const moved = shown.current !== null && id !== shown.current;
    const apply = () => {
      if (ask !== latest.current) return; // the refresh that overtook this one still sees the turn move
      shown.current = id;
      setSt(next);
      if (moved) scrollTo(0, 0);
    };
    if (moved) transition("fwd", apply);
    else apply();
  }, [slug]);
  useEffect(() => {
    load();
    addEventListener("cc-change", load);
    return () => removeEventListener("cc-change", load);
  }, [load]);
  return { st, load };
}

async function post(slug: string, path: "answer" | "dispute" | "flag", body: unknown): Promise<string | null> {
  try {
    const r = await fetch(`/api/tutor/${slug}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) return null;
    return ((await r.json().catch(() => null))?.error as string | undefined) ?? `Couldn't save (error ${r.status}).`;
  } catch {
    return "The cards server stopped. Run cards tutor open, then send again.";
  }
}

export function Tutor({ slug, cardTerms = [], unclear }: { slug: string; cardTerms?: Term[]; unclear?: string[] }) {
  const { st, load } = useSession(slug);
  const turn = current(st);
  const yourTurn = !!st?.open;
  // The session's pinned terms first; a card's why is about that card, so a borrowed term drops it.
  const terms = useMemo(() => mergeTerms(st?.terms, cardTerms.map(({ why: _, ...t }) => t)), [st?.terms, cardTerms]);
  const [sheet, setSheet] = useState(false);
  const closeSheet = useCallback(() => setSheet(false), []);
  useTermSheet(terms.length > 0, setSheet);
  useEffect(() => {
    if (!st?.topic) return;
    document.title = yourTurn ? `● Your turn · ${st.topic}` : st.topic;
    return () => { document.title = "concept cards"; };
  }, [st?.topic, yourTurn]);
  if (st === undefined) return null;
  if (!st?.topic) {
    return (
      <div className="pb-40">
        <Top title="" />
        <p className="mt-16 text-center text-fg-3">No tutoring session called <code className="font-mono">{slug}</code>.</p>
      </div>
    );
  }
  const earlier = st.turns.filter((t) => t.answer && t.turn !== turn?.turn).reverse();
  // A lesson asks nothing, so it takes no question number and leaves nothing "you said".
  const asked = st.turns.filter((t) => t.prompt.kind !== "learn");
  const n = turn ? asked.findIndex((t) => t.turn === turn.turn) + 1 : 0;
  const before = turn ? st.turns[st.turns.findIndex((t) => t.turn === turn.turn) - 1] : undefined;
  const shown = turn ? reveals(st, turn) : null;
  const prev = before?.answer && before.prompt.kind !== "learn" && !before.answer.told ? describe(before, before.answer).main : undefined;
  return (
    <TermsProvider terms={terms} unclear={unclear} onLookup={(t) => logLookup(st.topic!, t.term)}>
    {sheet && <TermSheet close={closeSheet} />}
    <SelectionBar topic={st.topic} explain={explainOn()} tutorLive />
    <div className="pb-16" data-explainable>
      <div className="[view-transition-name:tutortop]">
        <Top title={st.topic} extra={terms.length > 0 && <TermsButton />} />
        <Progress slug={slug} st={st} skill={turn?.prompt.skill} n={n} lesson={turn?.prompt.kind === "learn"} reload={load} />
      </div>
      <Announce turn={st.open} />
      {turn?.prompt.kind === "learn" ? (
        <LessonView key={`${turn.turn}:${turn.rev ?? 0}`} slug={slug} turn={turn} prompt={turn.prompt} held={shown?.turn} reload={load} />
      ) : turn ? (
        <TurnView key={turn.turn} slug={slug} turn={turn} givens={st.givens} prev={prev} held={shown?.full ? undefined : shown?.turn} released={shown?.full ? shown.turn : undefined} reload={load} />
      ) : (
        <section className="pt-5">
          <Givens items={st.givens} />
          <Status>Waiting for the tutor's first question</Status>
        </section>
      )}
      <History turns={earlier} />
    </div>
    </TermsProvider>
  );
}

// The server says in the page's first snapshot whether an explainer is set up.
const explainOn = () => {
  try { return !!JSON.parse(document.getElementById("snap")?.textContent || "{}").explain; } catch { return false; }
};

// Screen readers hear each new question once; a region that exists before the change is the one that gets announced.
function Announce({ turn }: { turn: Turn | null }) {
  return <div className="sr-only" aria-live="polite">{turn ? `New ${turn.prompt.kind === "learn" ? "lesson" : "question"}: ${turn.prompt.question}` : ""}</div>;
}

function Status({ children }: { children: string }) {
  return (
    <p className="rise mt-4 flex items-center gap-2.5 text-[15px] text-fg-2" role="status">
      <span className="breathe size-2 shrink-0 rounded-full bg-accent" aria-hidden />
      {children}
    </p>
  );
}

// The scenario's facts, one per line, so labels and values each read down a column whatever their count or length.
export function Givens({ items }: { items: { label: string; value: string }[] }) {
  if (!items.length) return null;
  return (
    <section aria-label="Givens" className="mt-5">
      <dl className="border-b border-line min-[360px]:grid min-[360px]:grid-cols-[fit-content(32%)_minmax(0,1fr)] min-[360px]:gap-x-5">
        {items.map((g, i) => (
          <div key={i} className="border-t border-line py-1 leading-snug min-[360px]:col-span-2 min-[360px]:grid min-[360px]:grid-cols-subgrid min-[360px]:items-baseline">
            <dt className="wrap-pretty min-w-0 text-[13px] text-fg-3"><TermText text={g.label} /></dt>
            <dd className="tnum wrap-pretty min-w-0 text-[15px] font-medium [overflow-wrap:anywhere]"><TermText text={g.value} /></dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const TELL = "Just tell me";
const describe = (t: Turn, a: AnswerBody): { main: string; why?: string } => {
  if (t.prompt.kind === "learn") return { main: t.prompt.beats.map((b) => b.label).join(" → ") };
  if (a.told) return { main: TELL };
  const pick = t.prompt.kind === "choice" && a.option !== undefined ? t.prompt.options[a.option]
    : t.prompt.kind === "matrix-pick" && a.cell ? `${t.prompt.rows[a.cell[0]]} / ${t.prompt.cols[a.cell[1]]}` : undefined;
  const num = a.value !== undefined ? `${a.value}${t.prompt.kind === "number" && t.prompt.unit ? ` ${t.prompt.unit}` : ""}` : undefined;
  return { main: pick ?? num ?? a.text ?? "", why: pick !== undefined || num !== undefined ? a.text : undefined };
};

function TurnView({ slug, turn, givens, prev, held, released, reload }: { slug: string; turn: Turn; givens: State["givens"]; prev?: string; held?: Turn; released?: Turn; reload: () => void }) {
  const p = turn.prompt;
  // Sent shows at once (no wait on the network), and stays until the server confirms or refuses.
  const [sent, setSent] = useState<AnswerBody | null>(null);
  const [tried, setTried] = useState<{ answer: AnswerBody; rev?: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answer = turn.answer ?? sent;
  const explored = useExplored(JSON.stringify(p.show));
  const send = async (said: AnswerBody, picked = said) => {
    const a = { ...said, ...explored.taken() };
    setError(null);
    setSent(a);
    const err = await post(slug, "answer", { turn: turn.turn, answer: a, rev: turn.rev ?? 0 });
    if (err) { setTried({ answer: picked, rev: turn.rev }); setSent(null); setError(err); reload(); return; }
    sessionStorage.removeItem(`cc-draft-${turn.turn}`);
    reload();
  };
  // Shows at once, and comes back if the server refuses. An amended question can be flagged again.
  const [flagging, setFlagging] = useState<number | null>(null);
  const rev = turn.rev ?? 0;
  const flag = async () => {
    setError(null);
    setFlagging(rev);
    const err = await post(slug, "flag", { turn: turn.turn, rev });
    if (err) { setFlagging(null); setError(err); }
    reload();
  };
  const steps = p.show?.type === "Steps" ? (p.show.props as { title: string; steps: Step[] }) : null;
  const notes = <Notes notes={turn.notes ?? []} />;
  const stepList = steps && <Method name={steps.title} steps={steps.steps} />;
  return (
    <section className="pt-4">
      {p.lead && prev && <p className="mb-1 truncate text-[13px] text-fg-3">You said: {prev}</p>}
      {p.lead && <Lead text={p.lead} deeper={p.deeper} />}
      {held && <Shown turn={held} />}
      {turn.rev && !answer && <p key={turn.rev} className="rise mb-1 text-[13px] text-accent">The tutor reworded this question</p>}
      <h1 className={`wrap-pretty max-w-[34em] whitespace-pre-line font-semibold leading-[1.2] tracking-[-0.03em] transition-colors duration-300 ${p.question.length > 160 ? "text-sub" : "text-head"} ${answer ? "text-fg-2" : ""}`}><TermText text={p.question} /></h1>
      <Givens items={givens} />
      {released?.prompt.reveal ? <Reveal turn={released} reveal={released.prompt.reveal} about={released === turn ? undefined : released.prompt.question} /> : p.show && !steps && <div className={`picture mt-5 ${WIDTH[p.show.type] ?? ""}`}>{picture(turn, explored)}</div>}
      {answer ? <>{answer.told ? <Notes notes={hints(turn).before} /> : notes}{stepList}<Sent turn={turn} answer={answer} /></> : (
        <Compose key={shape(p)} turn={turn} send={send} tell={(picked) => send({ told: true }, picked)} flag={flag} flagged={flagging === rev || turn.flag?.rev === rev} initial={tried && tried.rev === turn.rev ? tried.answer : null} error={error}>
          {notes}
          {turn.method && <Method name={turn.method.name} steps={turn.method.steps} by={turn.method} />}
          {stepList}
        </Compose>
      )}
    </section>
  );
}

// What an answer has to fit. An amended question that still takes the same answer keeps the box, its text and its focus.
const shape = (p: Turn["prompt"]) => JSON.stringify([p.kind, p.kind === "choice" ? [p.options, p.explain] : p.kind === "number" ? [p.min, p.max, p.step, p.unit] : p.kind === "matrix-pick" ? [p.rows, p.cols, p.cells] : null]);

// The tutor's reaction to the last answer. A long one shows its start, so the question stays on the first screen.
function Lead({ text, deeper }: { text: string; deeper?: Deeper }) {
  const [sheet, setSheet] = useState(false);
  const closeSheet = useCallback(() => setSheet(false), []);
  useKeys({ d: () => { if (deeper) setSheet(true); } });
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const box = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const el = box.current!;
    // Measured only while clamped, so the button that opened it stays put (and keeps focus) to close it.
    const seen = new ResizeObserver(() => { if (getComputedStyle(el).webkitLineClamp !== "none") setCut(el.scrollHeight > el.clientHeight + 1); });
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return (
    <div className="mb-3 max-w-[68ch] text-[15px] leading-relaxed text-fg-2">
      {/* Tabbing to a term or link past the cut opens the rest. */}
      <p ref={box} onFocus={() => cut && setOpen(true)} className={`wrap-pretty whitespace-pre-line ${open ? "" : "line-clamp-4"}`}><Said text={text} /></p>
      {(cut || open || deeper) && (
        <div className="-ml-2 flex flex-wrap text-[13px] text-fg-3">
          {(cut || open) && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="press rounded-full px-2 py-0.5 hover:text-fg">{open ? "Less" : "More"}</button>}
          {deeper && <button type="button" aria-haspopup="dialog" onClick={() => setSheet(true)} className="press rounded-full px-2 py-0.5 hover:text-fg">Go deeper<span className="ml-1.5" aria-hidden>›</span></button>}
        </div>
      )}
      {sheet && deeper && <DeeperSheet deeper={deeper} close={closeSheet} />}
    </div>
  );
}

const Said = ({ text }: { text: string }) => said(text).map((x, i) => (typeof x === "string" ? <TermText key={i} text={x} /> : <Out key={i} url={x.url}>{x.site}</Out>));

const Out = ({ url, title, children }: { url: string; title?: string; children: string }) => (
  <a href={url} title={title} target="_blank" rel="noreferrer" className="text-fg-2 underline decoration-line-strong underline-offset-[3px] hover:text-fg">{children}</a>
);

type Step = { label: string; body: string; code?: string };

// How to work the question out, all steps at once, above the box it helps fill. Put away, it keeps the step names.
function Method({ name, steps, by }: { name: string; steps: Step[]; by?: LibraryMethod }) {
  const [open, setOpen] = useState(() => sessionStorage.getItem("cc-method") !== "away");
  const toggle = () => { sessionStorage.setItem("cc-method", open ? "away" : "open"); setOpen(!open); };
  const labels = steps.map((x) => x.label.replace(/^\d+[.)]\s*/, ""));
  return (
    <section aria-label={name} className="mt-5 text-[14.5px] leading-snug">
      <div className="flex flex-wrap items-baseline gap-x-2.5">
        <h2 className="min-w-0 font-medium">
          <button type="button" aria-expanded={open} onClick={toggle} className="press -ml-2 rounded-full px-2 py-1 text-left hover:bg-surface">
            {name}<span className={`ml-1.5 inline-block text-fg-3 transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`} aria-hidden>›</span>
          </button>
        </h2>
        {by && <span className="shrink-0 text-[13px] text-fg-3"><Out url={by.source.url} title={by.source.title}>{by.author}</Out></span>}
      </div>
      {open ? (
        <ol className="mt-1.5 grid gap-y-1.5 min-[480px]:grid-cols-[max-content_minmax(0,1fr)] min-[480px]:gap-x-4">
          {steps.map((x, i) => (
            <li key={i} className="min-[480px]:col-span-2 min-[480px]:grid min-[480px]:grid-cols-subgrid">
              <span className="mr-2 font-medium">{labels[i]}</span>
              <span className="wrap-pretty text-fg-2"><Inline text={x.body} />{x.code && <code className="mt-1 block overflow-x-auto whitespace-pre font-mono text-[12.5px] [overflow-wrap:normal]">{x.code}</code>}</span>
            </li>
          ))}
        </ol>
      ) : <p className="mt-0.5 text-[13px] text-fg-3">{labels.join(" → ")}</p>}
    </section>
  );
}

// The tutor's replies to an Ask tutor. A new one is announced and brought into view.
function Notes({ notes }: { notes: { at: string; text: string }[] }) {
  const last = useRef<HTMLDivElement>(null);
  const seen = useRef(notes.length);
  useEffect(() => {
    if (notes.length > seen.current) last.current?.scrollIntoView({ block: "nearest" });
    seen.current = notes.length;
  }, [notes.length]);
  return (
    <div aria-live="polite">
      {notes.map((n) => (
        <div key={n.at} ref={last} className="rise mt-5 max-w-[68ch] scroll-mb-44 text-[15px] leading-snug">
          <div className="text-[12px] font-medium text-accent">Tutor</div>
          <p className="wrap-pretty mt-0.5 whitespace-pre-line"><Said text={n.text} /></p>
        </div>
      ))}
    </div>
  );
}

function Sent({ turn, answer }: { turn: Turn; answer: AnswerBody }) {
  const { main, why } = describe(turn, answer);
  const m = turn.answer && turn.method;
  return (
    <>
      <div className="rise mt-7 rounded-2xl bg-surface px-4 py-3.5 shadow-[inset_0_0_0_1px_var(--line)]">
        <div className="text-[12px] text-fg-3">You</div>
        <p className="wrap-pretty mt-1 whitespace-pre-line text-[16px] leading-relaxed">{main}</p>
        {why && <p className="wrap-pretty mt-1.5 whitespace-pre-line text-[15px] leading-relaxed text-fg-2">{why}</p>}
      </div>
      {answer.told && <Notes notes={hints(turn).telling} />}
      {!(answer.told && (turn.revealed || hints(turn).telling.length)) && <Status>Waiting for the tutor</Status>}
      {/* Held back until the answer is saved: a trap can give it away, and a failed save reopens the question. */}
      {m && (
        <section aria-label={m.name} className="mt-9 max-w-[68ch]">
          <h2 className="font-medium">{m.name}</h2>
          <p className="mt-0.5 text-[13px] text-fg-3"><Source m={m} /></p>
          <After m={m} />
        </section>
      )}
    </>
  );
}

/** Two ways out of a question that aren't an answer. Neither sends what the learner typed. */
function WaysOut({ tell, flag, flagged, className }: { tell: () => void; flag: () => void; flagged: boolean; className: string }) {
  const quiet = "press rounded-full px-2 py-1.5 hover:text-fg";
  return (
    <div className={`flex-wrap items-center text-[12.5px] leading-tight text-fg-3 ${className}`}>
      <button type="button" onClick={tell} className={quiet}>{TELL}</button>
      <button type="button" aria-disabled={flagged} onClick={() => { if (!flagged) flag(); }} className={flagged ? "cursor-default rounded-full px-2 py-1.5 text-accent" : quiet}>{flagged ? "Flagged for the tutor" : "Flag question"}</button>
    </div>
  );
}

function Compose({ turn, send, tell, flag, flagged, initial, error, children }: { turn: Turn; send: (a: AnswerBody) => void; tell: (picked: AnswerBody) => void; flag: () => void; flagged: boolean; initial: AnswerBody | null; error: string | null; children: ReactNode }) {
  const p = turn.prompt;
  const saved = `cc-draft-${turn.turn}`;
  const [text, setText] = useState(() => sessionStorage.getItem(saved) ?? "");
  const [option, setOption] = useState<number | null>(initial?.option ?? null);
  const [cell, setCell] = useState<Cell | null>(initial?.cell ?? null);
  const range = p.kind === "number" ? p : null;
  // No step given: whole numbers for a whole-number range, else 100 stops, so a count never comes back as 13.427.
  const step = range ? range.step ?? (Number.isInteger(range.min) && Number.isInteger(range.max) ? 1 : (range.max - range.min) / 100) : 1;
  const [value, setValue] = useState(() => initial?.value ?? (range ? snap(range.min + GUESS_START * (range.max - range.min), range.min, step) : 0));
  const [touched, setTouched] = useState(initial?.value !== undefined);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { sessionStorage.setItem(saved, text); }, [saved, text]);
  const slider = useRef<HTMLInputElement>(null);
  useEffect(() => { (p.kind === "text" ? box.current : slider.current)?.focus({ preventScroll: true }); }, [p.kind]);
  const why = p.kind === "matrix-pick" || (p.kind === "choice" && !!p.explain);
  const needsText = p.kind === "text" || why;
  const ready = p.kind === "matrix-pick" ? cell !== null && text.trim().length > 0 : p.kind === "text" ? text.trim().length > 0 : p.kind === "choice" ? option !== null && (!p.explain || text.trim().length > 0) : touched;
  const hint = p.kind === "number" ? "Drag to answer" : p.kind === "choice" ? (option === null ? "Pick an answer" : "Say why") : p.kind === "matrix-pick" ? (cell === null ? "Pick an outcome" : "Say why") : "";
  const submit = () => {
    if (!ready) return;
    send(p.kind === "matrix-pick" ? { cell: cell!, text: text.trim() } : p.kind === "text" ? { text: text.trim() } : p.kind === "choice" ? { option: option!, ...(text.trim() ? { text: text.trim() } : {}) } : { value });
  };
  // What he had picked goes along only to put it back if the save fails.
  const out = { tell: () => tell({ ...(option !== null ? { option } : {}), ...(cell ? { cell } : {}), ...(touched ? { value } : {}) }), flag, flagged };
  // A pick by number key or mouse moves on to the why; arrows keep moving through the options, and a tap brings up no keyboard.
  const list = useRef<HTMLOListElement>(null);
  const pick = (i: number) => {
    setOption(i);
    if (needsText && matchMedia("(hover: hover)").matches) box.current?.focus({ preventScroll: true });
    else list.current?.querySelectorAll<HTMLElement>('[role="radio"]')[i]?.focus();
  };
  const pickCell = (c: Cell) => {
    setCell(c);
    if (matchMedia("(hover: hover)").matches) box.current?.focus({ preventScroll: true });
  };
  useKeys(p.kind === "choice" ? Object.fromEntries(p.options.map((_, i) => [String(i + 1), (e) => { e.preventDefault(); pick(i); }])) : {});
  // On an option, Enter picks it; once the answer is ready, Enter sends from there too.
  useKeys({ Enter: (e) => { if (!(e.target as HTMLElement).closest(ready ? 'button:not([role="radio"]),a,summary' : "button,a,summary")) { e.preventDefault(); submit(); } } });
  return (
    <>
      {p.kind === "choice" && (
        <ol ref={list} className="mt-5" role="radiogroup" aria-label="Options" onKeyDown={(e) => radioKeys(e, p.options.length, option, setOption)}>
          {p.options.map((o, i) => (
            <li key={i} className="flex flex-col">
              <button type="button" role="radio" aria-checked={option === i} tabIndex={(option ?? 0) === i ? 0 : -1} onClick={() => pick(i)}
                className={`press bleed flex items-baseline gap-3.5 border-t border-line py-3 text-left text-[16px] hover:bg-surface ${i === p.options.length - 1 ? "border-b" : ""} ${option === i ? "bg-accent-soft text-fg" : "text-fg-2"}`}>
                <span className={`tnum w-4 shrink-0 font-mono text-[12px] ${option === i ? "text-accent" : "text-fg-3"}`}>{i + 1}</span>
                <span className="wrap-pretty min-w-0 flex-1">{o}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {p.kind === "matrix-pick" && <Payoffs game={p} cell={cell} pick={pickCell} set={setCell} />}
      {children}
      <div className="dock">
        {error && <p role="alert" className="mb-2 text-[14px] text-miss">{error}</p>}
        <div className="rounded-2xl bg-surface p-2 shadow-[inset_0_0_0_1px_var(--line-strong)] transition-shadow duration-150 has-[textarea:focus]:shadow-[inset_0_0_0_1.5px_var(--accent)]">
          {needsText && (
            <WordsBox box={box} value={text} set={setText} send={submit} rows={why ? 1 : 2} aria-label={why ? "Why?" : "Your answer"}
              placeholder={why ? "Why?" : "Your answer"}
              className="max-h-[38dvh] bg-transparent px-2 pt-1.5 leading-normal" />
          )}
          {range && (
            <div className="tnum flex items-center gap-3 px-2 text-[12px] text-fg-3">
              <span>{range.min.toLocaleString()}</span>
              <input ref={slider} type="range" aria-label="Your answer" min={range.min} max={range.max} step={step} value={value}
                aria-valuetext={`${value.toLocaleString()}${range.unit ? ` ${range.unit}` : ""}`}
                onChange={(e) => { setValue(e.currentTarget.valueAsNumber); setTouched(true); }}
                style={{ ["--fill" as string]: `${((value - range.min) / (range.max - range.min)) * 100}%` }} className="min-w-0" />
              <span>{range.max.toLocaleString()}</span>
            </div>
          )}
          <div className="mt-1 flex flex-wrap items-center gap-x-1 pl-2 [&>:last-child]:ml-auto">
            {/* A pane too narrow for one row gets them under the box, so the box never grows over the question. */}
            <WaysOut {...out} className="-ml-2 flex max-[400px]:hidden" />
            {range && touched
              ? <span className="tnum min-w-0 flex-1 pr-2 text-right text-num font-semibold leading-tight tracking-[-0.03em]">{value.toLocaleString()}{range.unit && <span className="ml-1.5 text-[15px] font-normal tracking-normal text-fg-3">{range.unit}</span>}</span>
              : <span className="min-w-0 flex-1 pr-2 text-right text-[13px] text-fg-3 max-[520px]:sr-only">{ready ? "" : hint}</span>}
            <button type="button" onClick={submit} disabled={!ready} className="press shrink-0 rounded-full bg-fg px-5 py-2 text-[14px] font-semibold text-canvas disabled:opacity-35">Send<Key k="↵" /></button>
          </div>
        </div>
      </div>
      <WaysOut {...out} className="-ml-2 flex min-[401px]:hidden" />
    </>
  );
}

// A radio group is one Tab stop; arrows move both the choice and the focus, as native radios do.
function radioKeys(e: React.KeyboardEvent<HTMLElement>, count: number, at: number | null, set: (i: number) => void) {
  const d = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
  if (!d) return;
  e.preventDefault();
  e.stopPropagation();
  const next = ((at ?? (d > 0 ? -1 : 0)) + d + count) % count;
  set(next);
  (e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next])?.focus();
}

// Rounded to the decimals of the step and the start, so 0.1 steps give 0.3, never 0.30000000000000004.
const snap = (v: number, min: number, step: number) => {
  const places = Math.max(...[step, min].map((n) => (String(n).split(".")[1] ?? "").length));
  return Number((min + Math.round((v - min) / step) * step).toFixed(Math.min(places, 10)));
};

// Drawings that grow with the page. Past these widths their labels outgrow the question's own text, and the tall ones
// push their slider or axis under the answer box.
const WIDTH: Record<string, string> = { Split: "max-w-[520px]", Flow: "max-w-[520px]", Delta: "max-w-[520px]", Dots: "max-w-[520px]", Plot: "max-w-[520px]", Scene: "max-w-[420px]", Loop: "max-w-[420px]" };

/** Keyed by what it draws: a drawing keeps its step, view and slider in state, and an amended one starts over. */
export const picture = ({ turn, prompt: { show } }: Pick<Turn, "turn" | "prompt">, explored?: Exploring) => show && <Picture key={JSON.stringify(show)} turn={turn} type={show.type} props={show.props} explored={explored} />;

type Exploring = ReturnType<typeof useExplored>;
/** What the learner did in the turn's drawing, for the tutor. A drag is one move, at the value where it paused. */
function useExplored(drawing: string | undefined) {
  return useMemo(() => {
    const start = Date.now();
    let moves: (Explored["moves"][number] & { ms: number })[] = [], state: Explored["state"];
    return {
      explore: (control: string, value: string) => {
        const ms = Date.now(), last = moves.at(-1);
        if (last?.control === control && ms - last.ms < 800) Object.assign(last, { value, ms });
        else moves = [...moves, { control, value, ms, at: Math.round((ms - start) / 1000) }].slice(-40);
      },
      exploreState: (s: NonNullable<Explored["state"]>) => { state = s; },
      taken: (): { explored?: Explored } => (moves.length ? { explored: { moves: moves.map(({ ms: _, ...m }) => m), ...(state ? { state } : {}) } } : {}),
    };
  }, [drawing]); // eslint-disable-line react-hooks/exhaustive-deps -- a new drawing starts a new log, so its moves can't be mixed with the old one's
}

/** The last question's reveal, one tap away: the next question can arrive before the learner has looked at it. */
function Shown({ turn, past = false }: { turn: Turn; past?: boolean }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useKeys(past ? {} : { r: () => setOpen(true) });
  const { reveal } = turn.prompt;
  if (!reveal) return null;
  return (
    <>
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)} className={`press -ml-2 rounded-full px-2 py-0.5 text-left text-[13px] ${past ? "mt-1 text-fg-3 hover:text-fg" : "mb-2 text-accent"}`}>{past ? "What happens" : "What happened last time"}<span className="ml-1.5" aria-hidden>›</span></button>
      {open && <Sheet kicker="What happens" title={turn.prompt.question} k="r" close={close}><Held turn={turn} reveal={reveal} /></Sheet>}
    </>
  );
}

/** What happens, where the question's picture was, once the tutor releases it. */
function Reveal({ turn, reveal, about }: { turn: Turn; reveal: NonNullable<Turn["prompt"]["reveal"]>; about?: string }) {
  return (
    <section aria-label="What happens" className="rise mt-5 border-t border-line pt-4">
      <h2 className="mb-2 text-[13px] font-medium text-accent">What happens</h2>
      {about && <p className="wrap-pretty mb-2 text-[13px] text-fg-3">{about}</p>}
      <Held turn={turn} reveal={reveal} />
    </section>
  );
}

const Held = ({ turn, reveal }: { turn: Turn; reveal: NonNullable<Turn["prompt"]["reveal"]> }) => (
  <div className="mt-2">
    {reveal.text && <div className="mb-4 max-w-[62ch] space-y-2 text-[16px] leading-relaxed"><Prose text={reveal.text} /></div>}
    {reveal.show && <div className={`picture ${WIDTH[reveal.show.type] ?? ""}`}><Picture turn={turn.turn} type={reveal.show.type} props={reveal.show.props} /></div>}
  </div>
);

/** A lesson: one drawing, a few steps that move it on, and nothing to answer. */
function LessonView({ slug, turn, prompt: p, held, reload }: { slug: string; turn: Turn; held?: Turn; prompt: Extract<Turn["prompt"], { kind: "learn" }>; reload: () => void }) {
  const lesson = useLesson(p.beats);
  const explored = useExplored(turn.turn);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = !!turn.answer || sent;
  const show = p.beats[lesson.at]!.show ?? p.show;
  const act = async () => {
    if (done) return;
    if (!lesson.done) return lesson.forward();
    setError(null);
    setSent(true);
    const err = await post(slug, "answer", { turn: turn.turn, answer: { seen: p.beats.length, ...explored.taken() }, rev: turn.rev ?? 0 });
    if (err) { setSent(false); setError(err); }
    reload();
  };
  useKeys({ Enter: (e) => { if (!(e.target as HTMLElement).closest('button:not([role="tab"]),a,summary')) { e.preventDefault(); act(); } } });
  return (
    <section className="pt-4">
      {p.lead && <Lead text={p.lead} deeper={p.deeper} />}
      {held && <Shown turn={held} />}
      <h1 className="wrap-pretty mb-4 max-w-[34em] text-head font-semibold leading-[1.2] tracking-[-0.03em]"><TermText text={p.question} /></h1>
      <LessonSteps steps={p.beats} lesson={lesson} />
      {show && <div className={`picture ${WIDTH[show.type] ?? ""}`}><Picture key={JSON.stringify(show)} turn={turn.turn} type={show.type} props={show.props} explored={explored} step={lesson.at} /></div>}
      <Notes notes={turn.notes ?? []} />
      {done ? <Status>Waiting for the tutor</Status> : (
        <div className="dock">
          {error && <p role="alert" className="mb-2 text-[14px] text-miss">{error}</p>}
          <button type="button" onClick={act} className="press min-h-11 max-w-full rounded-full bg-fg px-5 py-2.5 text-[14px] font-semibold leading-tight text-canvas">{lesson.done ? "Ready for a question" : `Next: ${lesson.next!.label}`}<Key k="↵" /></button>
        </div>
      )}
    </section>
  );
}

// A drawing from the cards kit inside a turn. Beats expect a card around them; a turn has none, so it gets an empty one.
function Picture({ turn, type, props, explored, step }: { turn: string; type: string; props: Record<string, unknown>; explored?: Exploring; step?: number }) {
  const [act, setAct] = useState<Action>(null);
  const card = useMemo(() => ({ id: turn, concept: "", misconceptions: [], spec: { root: "x", elements: {} } }) as unknown as Card, [turn]);
  const ctx = useMemo(() => ({ card, mode: "learn" as const, ready: () => {}, action: setAct, onAnswer: () => {}, active: false, explore: explored?.explore, exploreState: explored?.exploreState, step }), [card, explored, step]);
  const C = (beats as Record<string, FC<{ props: unknown }> | undefined>)[type];
  if (!C) return null;
  return (
    <BeatContext.Provider value={ctx}>
      <div className="flat"><C props={props} /></div>
      {act && "run" in act && <button type="button" onClick={act.run} className="press mt-5 rounded-full bg-raised px-5 py-2 text-[14px] font-semibold shadow-[inset_0_0_0_1px_var(--line-strong)]">{act.label}</button>}
    </BeatContext.Provider>
  );
}

// Levels the tutor just changed glow for a moment, so a change never happens silently.
function useChanged(skills: SkillState[]) {
  const prev = useRef<Map<string, number> | null>(null);
  const [changed, setChanged] = useState<Map<string, number>>(new Map());
  useEffect(() => {
    const now = new Map(skills.map((k) => [k.id, k.level]));
    const before = prev.current;
    prev.current = now;
    if (!before) return;
    const moved = new Map([...now].filter(([id, l]) => before.has(id) && before.get(id) !== l).map(([id]) => [id, before.get(id)!]));
    if (moved.size) setChanged(moved);
  }, [skills]);
  // The glow expires on its own clock, so later unrelated refreshes can't cancel it.
  useEffect(() => {
    if (!changed.size) return;
    const t = setTimeout(() => setChanged(new Map()), 2600);
    return () => clearTimeout(t);
  }, [changed]);
  return changed;
}

const Bars = ({ level, target }: { level: number; target: number }) => (
  <span className="flex shrink-0 gap-[3px]" aria-hidden>
    {[1, 2, 3, 4, 5].map((n) => (
      <span key={n} style={{ transitionDelay: `${(n - 1) * 60}ms` }}
        className={`h-[14px] w-[6px] rounded-[2px] transition-colors duration-500 motion-reduce:transition-none ${n <= level ? (level >= target ? "bg-ok" : "bg-fg") : n <= target ? "bg-line-strong" : "bg-line"}`} />
    ))}
  </span>
);

// One line of progress: the skill in play, or the one whose level just moved. It opens the whole map.
function Progress({ slug, st, skill, n, lesson, reload }: { slug: string; st: State; skill?: string; n: number; lesson: boolean; reload: () => void }) {
  const map = useRef<HTMLDialogElement>(null);
  const changed = useChanged(st.skills);
  const k = st.skills.find((x) => changed.has(x.id)) ?? st.skills.find((x) => x.id === (skill ?? st.focus)) ?? st.skills[0]!;
  const from = changed.get(k.id);
  const news = st.skills.filter((x) => changed.has(x.id)).map((x) => `${x.label}: ${changed.get(x.id)} to ${x.level} of 5`).join(". ");
  return (
    <>
      <div className="sr-only" aria-live="polite">{news}</div>
      <div className="mt-3 flex items-center justify-between gap-x-3 text-[12.5px] max-[300px]:flex-wrap text-fg-3">
        <span className="shrink-0">{n > 0 ? `Question ${n}` : lesson && "Lesson"}</span>
        <button type="button" aria-haspopup="dialog" onClick={() => map.current?.showModal()}
          className={`press -mr-2 flex min-w-0 items-center gap-2.5 rounded-full px-2 py-1 duration-700 hover:text-fg ${from === undefined ? "" : k.level > from ? "bg-ok-soft" : "bg-miss-soft"}`}>
          <span className="min-w-0 truncate [overflow-wrap:normal] max-[300px]:sr-only">{k.label}</span>
          <Bars level={k.level} target={st.target} />
          <span className="tnum shrink-0"><span className="sr-only">level </span>{k.level}/5</span>
          <span aria-hidden>›</span>
        </button>
      </div>
      {/* Keys stay with the open map, so 1-5 and Enter can't answer the question behind it. */}
      <dialog ref={map} tabIndex={-1} aria-label="Skill map" onKeyDown={(e) => e.stopPropagation()} onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}
        className="map pop">
        <SkillMap slug={slug} st={st} changed={changed} reload={reload} close={() => map.current?.close()} />
      </dialog>
    </>
  );
}

function SkillMap({ slug, st, changed, reload, close }: { slug: string; st: State; changed: Map<string, number>; reload: () => void; close: () => void }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const atTarget = st.skills.filter((k) => k.level >= st.target).length;
  const branches = [...new Set(st.skills.map((k) => k.branch))];
  return (
    <div className="p-5">
      <div className="mb-1 flex items-baseline justify-between gap-3 text-[12.5px] text-fg-3">
        <h2 className="tnum">{atTarget} of {st.skills.length} at {st.target}/5</h2>
        <button type="button" onClick={close} className="press -mr-2 shrink-0 whitespace-nowrap rounded-full px-2 py-1 hover:text-fg">Close<kbd className="ml-1.5 max-[440px]:hidden">esc</kbd></button>
      </div>
      {branches.map((b) => (
        <div key={b ?? ""}>
          {b && <h3 className="pb-1 pt-4 text-[12.5px] text-fg-3">{b}</h3>}
          <ul className="border-y border-line">
            {st.skills.filter((k) => k.branch === b).map((k) => (
              <li key={k.id} className="border-t border-line first:border-t-0">
                <Skill k={k} focus={st.focus === k.id} target={st.target} from={changed.get(k.id)} open={openId === k.id} toggle={() => setOpenId(openId === k.id ? null : k.id)} slug={slug} reload={reload} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function Skill({ k, focus, target, from, open, toggle, slug, reload }: { k: SkillState; focus: boolean; target: number; from?: number; open: boolean; toggle: () => void; slug: string; reload: () => void }) {
  const up = from !== undefined && k.level > from;
  return (
    <div className="flex flex-col">
      <button type="button" onClick={toggle} aria-expanded={open}
        className={`press relative -mx-3 flex items-center gap-3 rounded-lg px-3 py-3 text-left transition-colors duration-700 hover:bg-surface max-[300px]:flex-wrap max-[300px]:gap-y-1.5 ${from !== undefined ? (up ? "bg-ok-soft" : "bg-miss-soft") : ""}`}>
        <span className={`absolute top-1/2 left-0 size-1.5 -translate-y-1/2 rounded-full transition-opacity duration-300 ${focus ? "bg-accent shadow-[0_0_10px_var(--accent)]" : "opacity-0"}`} aria-hidden />
        <span className="min-w-0 flex-1 text-[15px] leading-snug max-[300px]:basis-full">
          {k.label}
          {focus && <span className="sr-only"> (current focus)</span>}
          {k.dispute && <span className="mt-0.5 block text-[12.5px] text-fg-3">You said {k.dispute.level}/5. The tutor will check.</span>}
        </span>
        <Bars level={k.level} target={target} />
        <span className="tnum w-7 shrink-0 text-right text-[12.5px] text-fg-3"><span className="sr-only">level </span>{k.level}/5</span>
      </button>
      {open && <SkillDetail k={k} slug={slug} reload={reload} />}
    </div>
  );
}

function SkillDetail({ k, slug, reload }: { k: SkillState; slug: string; reload: () => void }) {
  const [disputing, setDisputing] = useState(false);
  const [level, setLevel] = useState(k.level < 5 ? k.level + 1 : 4);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const levels = useRef<HTMLDivElement>(null);
  useEffect(() => { if (disputing) levels.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus(); }, [disputing]);
  const send = async () => {
    setPending(true);
    const err = await post(slug, "dispute", { skill: k.id, level, reason: reason.trim() });
    setPending(false);
    if (err) return setError(err);
    setDisputing(false);
    reload();
  };
  return (
    <div className="rise pb-4 pl-5">
      <p className="text-[13px] text-fg-3">{k.level}/5 · {LEVELS[k.level]}</p>
      {k.history.length > 0 ? (
        <ul className="mt-2 space-y-1.5">
          {[...k.history].reverse().slice(0, 4).map((h) => (
            <li key={h.at} className="wrap-pretty text-[14px] text-fg-2"><span className="tnum mr-2 text-fg-3">{h.level}/5</span>{h.evidence}</li>
          ))}
        </ul>
      ) : <p className="mt-2 text-[14px] text-fg-3">Not checked yet.</p>}
      {!disputing ? (
        <button type="button" onClick={() => setDisputing(true)} className="press mt-3 -ml-2 rounded-full px-2 py-1 text-[13px] text-accent hover:bg-surface">Disagree with this level</button>
      ) : (
        <div className="mt-3">
          <div ref={levels} className="flex flex-wrap gap-1" role="radiogroup" aria-label="Your level" onKeyDown={(e) => radioKeys(e, 6, level, setLevel)}>
            {[0, 1, 2, 3, 4, 5].map((n) => (
              <button key={n} type="button" role="radio" aria-checked={level === n} tabIndex={level === n ? 0 : -1} onClick={() => setLevel(n)}
                className={`press tnum size-9 rounded-full text-[14px] ${level === n ? "bg-fg font-semibold text-canvas" : "bg-surface text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]"}`}>{n}</button>
            ))}
          </div>
          <p className="mt-1.5 text-[12.5px] text-fg-3">{LEVELS[level]}</p>
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="What have you shown that it missed?" aria-label="Why"
            className="mt-3 block w-full resize-none rounded-xl bg-surface px-3.5 py-2.5 text-[16px] text-fg shadow-[inset_0_0_0_1px_var(--line-strong)] outline-none placeholder:text-fg-3 sm:text-[15px] focus:shadow-[inset_0_0_0_1.5px_var(--accent)]" />
          {error && <p role="alert" className="mt-2 text-[13px] text-miss">{error}</p>}
          <div className="mt-2 flex gap-1">
            <button type="button" disabled={!reason.trim() || pending || level === k.level} onClick={send} className="press rounded-full bg-fg px-4 py-1.5 text-[13px] font-semibold text-canvas disabled:opacity-35">Send to tutor</button>
            <button type="button" onClick={() => setDisputing(false)} className="press rounded-full px-3 py-1.5 text-[13px] text-fg-2 hover:text-fg">Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

function History({ turns }: { turns: Turn[] }) {
  if (!turns.length) return null;
  return (
    <details className="group mt-12">
      <summary className="press -ml-2 inline-flex whitespace-nowrap max-[300px]:whitespace-normal cursor-pointer list-none items-center gap-1.5 rounded-full px-2 py-1 text-[12.5px] font-medium text-fg-3 hover:text-fg">
        Earlier questions <span className="tnum">({turns.length})</span>
        <span className="transition-transform duration-200 group-open:rotate-90 motion-reduce:transition-none" aria-hidden>›</span>
      </summary>
      <ol className="mt-3 border-b border-line">
        {turns.map((t) => {
          const { main, why } = describe(t, t.answer!);
          return (
            <li key={t.turn} className="border-t border-line py-3.5">
              <p className="wrap-pretty whitespace-pre-line text-[14px] text-fg-3">{t.prompt.question}</p>
              <p className="wrap-pretty mt-1.5 whitespace-pre-line text-[15px] text-fg">{main}</p>
              {why && <p className="wrap-pretty mt-1 whitespace-pre-line text-[14px] text-fg-2">{why}</p>}
              {t.answer?.told && t.notes?.map((n) => <p key={n.at} className="wrap-pretty mt-1 whitespace-pre-line text-[14px] text-fg-2"><Said text={n.text} /></p>)}
              {t.revealed && <Shown turn={t} past />}
            </li>
          );
        })}
      </ol>
    </details>
  );
}

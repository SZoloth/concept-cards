import { createContext, Fragment, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { MapRow, RunCheckProps } from "../src/code/types.ts";
import { mapHeadline, mapOrder, shortPath, splitAsk, undent } from "./code-text.ts";
import { remember, remembered, useAction, useBeat } from "./beat.ts";
import { FIELD, Top, WordsBox } from "./chrome.tsx";
import { Inline } from "./inline.tsx";
import { GotMissed, Kicker, useEdgeFade } from "./registry.tsx";
import { postJson, postMark, postWords, type CodeAnswer, type CodeReply } from "./reviews.ts";

// Code checks: one screen that asks an open question about a shipped change, then shows the answer and the run that proves it.

/** Milliseconds the question has been on screen, leaving out time in another tab. */
function useTimeOnScreen(active: boolean, before: number) {
  const clock = useRef({ total: before, since: 0 });
  useEffect(() => {
    const c = clock.current;
    const stop = () => { if (c.since) c.total += performance.now() - c.since; c.since = 0; };
    const on = () => { stop(); if (active && document.visibilityState === "visible") c.since = performance.now(); };
    on();
    document.addEventListener("visibilitychange", on);
    return () => { document.removeEventListener("visibilitychange", on); stop(); };
  }, [active]);
  return () => Math.round(clock.current.total + (clock.current.since ? performance.now() - clock.current.since : 0));
}

// Shown character for character: a font may otherwise draw >= or == as one sign. The whole screen has it off as well, for code in a sentence.
const VERBATIM = "font-mono [font-variant-ligatures:none]";

/** A path that breaks after a slash before it breaks inside a name. */
export const Path = ({ file }: { file: string }) => <>{shortPath(file).split(/(?<=\/)/).map((part, i) => <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>)}</>;

/** Code as written. A long line scrolls inside the box; the gutter (line numbers, or a diff's signs) stays put. */
export function CodeBox({ gutter, label, quiet = false, children }: { gutter?: string[]; label: string; quiet?: boolean; children: ReactNode }) {
  const [ref, fade] = useEdgeFade<HTMLPreElement>();
  return (
    <div className={`bleed flex max-h-[60dvh] gap-3.5 overflow-y-auto bg-surface py-4 text-[13px] leading-relaxed ${quiet ? "text-fg-2" : ""} ${VERBATIM} max-[300px]:gap-2.5 max-[300px]:text-[12px]`}>
      {gutter && <div aria-hidden className="tnum shrink-0 select-none whitespace-pre text-right text-fg-3">{gutter.join("\n")}</div>}
      <pre ref={ref} role="region" aria-label={label} tabIndex={fade ? 0 : undefined} className={`min-w-0 flex-1 overflow-x-auto overscroll-x-contain [overflow-wrap:normal] [tab-size:2] ${fade}`}>
        <span className="inline-block">{children}</span>
      </pre>
    </div>
  );
}

const Label = ({ children }: { children: ReactNode }) => <h3 className="mb-1.5 text-[13px] text-fg-3 [overflow-wrap:anywhere]">{children}</h3>;

const Printed = ({ label, children, now = false }: { label: string; children: string; now?: boolean }) => (
  <div>
    <Label>{label}</Label>
    <p className={`max-h-[12em] overflow-y-auto whitespace-pre-wrap text-[14.5px] leading-snug [overflow-wrap:anywhere] ${VERBATIM} ${now ? "text-accent" : "text-fg-2"}`}>{children}</p>
  </div>
);

const LONG = 3;
/** The code that ran. On a narrow pane more than a few lines start folded, so what it printed stays close to the answer. */
function Ran({ label, code }: { label: string; code: string }) {
  const [open, setOpen] = useState(false);
  const lines = code.split("\n").length, folds = lines > LONG;
  return (
    <div>
      {folds && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="press -ml-2 flex min-h-9 items-center rounded-full px-2 text-left text-[13px] text-fg-3 hover:text-fg min-[640px]:hidden">
          {label}, {lines} lines<span aria-hidden className={`ml-1.5 transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`}>›</span>
        </button>
      )}
      <div className={folds ? "max-[639px]:hidden" : ""}><Label>{label}</Label></div>
      <div className={folds && !open ? "max-[639px]:hidden" : ""}><CodeBox quiet label={label}>{undent(code)}</CodeBox></div>
    </div>
  );
}

/** What a reader who didn't ship the change needs before the question: only the try-it page sets it. The author answers from memory. */
export const Lead = createContext<ReactNode>(null);

/** The screen's memory in this tab, so a refresh loses neither a draft nor an answer, and an answer keeps its id. */
type Kept = { ask: string; text: string; ms: number; at?: number; sent?: CodeAnswer; reply?: CodeReply; mark?: "right" | "wrong" };
const KEPT_MS = 86_400_000; // a check that came back after a week is a new one
const VERDICT = { right: "You had it.", partly: "You had part of it.", wrong: "Not this time." } as const;
const SLOW_MS = 12_000;
const SHOWN = 0.6;

export function RunCheck({ props }: { props: RunCheckProps }) {
  const { card, ready, onMark, active } = useBeat();
  // Fixed on arrival: saving a miss can move the card on to its next question, and this screen must not follow.
  const [p] = useState(props);
  const variant = p.again ? 1 : 0;
  const key = `cc-code-${card.id}-${variant}`;
  const [kept, setKept] = useState<Kept>(() => {
    const k = remembered<Kept | null>(key, null);
    return k?.ask === p.ask && Date.now() - (k.at ?? Date.now()) < KEPT_MS ? k : { ask: p.ask, text: "", ms: 0 };
  });
  const { text, sent, reply, mark } = kept;
  const [trouble, setTrouble] = useState<"send" | "failed" | "late" | null>(null);
  const [slow, setSlow] = useState(false);
  const [flagged, setFlagged] = useState(false);
  const change = (next: Partial<Kept>) => setKept((k) => ({ ...k, ...next }));
  useEffect(() => { if (active) remember(key, kept.reply?.closed ? null : kept); }, [active, key, kept]);

  const lead = useContext(Lead);
  // The clock and the box wait for the question, which a lead can push below the first screen.
  const [seen, setSeen] = useState(!lead || !!sent);
  const question = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const answer = useRef<HTMLDivElement>(null);
  const gradeAt = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (seen || !active) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setSeen(true); }, { rootMargin: "0px 0px -20% 0px" });
    io.observe(question.current!);
    return () => io.disconnect();
  }, [seen, active]);
  // With a keyboard at hand he can start typing; a phone's keyboard would cover the question.
  const write = () => { if (matchMedia("(hover: hover)").matches) box.current?.focus({ preventScroll: true }); };
  useEffect(() => { if (active && !lead && !sent) write(); }, [active]);

  const elapsed = useTimeOnScreen(active && seen && !sent, kept.ms);
  const send = (words: string | null) => {
    if (sent || words === "") return;
    change({ at: Date.now(), sent: { id: card.id, variant, review: crypto.randomUUID(), words, ms: elapsed() } });
    requestAnimationFrame(() => answer.current?.scrollIntoView({ block: "nearest", behavior: glide() }));
  };
  const submit = () => send(text.trim());

  // Not posted from a page that only shows the screen. The same answer is never posted twice (postWords).
  const asks = active && sent && !reply && trouble !== "send" ? sent : null;
  useEffect(() => {
    if (!asks) return;
    let here = true;
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    postWords(asks).then((r) => {
      clearTimeout(t);
      if (here) { if (r) change({ reply: r }); else setTrouble("send"); }
      else if (!r) dispatchEvent(new CustomEvent("review-failed"));
    });
    return () => { here = false; clearTimeout(t); };
  }, [asks]);

  const grade = reply?.grade ?? null;
  const verdict = mark ?? grade?.verdict;
  const yourCall = !!sent && !!reply && !verdict && !reply.closed;
  const saved = !!mark || !!reply?.saved;
  const marking = useRef(false);
  const own = async (v: "right" | "wrong") => {
    if (!sent || marking.current) return;
    marking.current = true;
    const r = await postMark(sent, v);
    marking.current = false;
    if (r === "saved") change({ mark: v });
    if (r === "capped" || r === "early") change({ reply: { grade, saved: false, closed: r } });
    setTrouble(r === "failed" || r === "late" ? r : null);
    if (r === "failed") seeGrade();
  };
  useEffect(() => ready(!!sent && !yourCall), [ready, sent, yourCall]);
  useEffect(() => { if (verdict) onMark?.(verdict === "right"); }, [verdict, onMark]);

  // The grade lands at the end of the page, where it can move nothing; until it is on screen the pill says it.
  const [inView, setInView] = useState(false);
  useEffect(() => {
    if (!sent) return;
    const io = new IntersectionObserver((es) => setInView(es.at(-1)!.intersectionRatio >= SHOWN), { rootMargin: "0px 0px -90px 0px", threshold: SHOWN });
    io.observe(gradeAt.current!);
    return () => io.disconnect();
  }, [sent]);
  const idk = sent?.words === null;
  const said = verdict && (mark ? `You marked it as ${mark === "right" ? "right" : "missed"}.` : VERDICT[verdict]);
  const seeGrade = () => gradeAt.current?.scrollIntoView({ block: "end", behavior: glide() });
  const dunno = { label: "I don't know", run: () => send(null) };
  useAction(
    !sent ? (!seen ? { label: "Go to the question", run: () => { question.current?.scrollIntoView({ block: "start", behavior: glide() }); write(); } }
      : text.trim() ? { label: "Show what happened", run: submit, other: dunno } : { hint: "Show what happened", other: dunno })
    : yourCall ? { label: "I had it", run: () => own("right"), other: { label: "I missed something", run: () => own("wrong") }, even: true }
    : trouble === "send" ? { done: true, other: { label: "Not saved. Try again", run: () => setTrouble(null) } }
    : inView || idk ? { done: true }
    : said ? { done: true, other: { label: `${said.slice(0, -1)} ↓`, run: seeGrade } }
    : { done: true, ...(reply ? {} : { note: "Comparing your words" }) },
  );

  const [setting, asked] = splitAsk(p.ask);
  const lines = p.line.text.split("\n").length;
  const where = lines > 1 ? `lines ${p.line.start} to ${p.line.start + lines - 1}` : `line ${p.line.start}`;
  const closed = reply?.closed && (reply.closed === "capped" ? "Today’s code checks are done, so this one didn’t count. It stays in your deck." : "This one isn’t due, so it didn’t count.");
  const back = saved && !flagged && !!verdict && verdict !== "right" && "This one comes back in a week.";
  const comparing = !idk && !reply && trouble !== "send";
  return (
    <section className="[font-variant-ligatures:none]">
      <Kicker>{p.again ? "The change, with a new question" : "The change"}</Kicker>
      <p className="wrap-pretty text-[16px] leading-snug"><Inline literal text={p.title} /></p>
      <p title={p.file} className="mt-1.5 font-mono text-[12px] leading-snug text-fg-3 [overflow-wrap:anywhere]"><Path file={p.file} />{p.symbol && <> · <span className="text-fg-2">{p.symbol}</span></>}</p>
      {lead && <div className="mt-5">{lead}</div>}
      <div ref={question} className="mt-9 scroll-mt-6">
        <h2 className={`transition-colors duration-300 [overflow-wrap:anywhere] ${sent ? "text-fg-2" : ""}`}>
          {setting && <span className="wrap-pretty mb-3 block text-[16.5px] leading-normal"><Inline literal text={setting} /></span>}
          <span className="wrap-pretty block text-ask font-semibold leading-[1.32] tracking-[-0.015em]"><Inline literal text={asked} /></span>
        </h2>
        {!sent && <WordsBox box={box} value={text} set={(v) => change({ text: v, ms: elapsed() })} send={submit} rows={3} maxLength={1000} aria-label="What happens, and why?" placeholder="What happens, and why?" className={`mt-6 max-h-[45dvh] ${FIELD}`} />}
      </div>
      <div className="sr-only" role="status">{sent ? `What happens: ${p.answer}` : ""}</div>
      <div className="sr-only" role="status">{trouble === "send" ? "Couldn't reach the server." : [verdict && !idk && said, verdict && !mark && grade?.got && `You got: ${grade.got}`, verdict && !mark && grade?.missed && `Missing: ${grade.missed}`, yourCall && "Did you have it?", closed, back].filter(Boolean).join(" ")}</div>
      {sent && (
        <div className="rise">
          <div className="pt-7">
            <Label>You said</Label>
            <p className="wrap-pretty whitespace-pre-line text-[16px] leading-normal text-fg-2 [overflow-wrap:anywhere]">{idk ? "I don’t know." : sent.words}</p>
          </div>
          <div ref={answer} className="mt-7 scroll-mb-28 scroll-mt-6">
            <h3 className="mb-1.5 text-[13px] text-accent">What happens</h3>
            <p className="wrap-pretty text-ask font-medium leading-[1.42] tracking-[-0.01em] [overflow-wrap:anywhere]"><Inline literal text={p.answer} /></p>
          </div>
          <div className="mt-10 space-y-5">
            <Ran label="We ran it" code={p.code} />
            <Printed label="It printed" now>{p.printed}</Printed>
            {p.before === undefined && <p className="text-[13px] text-fg-3">Before this change it printed the same.</p>}
            {p.before === null && <p className="text-[13px] text-fg-3">We can’t say what it did before this change.</p>}
            {p.beforeCall && <Ran label="The old code was called like this" code={p.beforeCall} />}
            {p.before != null && <Printed label={p.beforeCall ? "and printed" : "Before this change it printed"}>{p.before}</Printed>}
            <div>
              <Label>Decided by {where}{p.line.file !== p.file && <> of <Path file={p.line.file} /></>}</Label>
              <CodeBox quiet gutter={Array.from({ length: lines }, (_, i) => String(p.line.start + i))} label={`Decided by ${where}`}>{undent(p.line.text)}</CodeBox>
              <p className="wrap-pretty mt-4 text-[15px] leading-normal text-fg-2 [overflow-wrap:anywhere]"><Inline literal text={p.why} /></p>
            </div>
          </div>
          <p className="wrap-pretty mt-6 text-[12.5px] text-fg-3">The printed result comes from running the code twice{p.unsandboxed && ", without a sandbox"}. A model wrote the answer.</p>
          <BadQuestion sent={sent} waiting={!reply} onFlag={setFlagged} />
          <div ref={gradeAt} className="mt-6 min-h-16 scroll-mb-28 border-t border-line pt-5">
            {comparing && <p className="text-[15px] text-fg-3"><span className="breathe">Comparing your words with the answer</span>{slow && <span className="rise mt-1 block text-[14px]">This is taking a while. You can go on; it saves by itself.</span>}</p>}
            {trouble === "send" && <p className="rise wrap-pretty text-[15px] text-fg-2">Couldn’t reach the server. Your answer is kept in this tab.</p>}
            {yourCall && <div className="rise"><p className="text-sub font-semibold tracking-[-0.02em]">Did you have it?</p><p className="wrap-pretty mt-1 text-[14px] text-fg-3">No model compared your words, so it’s your call.</p></div>}
            {verdict && !idk && (
              <div className="rise">
                <p className={`text-sub font-semibold tracking-[-0.02em] ${verdict === "right" ? "text-ok" : "text-fg"}`}>{said}</p>
                <GotMissed got={grade?.got} missed={grade?.missed} />
              </div>
            )}
            {(back || closed) && <p className="rise wrap-pretty mt-2 text-[14px] text-fg-2">{back || closed}</p>}
            {verdict && !idk && saved && !flagged && (
              <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-fg-3">
                {grade && "A model compared your words, so it can be wrong."}
                <button type="button" onClick={() => own(verdict === "right" ? "wrong" : "right")} className="press min-h-9 rounded-full px-3 text-[14px] text-fg-2 shadow-[inset_0_0_0_1px_var(--line-strong)] hover:text-fg">{verdict === "right" ? "Mark it as missed" : "Mark it as right"}</button>
              </p>
            )}
            {(trouble === "failed" || trouble === "late") && <p role="alert" className="mt-2 text-[14px] text-miss">{trouble === "late" ? "This answer is over an hour old, so its mark stays." : "Couldn’t save your mark. Try again."}</p>}
          </div>
        </div>
      )}
    </section>
  );
}
const glide = () => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

export const FLAGS = [["unfair", "Not fair"], ["trivial", "Too easy"], ["wrong", "The answer is wrong"]] as const;
export type FlagReason = (typeof FLAGS)[number][0];

/** A wrong share means nothing if the questions are bad, so anyone can say so once they've seen the answer. */
function BadQuestion({ sent, waiting, onFlag }: { sent: CodeAnswer; waiting: boolean; onFlag: (flagged: boolean) => void }) {
  const [state, setState] = useState<"closed" | "open" | "flagged">("closed");
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const send = async (reason: FlagReason | null) => {
    if (busy.current) return;
    busy.current = true;
    if (waiting) await postWords(sent); // the server takes a flag only on a question it has an answer to
    const ok = await postJson("/api/code-flag", { id: sent.id, variant: sent.variant, reason }).then((r) => r.ok, () => false);
    busy.current = false;
    setFailed(!ok);
    if (!ok) return;
    setState(reason ? "flagged" : "closed");
    onFlag(!!reason);
    // The button that was pressed is gone; its replacement takes the focus.
    requestAnimationFrame(() => root.current?.querySelector("button")?.focus({ preventScroll: true }));
  };
  // The choices open at the end of the page, where the pill floats.
  const choices = useRef<HTMLDivElement>(null);
  useEffect(() => { if (state === "open") choices.current?.scrollIntoView({ block: "nearest" }); }, [state]);
  const chip = "press min-h-9 rounded-full px-3 text-fg-2 shadow-[inset_0_0_0_1px_var(--line-strong)] hover:text-fg";
  return (
    <div ref={root} className="mt-2 text-[14px] text-fg-3">
      <div className="sr-only" role="status">{failed ? "Couldn't save that. Try again." : state === "flagged" ? "Noted. It won't come back." : ""}</div>
      {state === "flagged" ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-fg-2" aria-hidden>Noted. It won't come back.</span>
          <button type="button" onClick={() => send(null)} className={chip}>Undo</button>
        </div>
      ) : (
        <>
          <button type="button" aria-expanded={state === "open"} onClick={() => setState(state === "open" ? "closed" : "open")} className="press -ml-2 min-h-9 rounded-full px-2 hover:text-fg">Bad question?</button>
          {state === "open" && <div ref={choices} className="rise mt-1.5 flex scroll-mb-28 flex-wrap gap-2">{FLAGS.map(([reason, label]) => <button key={reason} type="button" onClick={() => send(reason)} className={chip}>{label}</button>)}</div>}
        </>
      )}
      {failed && <p aria-hidden className="mt-1.5 text-miss">Couldn't save that. Try again.</p>}
    </div>
  );
}

/** With checks from more than one repository, the row's name is "repo: path". */
function MapFile({ name }: { name: string }) {
  const [, repo, file] = /^(?:([^/:]+): )?(.*)$/s.exec(name)!;
  return <span title={name} className="min-w-0 flex-1 font-mono text-[13.5px] leading-snug [overflow-wrap:anywhere]">{repo && <span className="text-fg-3">{repo} · </span>}<Path file={file!} /></span>;
}

const PIPS = 8;
/** How much of the code someone has explained, file by file. It never says who, or who hasn't. */
export function MapRows({ rows }: { rows: MapRow[] }) {
  return (
    <ul className="rows-end">
      {mapOrder(rows).map((r) => (
        <li key={r.file} className="bleed flex items-center gap-x-4 gap-y-1 border-t border-line py-3.5 max-[300px]:flex-col max-[300px]:items-start">
          <MapFile name={r.file} />
          {r.checks <= PIPS && <span aria-hidden className="flex shrink-0 gap-1 max-[440px]:hidden">{Array.from({ length: r.checks }, (_, i) => <span key={i} className={`size-1.5 rounded-full ${i < r.explained ? "bg-accent" : "bg-line-strong"}`} />)}</span>}
          <span className={`tnum shrink-0 text-right text-[13px] ${r.explained ? "min-w-[4.5rem] text-fg-3" : "min-w-[4.5rem] text-accent"} max-[300px]:text-left`}>{r.explained ? `${r.explained} of ${r.checks}` : "No one yet"}</span>
        </li>
      ))}
    </ul>
  );
}

export function MapPage() {
  const [rows, setRows] = useState<MapRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const load = () => fetch("/api/map").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))).then((b: { rows: MapRow[] }) => { setRows(b.rows); setFailed(false); }).catch(() => setFailed(true));
    load();
    addEventListener("cc-change", load);
    return () => removeEventListener("cc-change", load);
  }, []);
  const [line1, line2] = rows ? mapHeadline(rows) : failed ? ["Couldn't load the map.", ""] : ["", ""];
  return (
    <div className="pb-24">
      <Top title="Map" />
      <h1 className="wrap-balance mt-[max(28px,5vh)] text-quote font-semibold leading-[1.08] tracking-[-0.035em]">{line1}{line2 && <><br /><span className="text-fg-3">{line2}</span></>}</h1>
      {rows && rows.length > 0 && <p className="wrap-pretty mb-9 mt-4 text-[15px] text-fg-2">Code checks someone on the team has explained, by file.</p>}
      {rows?.length === 0 && <p className="wrap-pretty mt-5 text-fg-2">After you ship a change, run <code className="rounded-[5px] bg-raised px-[5px] py-px font-mono text-[0.86em] text-fg">cards code make</code> in its repository. Files show up here once they have a check.</p>}
      {!rows && failed && <p className="mt-5 text-fg-2">Check that <code className="font-mono text-[0.9em]">cards serve</code> is running.</p>}
      {rows && rows.length > 0 && <MapRows rows={rows} />}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState, type FC } from "react";
import type { Card } from "../src/card.ts";
import type { State, Turn, SkillState, AnswerBody } from "../src/session.ts";
import { GUESS_START } from "../src/expr.ts";
import { beats } from "./registry.tsx";
import { BeatContext, type Action } from "./beat.ts";
import { Pill, Key, Top, useKeys, transition } from "./chrome.tsx";

const LEVELS = ["unaware", "heard of it", "can follow along", "can do with help", "can do independently", "can teach it"];

// The turn on screen: the open question, else the last one answered. A new id slides in like a new card.
const current = (st: State | null | undefined) => st?.open ?? st?.turns.at(-1) ?? null;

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
    shown.current = id;
    const apply = () => { if (ask === latest.current) setSt(next); };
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

async function post(slug: string, path: "answer" | "dispute", body: unknown): Promise<string | null> {
  try {
    const r = await fetch(`/api/tutor/${slug}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) return null;
    return ((await r.json().catch(() => null))?.error as string | undefined) ?? `Couldn't save (error ${r.status}).`;
  } catch {
    return "The cards server stopped. Run cards tutor open, then send again.";
  }
}

export function Tutor({ slug }: { slug: string }) {
  const { st, load } = useSession(slug);
  const turn = current(st);
  const yourTurn = !!st?.open;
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
  const skillName = (id?: string) => st.skills.find((k) => k.id === id)?.label;
  const earlier = st.turns.filter((t) => t.answer && t.turn !== turn?.turn).reverse();
  const n = turn ? st.turns.findIndex((t) => t.turn === turn.turn) + 1 : 0;
  const before = n > 1 ? st.turns[n - 2] : undefined;
  const prev = before?.answer ? describe(before, before.answer).main : undefined;
  return (
    <div className="pb-48">
      <div className="[view-transition-name:tutortop]"><Top title={st.topic} /></div>
      <Announce turn={st.open} />
      <div className="flex flex-col min-[860px]:grid min-[860px]:grid-cols-[minmax(0,1fr)_288px] min-[860px]:gap-x-16">
        <div className="min-w-0 min-[860px]:col-start-1 min-[860px]:row-start-1">
          {turn ? (
            <TurnView key={turn.turn} slug={slug} turn={turn} n={n} skill={skillName(turn.prompt.skill)} givens={st.givens} prev={prev} reload={load} />
          ) : (
            <section className="pt-[max(28px,5vh)]">
              <Givens items={st.givens} />
              <Status>Waiting for the tutor's first question</Status>
            </section>
          )}
        </div>
        <aside className="mt-16 [view-transition-name:skillmap] min-[860px]:sticky min-[860px]:top-0 min-[860px]:col-start-2 min-[860px]:row-span-2 min-[860px]:row-start-1 min-[860px]:mt-0 min-[860px]:self-start min-[860px]:pt-[max(28px,5vh)]">
          <SkillMap slug={slug} st={st} reload={load} />
        </aside>
        <div className="min-w-0 min-[860px]:col-start-1 min-[860px]:row-start-2">
          <History turns={earlier} />
        </div>
      </div>
    </div>
  );
}

// Screen readers hear each new question once; a region that exists before the change is the one that gets announced.
function Announce({ turn }: { turn: Turn | null }) {
  return <div className="sr-only" aria-live="polite">{turn ? `New question: ${turn.prompt.question}` : ""}</div>;
}

function Status({ children }: { children: string }) {
  return (
    <p className="rise mt-4 flex items-center gap-2.5 text-[15px] text-fg-2" role="status">
      <span className="breathe size-2 shrink-0 rounded-full bg-accent" aria-hidden />
      {children}
    </p>
  );
}

// The scenario's facts, as a spec sheet right where the answer is written.
function Givens({ items }: { items: { label: string; value: string }[] }) {
  if (!items.length) return null;
  return (
    <section aria-label="Givens" className="mt-7">
      <dl className="grid grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-x-5 border-t border-line">
        {items.map((g) => (
          <div key={g.label} className="min-w-0 border-b border-line py-2">
            <dt className="text-[12px] text-fg-3">{g.label}</dt>
            <dd className="tnum mt-0.5 text-[15px] font-medium leading-snug [overflow-wrap:anywhere]">{g.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const describe = (t: Turn, a: AnswerBody) => {
  const pick = t.prompt.kind === "choice" && a.option !== undefined ? t.prompt.options[a.option] : undefined;
  const num = a.value !== undefined ? `${a.value}${t.prompt.kind === "number" && t.prompt.unit ? ` ${t.prompt.unit}` : ""}` : undefined;
  return { main: pick ?? num ?? a.text ?? "", why: pick !== undefined || num !== undefined ? a.text : undefined };
};

function TurnView({ slug, turn, n, skill, givens, prev, reload }: { slug: string; turn: Turn; n: number; skill?: string; givens: State["givens"]; prev?: string; reload: () => void }) {
  const p = turn.prompt;
  // Sent shows at once (no wait on the network), and stays until the server confirms or refuses.
  const [sent, setSent] = useState<AnswerBody | null>(null);
  const [tried, setTried] = useState<AnswerBody | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answer = turn.answer ?? sent;
  const send = async (a: AnswerBody) => {
    setError(null);
    setSent(a);
    const err = await post(slug, "answer", { turn: turn.turn, answer: a });
    if (err) { setTried(a); setSent(null); setError(err); return; }
    sessionStorage.removeItem(`cc-draft-${turn.turn}`);
    reload();
  };
  return (
    <section className="pt-[max(28px,5vh)]">
      <div className="mb-3 flex min-w-0 items-baseline gap-2 font-mono text-[11px] text-fg-3">
        <span className="shrink-0">Question {n}</span>
        {skill && <span className="min-w-0 truncate [overflow-wrap:normal]">· {skill}</span>}
      </div>
      {p.lead && prev && <p className="mb-2 line-clamp-2 text-[13px] text-fg-3">You said: {prev}</p>}
      {p.lead && <p className="wrap-pretty mb-4 whitespace-pre-line text-[16px] leading-relaxed text-fg-2">{p.lead}</p>}
      <h1 className={`wrap-pretty whitespace-pre-line text-head font-semibold leading-[1.2] tracking-[-0.03em] transition-colors duration-300 ${answer ? "text-fg-2" : ""}`}>{p.question}</h1>
      {p.show && <div className="mt-8"><Picture turn={turn.turn} type={p.show.type} props={p.show.props} /></div>}
      <Givens items={givens} />
      {answer ? <Sent turn={turn} answer={answer} /> : <Compose turn={turn} send={send} initial={tried} />}
      {error && <p role="alert" className="mt-4 text-[14px] text-miss">{error}</p>}
    </section>
  );
}

function Sent({ turn, answer }: { turn: Turn; answer: AnswerBody }) {
  const { main, why } = describe(turn, answer);
  return (
    <>
      <div className="rise mt-7 rounded-2xl bg-surface px-4 py-3.5 shadow-[inset_0_0_0_1px_var(--line)]">
        <div className="text-[12px] text-fg-3">You</div>
        <p className="wrap-pretty mt-1 whitespace-pre-line text-[16px] leading-relaxed">{main}</p>
        {why && <p className="wrap-pretty mt-1.5 whitespace-pre-line text-[15px] leading-relaxed text-fg-2">{why}</p>}
      </div>
      <Status>Waiting for the tutor</Status>
    </>
  );
}

function Compose({ turn, send, initial }: { turn: Turn; send: (a: AnswerBody) => void; initial: AnswerBody | null }) {
  const p = turn.prompt;
  const saved = `cc-draft-${turn.turn}`;
  const [text, setText] = useState(() => sessionStorage.getItem(saved) ?? "");
  const [option, setOption] = useState<number | null>(initial?.option ?? null);
  const range = p.kind === "number" ? p : null;
  // No step given: whole numbers for a whole-number range, else 100 stops, so a count never comes back as 13.427.
  const step = range ? range.step ?? (Number.isInteger(range.min) && Number.isInteger(range.max) ? 1 : (range.max - range.min) / 100) : 1;
  const [value, setValue] = useState(() => initial?.value ?? (range ? snap(range.min + GUESS_START * (range.max - range.min), range.min, step) : 0));
  const [touched, setTouched] = useState(initial?.value !== undefined);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { sessionStorage.setItem(saved, text); }, [saved, text]);
  useEffect(() => { if (p.kind === "text") box.current?.focus({ preventScroll: true }); }, [p.kind]);
  useEffect(() => {
    const el = box.current;
    if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; }
  }, [text]);
  const needsText = p.kind === "text" || (p.kind === "choice" && p.explain);
  const ready = p.kind === "text" ? text.trim().length > 0 : p.kind === "choice" ? option !== null && (!p.explain || text.trim().length > 0) : touched;
  const hint = p.kind === "number" ? "Drag to answer" : p.kind === "choice" ? (option === null ? "Pick an answer" : "Say why") : "Type your answer";
  const submit = () => {
    if (!ready) return;
    send(p.kind === "text" ? { text: text.trim() } : p.kind === "choice" ? { option: option!, ...(text.trim() ? { text: text.trim() } : {}) } : { value });
  };
  useKeys(p.kind === "choice" ? Object.fromEntries(p.options.map((_, i) => [String(i + 1), () => setOption(i)])) : {});
  useKeys({ Enter: (e) => { if (!(e.target as HTMLElement).closest("button,a")) { e.preventDefault(); submit(); } } });
  return (
    <>
      {p.kind === "choice" && (
        <ol className="mt-7" role="radiogroup" aria-label="Options" onKeyDown={(e) => radioKeys(e, p.options.length, option, setOption)}>
          {p.options.map((o, i) => (
            <li key={i} className="flex flex-col">
              <button type="button" role="radio" aria-checked={option === i} tabIndex={(option ?? 0) === i ? 0 : -1} onClick={() => setOption(i)}
                className={`press bleed flex items-baseline gap-3.5 border-t border-line py-3.5 text-left text-[16px] hover:bg-surface ${i === p.options.length - 1 ? "border-b" : ""} ${option === i ? "bg-accent-soft text-fg" : "text-fg-2"}`}>
                <span className={`tnum w-4 shrink-0 font-mono text-[12px] ${option === i ? "text-accent" : "text-fg-3"}`}>{i + 1}</span>
                <span className="wrap-pretty min-w-0 flex-1">{o}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {range && (
        <div className="mt-8">
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor={`n-${turn.turn}`} className="text-[13px] text-fg-3">{touched ? "Your answer" : "Drag to answer"}</label>
            <span className={`tnum text-stat font-semibold tracking-[-0.035em] transition-opacity ${touched ? "" : "opacity-30"}`}>
              {value.toLocaleString()}{range.unit && <span className="ml-1.5 text-[15px] font-normal text-fg-3">{range.unit}</span>}
            </span>
          </div>
          <input id={`n-${turn.turn}`} type="range" min={range.min} max={range.max} step={step} value={value}
            onChange={(e) => { setValue(e.currentTarget.valueAsNumber); setTouched(true); }}
            style={{ ["--fill" as string]: `${((value - range.min) / (range.max - range.min)) * 100}%` }} className="mt-2" />
          <div className="tnum mt-1 flex justify-between text-[12px] text-fg-3"><span>{range.min.toLocaleString()}</span><span>{range.max.toLocaleString()}</span></div>
        </div>
      )}
      {needsText && (
        <textarea ref={box} value={text} onChange={(e) => setText(e.target.value)} rows={3} aria-label={p.kind === "choice" ? "Why?" : "Your answer"}
          placeholder={p.kind === "choice" ? "Why?" : "Your answer"}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
          className="mt-7 block w-full resize-none rounded-2xl bg-surface px-4 py-3.5 text-[16px] leading-relaxed text-fg shadow-[inset_0_0_0_1px_var(--line-strong)] outline-none transition-shadow duration-150 placeholder:text-fg-3 focus:shadow-[inset_0_0_0_1.5px_var(--accent)]" />
      )}
      {needsText && <p className="mt-2 text-[12px] text-fg-3 max-[440px]:hidden"><kbd>↵</kbd> sends · <kbd>⇧↵</kbd> new line</p>}
      <Pill primary={{ label: <>Send<Key k="↵" /></>, run: submit, disabled: !ready }} note={ready ? undefined : hint} />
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

// Rounded to the step's own decimals, so 0.1 steps give 0.3, never 0.30000000000000004.
const snap = (v: number, min: number, step: number) => {
  const places = (String(step).split(".")[1] ?? "").length;
  return Number((min + Math.round((v - min) / step) * step).toFixed(Math.min(places, 10)));
};

// A drawing from the cards kit inside a turn. Beats expect a card around them; a turn has none, so it gets an empty one.
function Picture({ turn, type, props }: { turn: string; type: string; props: Record<string, unknown> }) {
  const [act, setAct] = useState<Action>(null);
  const card = useMemo(() => ({ id: turn, concept: "", misconceptions: [], spec: { root: "x", elements: {} } }) as unknown as Card, [turn]);
  const ctx = useMemo(() => ({ card, mode: "learn" as const, ready: () => {}, action: setAct, onAnswer: () => {}, active: false }), [card]);
  const C = (beats as Record<string, FC<{ props: unknown }> | undefined>)[type];
  if (!C) return null;
  return (
    <BeatContext.Provider value={ctx}>
      <div className="[&>section]:!min-h-0"><C props={props} /></div>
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

function SkillMap({ slug, st, reload }: { slug: string; st: State; reload: () => void }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const changed = useChanged(st.skills);
  const atTarget = st.skills.filter((k) => k.level >= st.target).length;
  const news = st.skills.filter((k) => changed.has(k.id)).map((k) => `${k.label}: ${changed.get(k.id)} to ${k.level} of 5`).join(". ");
  let branch: string | undefined;
  return (
    <section aria-label="Skill map">
      <div className="sr-only" aria-live="polite">{news}</div>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 className="text-[12.5px] font-medium text-fg-3">Where you are</h2>
        <span className="tnum text-[12.5px] text-fg-3">{atTarget} of {st.skills.length} at {st.target}/5</span>
      </div>
      <ul className="border-b border-line">
        {st.skills.map((k) => {
          const head = k.branch && k.branch !== branch ? (branch = k.branch) : null;
          return (
            <li key={k.id} className="border-t border-line first:border-t-0">
              {head && <div className="border-b border-line pb-1 pt-4 text-[11.5px] uppercase tracking-[0.06em] text-fg-3">{head}</div>}
              <Skill k={k} focus={st.focus === k.id} target={st.target} from={changed.get(k.id)} open={openId === k.id} toggle={() => setOpenId(openId === k.id ? null : k.id)} slug={slug} reload={reload} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Skill({ k, focus, target, from, open, toggle, slug, reload }: { k: SkillState; focus: boolean; target: number; from?: number; open: boolean; toggle: () => void; slug: string; reload: () => void }) {
  const up = from !== undefined && k.level > from;
  return (
    <div className="flex flex-col">
      <button type="button" onClick={toggle} aria-expanded={open}
        className={`press bleed relative flex items-center gap-3 py-3 text-left transition-colors duration-700 hover:bg-surface max-[300px]:flex-wrap max-[300px]:gap-y-1.5 min-[860px]:-mx-3 min-[860px]:rounded-lg min-[860px]:px-3 ${from !== undefined ? (up ? "bg-ok-soft" : "bg-miss-soft") : ""}`}>
        <span className={`absolute top-1/2 left-[calc(var(--gutter)-14px)] size-1.5 -translate-y-1/2 rounded-full transition-opacity duration-300 min-[860px]:left-0 ${focus ? "bg-accent shadow-[0_0_10px_var(--accent)]" : "opacity-0"}`} aria-hidden />
        <span className="min-w-0 flex-1 text-[15px] leading-snug max-[300px]:basis-full">
          {k.label}
          {focus && <span className="sr-only"> (current focus)</span>}
          {k.dispute && <span className="mt-0.5 block text-[12.5px] text-fg-3">You said {k.dispute.level}/5. The tutor will check.</span>}
        </span>
        <span className="flex shrink-0 gap-[3px]" aria-hidden>
          {[1, 2, 3, 4, 5].map((n) => (
            <span key={n} style={{ transitionDelay: `${(n - 1) * 60}ms` }}
              className={`h-[14px] w-[6px] rounded-[2px] transition-colors duration-500 motion-reduce:transition-none ${n <= k.level ? (k.level >= target ? "bg-ok" : "bg-fg") : n <= target ? "bg-line-strong" : "bg-line"}`} />
          ))}
        </span>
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
            className="mt-3 block w-full resize-none rounded-xl bg-surface px-3.5 py-2.5 text-[15px] text-fg shadow-[inset_0_0_0_1px_var(--line-strong)] outline-none placeholder:text-fg-3 focus:shadow-[inset_0_0_0_1.5px_var(--accent)]" />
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
      <summary className="press -ml-2 inline-flex whitespace-nowrap cursor-pointer list-none items-center gap-1.5 rounded-full px-2 py-1 text-[12.5px] font-medium text-fg-3 hover:text-fg">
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
            </li>
          );
        })}
      </ol>
    </details>
  );
}

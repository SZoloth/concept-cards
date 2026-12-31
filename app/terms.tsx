import { createContext, Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { lookup, matcher, type Term } from "../src/glossary.ts";
import { typing, useKeys } from "./chrome.tsx";

// Terms: the glossary for what's on screen. Every use of a term is underlined and explains itself on hover,
// focus or tap, straight from the card's data. Selecting any other phrase offers to explain it or send it to the tutor.
type Open = { term: Term; at: DOMRect; pinned: boolean } | null;
type Ctx = {
  terms: Term[]; re: RegExp | null; unclear: Set<string>; focusable: boolean;
  /** Whether a term's why ("Here") may show: it says how the term changes the answer, so it waits for the answer. */
  why: boolean;
  open: Open; show: (o: Open) => void; hideSoon: () => void; keep: () => void; onLookup?: (t: Term) => void;
};
const TermsContext = createContext<Ctx | null>(null);

export function TermsProvider({ terms, unclear = [], onLookup, why = true, children }: { terms: Term[]; unclear?: string[]; onLookup?: (t: Term) => void; why?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState<Open>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const keep = useCallback(() => clearTimeout(timer.current), []);
  const show = useCallback((o: Open) => { clearTimeout(timer.current); setOpen(o); }, []);
  // A short grace on leave, so the pointer can cross the gap into the popover.
  const hideSoon = useCallback(() => { clearTimeout(timer.current); timer.current = setTimeout(() => setOpen((o) => (o?.pinned ? o : null)), 140); }, []);
  const termsKey = terms.map((t) => t.term).join("|");
  const re = useMemo(() => matcher(terms), [termsKey]); // eslint-disable-line react-hooks/exhaustive-deps -- termsKey stands in for terms, a new array each render
  const unclearSet = useMemo(() => new Set(unclear.map((u) => u.toLowerCase())), [unclear.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps -- the joined list stands in for unclear, a new array each render
  const lookupRef = useRef(onLookup);
  lookupRef.current = onLookup;
  const looked = useCallback((t: Term) => lookupRef.current?.(t), []);
  const ctx = useMemo(() => ({ terms, re, unclear: unclearSet, focusable: true, why, open, show, hideSoon, keep, onLookup: looked }), [terms, re, unclearSet, why, open, show, hideSoon, keep, looked]);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target as HTMLElement).closest?.("[data-term],[data-term-pop]")) {
        if (e instanceof KeyboardEvent) { e.preventDefault(); e.stopImmediatePropagation(); }
        setOpen(null);
      }
    };
    const drop = () => setOpen(null);
    addEventListener("keydown", close, true);
    addEventListener("pointerdown", close, true);
    addEventListener("scroll", drop, { passive: true });
    addEventListener("hashchange", drop);
    return () => { removeEventListener("keydown", close, true); removeEventListener("pointerdown", close, true); removeEventListener("scroll", drop); removeEventListener("hashchange", drop); };
  }, [open]);
  return (
    <TermsContext.Provider value={ctx}>
      {children}
      {open && <Popover term={open.term} at={open.at} />}
    </TermsContext.Provider>
  );
}

/** Inside a button (an answer option), a term can't be its own focus stop; it still explains itself on hover and tap. */
export function InControl({ children }: { children: ReactNode }) {
  const c = useContext(TermsContext);
  const value = useMemo(() => (c ? { ...c, focusable: false } : null), [c]);
  return value ? <TermsContext.Provider value={value}>{children}</TermsContext.Provider> : <>{children}</>;
}

export const useTerms = () => useContext(TermsContext);

// Opening a term's explanation on purpose (a click, a tap, Enter) is a lookup: the tutor hears of it, and the term
// becomes a term card. Hover is reading, not asking, so it doesn't count. Once per term per page.
const logged = new Set<string>();
export function logLookup(topic: string, phrase: string, cardId?: string) {
  const k = `${topic}\u0000${phrase.toLowerCase()}`;
  if (logged.has(k)) return;
  logged.add(k);
  fetch("/api/signal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "ask", intent: "simple", topic, phrase, ...(cardId ? { cardId } : {}) }) }).catch(() => logged.delete(k));
}


/** Plain text with every glossary term marked. */
export function TermText({ text }: { text: string }) {
  const c = useContext(TermsContext);
  if (!c?.re) return <>{text}</>;
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(c.re)) {
    const tm = lookup(c.terms, m[1]!) ?? lookup(c.terms, m[0].replace(/e?s$/, ""));
    if (!tm) continue;
    if (m.index! > last) parts.push(text.slice(last, m.index));
    parts.push(<Mark key={m.index} term={tm} text={m[0]} />);
    last = m.index! + m[0].length;
  }
  if (!parts.length) return <>{text}</>;
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts.map((p, i) => <Fragment key={i}>{p}</Fragment>)}</>;
}

function Mark({ term, text }: { term: Term; text: string }) {
  const c = useContext(TermsContext)!;
  const ref = useRef<HTMLSpanElement>(null);
  const isOpen = c.open?.term === term;
  const unclear = c.unclear.has(term.term.toLowerCase());
  const rect = () => ref.current!.getBoundingClientRect();
  return (
    <span
      ref={ref}
      data-term
      role={c.focusable ? "button" : undefined}
      tabIndex={c.focusable ? 0 : undefined}
      aria-expanded={c.focusable ? isOpen : undefined}
      aria-describedby={isOpen ? "term-pop" : undefined}
      onPointerEnter={(e) => { if (e.pointerType === "mouse") c.show({ term, at: rect(), pinned: false }); }}
      onPointerLeave={(e) => { if (e.pointerType === "mouse") c.hideSoon(); }}
      onFocus={() => c.show({ term, at: rect(), pinned: false })}
      onBlur={() => c.hideSoon()}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); const closing = isOpen && c.open?.pinned; c.show(closing ? null : { term, at: rect(), pinned: true }); if (!closing) c.onLookup?.(term); }}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); c.show({ term, at: rect(), pinned: true }); c.onLookup?.(term); } }}
      className={`cursor-help rounded-[3px] underline decoration-[1.5px] underline-offset-[3px] transition-colors duration-150 hover:decoration-accent focus-visible:outline-offset-1 ${unclear ? "decoration-accent" : "decoration-fg-3/50 decoration-dotted"} ${isOpen ? "bg-accent-soft decoration-accent" : ""}`}
    >
      {text}
    </span>
  );
}

function Popover({ term, at }: { term: Term; at: DOMRect }) {
  const c = useContext(TermsContext)!;
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => setPos(place(box.current!, at)), [at]);
  return createPortal(
    <div ref={box} id="term-pop" data-term-pop role="tooltip" onPointerEnter={c.keep} onPointerLeave={c.hideSoon}
      className="pop fixed z-50 w-[min(320px,calc(100vw-24px))] rounded-2xl bg-raised px-4 py-3.5 text-[14px] leading-snug shadow-[inset_0_0_0_1px_var(--line-strong),0_18px_44px_-16px_rgb(0_0_0/0.6)]"
      style={pos ?? { left: -9999, top: 0 }}>
      <div className="font-semibold text-fg">{term.term}</div>
      <p className="wrap-pretty mt-1 text-[15px] text-fg">{term.plain}</p>
      <Line label="For example">{term.example}</Line>
      {term.why && c.why && <Line label="Here">{term.why}</Line>}
      {term.contrast && <Line label="Not the same as">{term.contrast}</Line>}
    </div>,
    document.body,
  );
}

const Line = ({ label, children }: { label: string; children: ReactNode }) => (
  <p className="wrap-pretty mt-2.5 text-fg-2"><span className="mr-1.5 text-[12px] font-medium text-fg-3">{label}</span>{children}</p>
);

/** Below the anchor when it fits, else above; never off the edge. */
function place(el: HTMLElement, at: DOMRect, gap = 8) {
  const w = el.offsetWidth, h = el.offsetHeight;
  const left = Math.max(12, Math.min(innerWidth - w - 12, at.left + at.width / 2 - w / 2));
  const below = at.bottom + gap;
  const top = below + h <= innerHeight - 12 || at.top - gap - h < 12 ? below : at.top - gap - h;
  return { left, top };
}

export const TermsButton = () => (
  <button type="button" onClick={() => dispatchEvent(new Event("cc-terms"))} className="press shrink-0 whitespace-nowrap rounded-full px-2 py-1 hover:text-fg">Terms<kbd className="ml-1.5 max-[440px]:hidden">i</kbd></button>
);

/** `i` (outside the answer box) and the Terms button open the term sheet. */
export function useTermSheet(any: boolean, set: (f: (open: boolean) => boolean) => void) {
  useKeys({ i: () => { if (any) set((x) => !x); } });
  useEffect(() => {
    const on = () => set(() => true);
    addEventListener("cc-terms", on);
    return () => removeEventListener("cc-terms", on);
  }, [set]);
}

/** Every term on the card as a list: the keyboard and screen-reader route to all of them, including ones inside answers. */
export function TermSheet({ close }: { close: () => void }) {
  const c = useContext(TermsContext);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    box.current?.focus();
    // Every key stays with the sheet, so Enter can't continue a card or send a tutor answer behind it.
    const on = (e: KeyboardEvent) => {
      e.stopImmediatePropagation();
      if (e.key === "Escape" || e.key === "i") { e.preventDefault(); close(); }
      else if (e.key === "Enter" || e.key === " " || e.key === "Tab") e.preventDefault(); // nothing in the sheet to press or tab to
    };
    addEventListener("keydown", on, true);
    return () => { removeEventListener("keydown", on, true); prev?.focus({ preventScroll: true }); };
  }, [close]);
  if (!c) return null;
  return (
    <div ref={box} tabIndex={-1} className="fixed inset-0 z-40 grid place-items-center bg-canvas/70 p-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-[max(16px,env(safe-area-inset-top))] outline-none backdrop-blur-md" onClick={close} role="dialog" aria-modal="true" aria-label="Terms on this card">
      <div className="rise max-h-[80dvh] w-full max-w-[440px] overflow-y-auto rounded-3xl bg-raised p-5 shadow-[inset_0_0_0_1px_var(--line-strong),0_24px_60px_-20px_rgb(0_0_0/0.7)]" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 text-[13px] text-fg-3">Terms</div>
        <dl>
          {c.terms.map((t) => (
            <div key={t.term} className="border-b border-line py-3.5 last:border-b-0">
              <dt className="font-semibold">{t.term}{c.unclear.has(t.term.toLowerCase()) && <span className="ml-2 text-[12px] font-normal text-accent">you flagged this</span>}</dt>
              <dd className="mt-1 text-[15px] leading-snug">{t.plain}</dd>
              <dd className="mt-1.5 text-[14px] leading-snug text-fg-2"><span className="mr-1.5 text-[12px] font-medium text-fg-3">For example</span>{t.example}</dd>
              {t.why && c.why && <dd className="mt-1.5 text-[14px] leading-snug text-fg-2"><span className="mr-1.5 text-[12px] font-medium text-fg-3">Here</span>{t.why}</dd>}
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

type Sel = { text: string; at: DOMRect; context: string };
type Result = { phrase: string; state: "busy" | "done" | "error"; text: string; from?: string };
const INTENTS = [
  { id: "simple", label: "Explain", key: "e" },
  { id: "example", label: "Example", key: "x" },
  { id: "why", label: "Why here", key: "w" },
  { id: "tutor", label: "Ask tutor", key: "a" },
] as const;

/**
 * Select any phrase inside `[data-explainable]` and a small bar offers to explain it, give an example, say why it
 * matters here, or send it to the tutor. A glossary term answers from the card at once; anything else goes to
 * the explainer when one is set up.
 */
export function SelectionBar({ cardId, topic, explain, tutorLive }: { cardId?: string; topic: string; explain: boolean; tutorLive: boolean }) {
  const c = useContext(TermsContext);
  const [sel, setSel] = useState<Sel | null>(null);
  const [res, setRes] = useState<Result | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    const read = () => {
      const s = getSelection();
      const text = s?.toString().replace(/\s+/g, " ").trim() ?? "";
      const node = s?.anchorNode instanceof Element ? s.anchorNode : s?.anchorNode?.parentElement;
      const root = node?.closest("[data-explainable]");
      if (!s || s.isCollapsed || text.length < 2 || text.length > 200 || !root || node?.closest("input,textarea")) return setSel(null);
      const range = s.getRangeAt(0);
      const section = node?.closest("section") ?? root;
      setSel({ text, at: range.getBoundingClientRect(), context: (section.textContent ?? "").replace(/\s+/g, " ").slice(0, 600) });
      setRes(null);
    };
    const onUp = (e: Event) => { if (!(e.target as HTMLElement).closest?.("[data-selbar]")) setTimeout(read, 0); };
    const onKeyUp = (e: KeyboardEvent) => { if (e.shiftKey) read(); };
    addEventListener("pointerup", onUp);
    addEventListener("keyup", onKeyUp);
    return () => { removeEventListener("pointerup", onUp); removeEventListener("keyup", onKeyUp); };
  }, []);
  const anchor = sel?.at;
  useLayoutEffect(() => { if (anchor && bar.current) setPos(placeAbove(bar.current, anchor)); }, [anchor, res?.state]);
  const run = useCallback(async (intent: (typeof INTENTS)[number]["id"]) => {
    if (!sel) return;
    const phrase = sel.text;
    if (intent === "tutor") {
      setRes({ phrase, state: "busy", text: "" });
      const ok = await fetch("/api/signal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "ask", intent, topic, cardId, phrase, context: sel.context }) }).then((r) => r.ok, () => false);
      return setRes({ phrase, state: ok ? "done" : "error", text: ok ? (tutorLive ? "Sent to your tutor. If a question is open, the reply shows under it." : "Saved for your tutor. The next session on this topic starts from it.") : "Couldn't send it. Is cards serve running?" });
    }
    const known = c && lookup(c.terms, phrase);
    if (known) {
      // Logged in the background (a lookup is a gap the tutor can probe); the answer is already here, so no model runs.
      fetch("/api/signal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "ask", intent, topic, cardId, phrase }) }).catch(() => {});
      return setRes({ phrase, state: "done", from: "From the card's glossary", text: intent === "example" ? known.example : intent === "why" && c.why ? known.why ?? known.plain : known.plain });
    }
    setRes({ phrase, state: "busy", text: "" });
    try {
      const r = await fetch("/api/explain", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cardId, topic, phrase, intent, context: sel.context }) });
      const b = await r.json();
      if (b.ok) setRes({ phrase, state: "done", text: b.text, from: b.from === "glossary" ? "From the card's glossary" : "From a model, not the card." });
      else setRes({ phrase, state: "error", text: r.status === 501 ? "No explainer is set up, so only glossary terms explain here. Ask the tutor instead?" : `Couldn't explain it: ${b.error}` });
    } catch {
      setRes({ phrase, state: "error", text: "Couldn't reach cards serve." });
    }
  }, [sel, c, cardId, topic, tutorLive]);
  // Without an explainer only glossary terms can be explained; sending to the tutor always works.
  const glossed = !!(sel && c && lookup(c.terms, sel.text));
  // "Why here" says how a phrase changes the answer, so it waits for the answer like a term's why.
  const intents = INTENTS.filter((x) => (x.id === "tutor" || explain || glossed) && (x.id !== "why" || c?.why !== false));
  const keys = intents.map((x) => x.key).join("");
  useEffect(() => {
    if (!sel) return;
    const on = (e: KeyboardEvent) => {
      if (typing(e)) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); getSelection()?.removeAllRanges(); setSel(null); return; }
      const hit = INTENTS.find((x) => x.key === e.key && keys.includes(x.key));
      if (hit) { e.preventDefault(); e.stopImmediatePropagation(); run(hit.id); }
    };
    addEventListener("keydown", on, true);
    return () => removeEventListener("keydown", on, true);
  }, [sel, run, keys]);
  if (!sel) return null;
  return createPortal(
    <div ref={bar} data-selbar role="toolbar" aria-label={`Selected: ${sel.text}`} onMouseDown={(e) => e.preventDefault()}
      className="pop fixed z-50 max-w-[min(440px,calc(100vw-24px))] rounded-2xl bg-[var(--pill)] p-1 text-[13px] shadow-[inset_0_0_0_1px_var(--line-strong),0_14px_36px_-12px_rgb(0_0_0/0.6)] backdrop-blur-xl"
      style={pos ?? { left: -9999, top: 0 }}>
      <div className="sr-only" aria-live="polite">{res && res.state !== "busy" ? res.text : ""}</div>
      {!res ? (
        <div className="flex flex-wrap">
          {intents.map((x) => (
            <button key={x.id} type="button" onClick={() => run(x.id)} className="press whitespace-nowrap rounded-xl px-3 py-1.5 text-fg hover:bg-surface">
              {x.label}<kbd className="ml-1.5 max-[440px]:hidden">{x.key}</kbd>
            </button>
          ))}
        </div>
      ) : (
        <div className="px-3 py-2.5">
          <div className="line-clamp-1 text-[12px] text-fg-3">“{res.phrase}”</div>
          {res.state === "busy" ? <p className="breathe mt-1 text-fg-2">Thinking</p> : <p className={`wrap-pretty mt-1 text-[14.5px] leading-snug ${res.state === "error" ? "text-fg-2" : "text-fg"}`} aria-hidden="true">{res.text}</p>}
          {res.from && <p className="mt-1.5 text-[11.5px] text-fg-3">{res.from}</p>}
          {res.state === "error" && !res.text.startsWith("Couldn't send") && (
            <button type="button" onClick={() => run("tutor")} className="press mt-2 rounded-full bg-fg px-3 py-1 text-[12.5px] font-semibold text-canvas">Ask tutor<kbd className="ml-1.5 max-[440px]:hidden">a</kbd></button>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}

function placeAbove(el: HTMLElement, at: DOMRect, gap = 8) {
  const w = el.offsetWidth, h = el.offsetHeight;
  const left = Math.max(12, Math.min(innerWidth - w - 12, at.left + at.width / 2 - w / 2));
  const top = at.top - gap - h >= 12 ? at.top - gap - h : at.bottom + gap;
  return { left, top };
}

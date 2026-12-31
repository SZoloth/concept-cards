import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { z } from "zod";
import type { components } from "../src/catalog.ts";
import controls from "./controls.css?raw";
import { Inline } from "./inline.tsx";
import type { Explored } from "../src/lesson.ts";
import { useAction, useBeat, useLatest } from "./beat.ts";
import { LessonSteps, useLesson } from "./lesson.tsx";
import { Kicker } from "./registry.tsx";

// An Interactive is a drawing the card's author programmed. It runs in a frame with a null origin: its scripts run, and
// the content policy gives them no network, no storage and no way to the page. The page hears from it how tall it is,
// that it broke, that the learner pressed Esc to leave it, and what they moved. It tells the drawing its colors and the
// step a lesson is on. What the drawing reports is text for the tutor, cut to size here and checked again on the server.

const TOKENS = ["canvas", "surface", "raised", "line", "line-strong", "fg", "fg-2", "fg-3", "accent", "accent-soft", "right", "right-soft", "wrong", "wrong-soft", "font-sans", "font-mono", "ease-out"];
export const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

type Tokens = Record<string, string>;
/** The page's own values, so the frame never keeps a second copy of the palette. */
function tokens(): Tokens {
  const css = getComputedStyle(document.documentElement);
  return { ...Object.fromEntries(TOKENS.map((t) => [`--${t}`, css.getPropertyValue(`--${t}`).trim()])), "color-scheme": css.colorScheme };
}

const BASE = `*,::before,::after{box-sizing:border-box}
html{font:15px/1.45 var(--font-sans);color:var(--fg);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;overflow-x:hidden}
body{margin:0;display:flow-root;overflow-wrap:break-word}
svg{display:block;max-width:100%}
.tnum{font-variant-numeric:tabular-nums}
button{font:inherit;font-size:13px;color:var(--fg-2);background:var(--raised);border:0;box-shadow:inset 0 0 0 1px var(--line-strong);border-radius:999px;padding:7px 14px;min-height:34px;cursor:pointer;transition:transform 160ms var(--ease-out),background-color 150ms var(--ease-out),color 150ms var(--ease-out)}
button:active{transform:scale(.97)}
button[aria-pressed=true]{background:var(--fg);color:var(--canvas);box-shadow:none}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media(prefers-reduced-motion:reduce){*,::before,::after{animation:none!important;transition:none!important}}`;

// Runs before the author's code. Sizes come from the body's box, never from scrollHeight, which can't shrink.
// small and wide are for evals/render.sh, which can't look inside a frame with another origin.
const PRELUDE = `(()=>{
const say=(m)=>parent.postMessage({interactive:m},"*"),root=document.documentElement;
for(const k of["RTCPeerConnection","webkitRTCPeerConnection"])try{Object.defineProperty(window,k,{value:undefined})}catch{}
addEventListener("error",(e)=>{if(!/^ResizeObserver loop/.test(e.message))say({error:String(e.message||"error")})});
addEventListener("unhandledrejection",(e)=>say({error:String(e.reason)}));
let step=null,size;const follow=[];
addEventListener("message",(e)=>{if(e.source!==parent||!e.data)return;const d=e.data;
if(d.tokens)for(const[k,v]of Object.entries(d.tokens))root.style.setProperty(k,v);
if(d.size)size?.();
if(Number.isInteger(d.step)&&d.step!==step){step=d.step;follow.forEach((f)=>f(step))}});
Object.defineProperty(window,"cards",{configurable:true,value:Object.freeze({report:(state)=>say({state}),onStep:(f)=>{follow.push(f);if(step!==null)f(step)}})});
// A label with an output before its input names the output, so the label around the control counts too.
const labelOf=(el)=>{const l=el.labels?.[0]||el.closest("label");return l&&(l.querySelector("span")||l).textContent};
const named=(el)=>(el.getAttribute("aria-label")||labelOf(el)||el.textContent||el.id).replace(/\\s+/g," ").trim();
// A drag on the drawing itself sets a control from code, so its input events count while the pointer is down.
let held=false;for(const[k,v]of[["pointerdown",true],["pointerup",false],["pointercancel",false]])addEventListener(k,(e)=>{if(e.isTrusted)held=v},true);
addEventListener("input",(e)=>{if(e.isTrusted||held)say({move:{control:named(e.target),value:e.target.type==="checkbox"?(e.target.checked?"on":"off"):String(e.target.selectedOptions?.[0]?.textContent??e.target.value)}})});
addEventListener("click",(e)=>{const b=e.isTrusted&&e.target.closest?.("button");if(b)say({move:{control:named(b),value:b.hasAttribute("aria-pressed")?(b.getAttribute("aria-pressed")==="true"?"on":"off"):"pressed"}})});
addEventListener("keydown",(e)=>{if(e.key==="Escape"&&!e.defaultPrevented)say({leave:true})});
const fill=(r)=>r.style.setProperty("--fill",((r.value-r.min)/((r.max||100)-r.min||1))*100+"%");
addEventListener("input",(e)=>{if(e.target.type==="range")fill(e.target)},true);
addEventListener("scroll",()=>say({end:innerHeight+scrollY>=root.scrollHeight-4}));
addEventListener("DOMContentLoaded",()=>{
document.querySelectorAll("input[type=range]").forEach(fill);
size=()=>{let small=99;const all=document.createTreeWalker(document.body,4);
while(all.nextNode()){const n=all.currentNode,p=n.parentElement;if(!n.data.trim()||!p.getClientRects().length||/^(script|style)$/i.test(p.tagName))continue;
small=Math.min(small,parseFloat(getComputedStyle(p).fontSize)*(p.ownerSVGElement?p.getScreenCTM()?.a??1:1))}
say({height:Math.ceil(document.body.getBoundingClientRect().height),wide:Math.max(0,root.scrollWidth-root.clientWidth),small:+small.toFixed(1)})};
new ResizeObserver(size).observe(document.body);size()})})()`;

export const frameDoc = (html: string, t: Tokens) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><meta name="viewport" content="width=device-width"><style>:root{${Object.entries(t).map(([k, v]) => `${k}:${v}`).join(";")}}
${BASE}
${controls}</style><script>${PRELUDE}</script></head><body>${html}</body></html>`;

const MAX = 900, LEAST = 240;
/** In a tutor turn the frame takes the room between where it starts and the answer box, and scrolls inside itself past
 *  that. A fixed share of the screen hid a drawing's controls above an empty page. */
const room = (el: HTMLElement) => {
  const dock = el.closest(".picture") && document.querySelector<HTMLElement>(".dock");
  return dock ? Math.max(LEAST, Math.floor(innerHeight - (el.getBoundingClientRect().top + scrollY) - dock.offsetHeight - 44)) : MAX;
};
type Said = { end?: unknown; move?: unknown; state?: unknown; height?: unknown; wide?: unknown; small?: unknown; error?: unknown; leave?: unknown };

const cut = (v: unknown, max: number) => String(v ?? "").slice(0, max);
/** What a drawing says about itself, as flat facts: at most 12, short. */
export const facts = (v: unknown): NonNullable<Explored["state"]> => (v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).slice(0, 12).map(([k, x]) => [cut(k, 40), typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x)) ? x : cut(x, 80)])) : {});

export function Interactive({ props }: { props: z.infer<(typeof components)["Interactive"]["props"]> }) {
  const { ready, mode, explore, exploreState, step: around } = useBeat();
  const lesson = useLesson(props.steps ?? []);
  // A card met again is practice: the steps are there to reread, and nothing waits for them.
  const due = !!props.steps && mode === "learn" && !lesson.done;
  useEffect(() => ready(!due), [ready, due]);
  useAction(due ? { label: `Next: ${lesson.next!.label}`, run: lesson.forward } : null);
  const step = props.steps ? lesson.at : around;
  const tell = useLatest({ explore, exploreState, step });
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLElement>(null);
  const [size, setSize] = useState({ height: props.height ?? 320, wide: 0, small: 0 });
  const [max, setMax] = useState(MAX);
  const [end, setEnd] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Read once: a theme change is sent in, so it never restarts what the learner is doing.
  const doc = useMemo(() => (typeof document === "undefined" ? "" : frameDoc(props.html, tokens())), [props.html]);
  // The frame can load before this page listens, and a browser holds back an off-screen frame's own observer: so ask.
  const askSize = useCallback(() => frame.current?.contentWindow?.postMessage({ size: true }, "*"), []);
  useEffect(() => {
    const hear = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const m = (e.data as { interactive?: Said } | null)?.interactive;
      if (!m || typeof m !== "object") return;
      if (typeof m.error === "string") setError(m.error.slice(0, 200));
      const { move, state } = m as { move?: { control?: unknown; value?: unknown }; state?: unknown };
      if (move && typeof move === "object" && move.control) tell.current.explore?.(cut(move.control, 60), cut(move.value, 60));
      if (state) tell.current.exploreState?.(facts(state));
      if (m.leave) box.current?.focus({ preventScroll: true });
      if (typeof m.end === "boolean") setEnd(m.end);
      const n = Number(m.height);
      if (n > 0) setMax(room(frame.current));
      if (n > 0) setSize((was) => {
        const next = { height: Math.min(MAX, Math.max(40, Math.ceil(n))), wide: Number(m.wide) || 0, small: Number(m.small) || 0 };
        return was.height === next.height && was.wide === next.wide && was.small === next.small ? was : next;
      });
    };
    const theme = matchMedia("(prefers-color-scheme: light)");
    const recolor = () => frame.current?.contentWindow?.postMessage({ tokens: tokens() }, "*");
    addEventListener("message", hear);
    addEventListener("resize", askSize);
    theme.addEventListener("change", recolor);
    askSize();
    return () => { removeEventListener("message", hear); removeEventListener("resize", askSize); theme.removeEventListener("change", recolor); };
  }, [tell, askSize]);
  // Sent again when the frame first reports its size: until then it may not be listening.
  const heard = size.small > 0;
  useEffect(() => { if (step !== undefined) frame.current?.contentWindow?.postMessage({ step }, "*"); }, [step, heard]);
  return (
    <section ref={box} tabIndex={-1} className="outline-none">
      <Kicker>{props.title}</Kicker>
      {props.steps && <LessonSteps steps={props.steps} lesson={lesson} />}
      {error
        ? <p className="wrap-pretty rounded-2xl bg-surface px-4 py-3.5 text-[15px] leading-snug text-fg-2 shadow-[inset_0_0_0_1px_var(--line)]"><span className="mb-1 block text-[13px] text-fg-3">This drawing stopped working. It shows:</span><Inline text={props.alt} /></p>
        : <>
            <p className="sr-only">{props.alt}</p>
            <iframe ref={frame} title={props.title} srcDoc={doc} onLoad={askSize} sandbox="allow-scripts" referrerPolicy="no-referrer" data-interactive data-wide={size.wide} data-small={size.small}
              style={{ height: size.height, maxHeight: max }} className={`block w-full border-0 bg-transparent ${size.height > max && !end ? "[mask-image:linear-gradient(to_bottom,#000_calc(100%-36px),transparent)]" : ""}`} />
          </>}
      {error && <span hidden data-interactive-error={error} />}
      {props.caption && <p className="wrap-pretty mt-4 text-fg-2"><Inline text={props.caption} /></p>}
    </section>
  );
}

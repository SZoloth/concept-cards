import { useEffect, useLayoutEffect, useRef, type ReactNode, type Ref, type RefObject, type TextareaHTMLAttributes } from "react";
import { flushSync } from "react-dom";
import { useLatest } from "./beat.ts";
import { inTopic, splitTopic } from "../src/order.ts";

export const go = (hash: string) => { location.hash = hash; };
/** A route inside the topic the learner is in now, if any. */
export const here = (hash: string) => inTopic(hash, splitTopic(location.hash).topic);
export const typing = (e: KeyboardEvent) => e.metaKey || e.ctrlKey || e.altKey || !!(e.target as HTMLElement).closest("textarea,select,[contenteditable]");

export function useKeys(map: Record<string, (e: KeyboardEvent) => void>) {
  const ref = useLatest(map);
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (!typing(e) && !e.defaultPrevented) ref.current[e.key]?.(e); };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [ref]);
}

export type Btn = { label: ReactNode; run?: () => void; disabled?: boolean; tone?: "ok"; ref?: Ref<HTMLButtonElement> };

/** even: two equal choices. Neither has the focus or the fill, so Enter can't pick one by habit; Tab reaches the first. */
export function Pill({ primary, secondary, note, even = false }: { primary?: Btn; secondary?: { label: ReactNode; run: () => void }; note?: ReactNode; even?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (even) box.current?.focus({ preventScroll: true }); }, [even]);
  if (!primary && !secondary && !note) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center bg-gradient-to-t from-canvas via-canvas/80 to-canvas/0 px-3 pb-[max(18px,env(safe-area-inset-bottom))] pt-10 [translate:0_calc(-1*var(--kb,0px))]">
      <div ref={box} data-pill {...(even ? { tabIndex: -1, role: "group", "aria-label": "Did you have it?" } : {})} className="pointer-events-auto flex max-w-full items-center gap-1 rounded-full bg-[var(--pill)] p-[5px] shadow-[inset_0_0_0_1px_var(--line-strong),0_12px_32px_-10px_rgb(0_0_0/0.6)] backdrop-blur-xl [view-transition-name:pill] max-[300px]:w-full max-[300px]:flex-col-reverse max-[300px]:items-stretch max-[300px]:rounded-[24px]">
        {note && <span className="min-w-0 truncate pl-3.5 pr-2 text-[13px] text-fg-2 [overflow-wrap:normal] max-[300px]:hidden">{note}</span>}
        {secondary && (
          <button type="button" onClick={secondary.run} className={`press shrink-0 whitespace-nowrap rounded-full px-4 py-2.5 text-[14px] [overflow-wrap:normal] max-[300px]:whitespace-normal max-[300px]:px-2 max-[300px]:leading-tight ${even ? "bg-fg/10 font-semibold text-fg" : "text-fg-2 hover:text-fg"}`}>{secondary.label}</button>
        )}
        {primary && (
          <button ref={primary.ref} type="button" onClick={primary.run} disabled={primary.disabled}
            className={`press min-w-0 whitespace-nowrap rounded-full py-2.5 text-[14px] font-semibold [overflow-wrap:normal] disabled:opacity-35 max-[300px]:flex-1 max-[300px]:whitespace-normal max-[300px]:px-3 max-[300px]:leading-tight ${even ? "bg-fg/10 px-4 text-fg" : primary.tone === "ok" ? "bg-ok px-6 text-canvas" : "bg-fg px-6 text-canvas"}`}>
            {primary.label}
          </button>
        )}
      </div>
    </div>
  );
}

/** The look of a text box that stands on its own. */
export const FIELD = "rounded-2xl bg-surface px-4 py-3 leading-relaxed shadow-[inset_0_0_0_1px_var(--line-strong)] transition-shadow duration-150 focus:shadow-[inset_0_0_0_1.5px_var(--accent)]";
const PILL_GAP = 30; // the pill's own distance from the edge, and some air

/** Where the learner writes: it grows with the text, Enter sends, Shift+Enter breaks the line, Esc leaves the box. */
export function WordsBox({ value, set, send, box, className = "", ...rest }: { value: string; set: (v: string) => void; send: () => void; box?: RefObject<HTMLTextAreaElement | null> } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange" | "onKeyDown">) {
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = box ?? own;
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; }
  }, [value, ref]);
  // A phone's keyboard covers the bottom of the page without resizing it: lift the pill above it, and keep the box above the pill.
  // The tutor's box (.dock) holds the bottom edge by itself.
  useEffect(() => {
    const vv = window.visualViewport, root = document.documentElement;
    const fit = () => {
      const el = ref.current;
      const hidden = vv && vv.scale < 1.05 ? Math.round(innerHeight - vv.offsetTop - vv.height) : 0; // zooming in hides the edges too
      const kb = hidden > 60 ? hidden : 0;
      root.style.setProperty("--kb", `${kb}px`);
      if (!el || document.activeElement !== el || el.closest(".dock")) return;
      const over = el.getBoundingClientRect().bottom + PILL_GAP + (document.querySelector<HTMLElement>("[data-pill]")?.offsetHeight ?? 0) - (innerHeight - kb);
      if (over > 0) scrollBy(0, over);
    };
    fit();
    const el = ref.current, onFocus = () => requestAnimationFrame(fit); // the pill may change its height with the same step
    vv?.addEventListener("resize", fit);
    el?.addEventListener("focus", onFocus);
    return () => { vv?.removeEventListener("resize", fit); el?.removeEventListener("focus", onFocus); root.style.removeProperty("--kb"); };
  }, [value, ref]);
  return (
    <textarea ref={ref} value={value} onChange={(e) => set(e.target.value)} {...rest}
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.stopPropagation(); e.currentTarget.blur(); }
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); send(); }
      }}
      className={`block w-full resize-none overflow-y-auto text-[16px] text-fg outline-none placeholder:text-fg-3 ${className}`} />
  );
}
export const Key = ({ k }: { k: string }) => <kbd className="ml-2 max-[440px]:hidden">{k}</kbd>;

/** home: the way back to the deck; the try-it page has none. */
export function Top({ title, step, of, extra, home = true }: { title: string; step?: number; of?: number; extra?: ReactNode; home?: boolean }) {
  return (
    <>
      {of !== undefined && of > 1 && step !== undefined && (
        <div className="fixed inset-x-0 top-[env(safe-area-inset-top)] z-20 h-[3px] bg-line [view-transition-name:progress]" role="progressbar" aria-valuemin={1} aria-valuemax={of} aria-valuenow={step + 1} aria-label="Progress">
          <div className="h-full bg-fg transition-[width] duration-500 ease-[var(--ease-drawer)]" style={{ width: `${((step + 1) / of) * 100}%` }} />
        </div>
      )}
      <div className="flex items-center justify-between gap-3 pt-5 text-[12.5px] text-fg-3">
        {home && <a href={here("#/")} className="press -ml-2 shrink-0 whitespace-nowrap rounded-full px-2 py-1 hover:text-fg">← Deck<kbd className="ml-1.5 max-[440px]:hidden">esc</kbd></a>}
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-right [overflow-wrap:normal]">{title}</span>
          {extra}
        </span>
      </div>
    </>
  );
}

export function transition(dir: "fwd" | "back", update: () => void) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (!doc.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return update();
  document.documentElement.dataset.dir = dir;
  doc.startViewTransition(() => flushSync(update));
}

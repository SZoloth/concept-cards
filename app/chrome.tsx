import { useEffect, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";
import { useLatest } from "./beat.ts";

export const go = (hash: string) => { location.hash = hash; };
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

export function Pill({ primary, secondary, note }: { primary?: Btn; secondary?: { label: ReactNode; run: () => void }; note?: ReactNode }) {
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
export const Key = ({ k }: { k: string }) => <kbd className="ml-2 max-[440px]:hidden">{k}</kbd>;

export function Top({ title, step, of }: { title: string; step?: number; of?: number }) {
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

export function transition(dir: "fwd" | "back", update: () => void) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (!doc.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return update();
  document.documentElement.dataset.dir = dir;
  doc.startViewTransition(() => flushSync(update));
}

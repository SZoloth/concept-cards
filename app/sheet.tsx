import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTerms } from "./terms.tsx";

/** The hairline row that opens a sheet. */
export function SheetRow({ kicker, title, k, open, className = "" }: { kicker: string; title: string; k: string; open: () => void; className?: string }) {
  return (
    <button type="button" onClick={open} aria-haspopup="dialog"
      className={`press bleed rise flex w-[calc(100%+2*var(--gutter))] items-baseline gap-3 max-[300px]:flex-col max-[300px]:gap-1 border-y border-line py-3.5 text-left hover:bg-surface ${className}`}>
      <span className="shrink-0 text-[12.5px] text-fg-3">{kicker}</span>
      <span className="wrap-pretty min-w-0 flex-1 text-[15px] text-fg">{title}</span>
      <kbd className="shrink-0 max-[440px]:hidden">{k}</kbd>
    </button>
  );
}

/** A drawer from the bottom. Esc or its own key closes it; focus stays inside. */
export function Sheet({ kicker, title, k, close, children }: { kicker: string; title: string; k: string; close: () => void; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const terms = useTerms();
  const termsRef = useRef(terms);
  termsRef.current = terms;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    panel.current?.focus({ preventScroll: true });
    // A term popover opened in the drawer belongs to it: it closes with the drawer.
    const shut = () => { termsRef.current?.show(null); close(); };
    const on = (e: KeyboardEvent) => {
      // Esc closes an open term popover first (its own handler), then the drawer.
      if (e.key === "Escape" && termsRef.current?.open) return;
      if (e.key === "Escape" || (e.key === k && !e.metaKey && !e.ctrlKey && !e.altKey)) { e.preventDefault(); e.stopImmediatePropagation(); shut(); return; }
      if (e.key === "Tab" && panel.current) {
        const all = [...panel.current.querySelectorAll<HTMLElement>("button,[href],[tabindex]:not([tabindex='-1'])")];
        const first = all[0], last = all.at(-1);
        if (!first || !last) { e.preventDefault(); return; }
        if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
      // Every other key stays with the drawer, so no card shortcut (Enter, 1-4, g...) reaches the card behind it.
      // Enter and Space still open a focused term: the term's own handler takes them.
      else if (!((e.key === "Enter" || e.key === " ") && (e.target as HTMLElement).closest("[data-term]"))) e.stopImmediatePropagation();
    };
    addEventListener("keydown", on, true);
    return () => { removeEventListener("keydown", on, true); termsRef.current?.show(null); prev?.focus({ preventScroll: true }); };
  }, [close, k]);
  return createPortal(
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-canvas/70 pt-[env(safe-area-inset-top)] backdrop-blur-md" onClick={() => { terms?.show(null); close(); }}>
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="sheet-title" onClick={(e) => e.stopPropagation()}
        className="sheet gutter max-h-[85dvh] w-full max-w-[680px] overflow-y-auto rounded-t-[28px] bg-raised pb-[max(28px,env(safe-area-inset-bottom))] pt-3 shadow-[inset_0_1px_0_var(--line-strong),0_-24px_60px_-20px_rgb(0_0_0/0.7)] outline-none">
        <div className="mx-auto mb-5 h-1 w-9 rounded-full bg-line-strong" aria-hidden />
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="mb-1.5 text-[13px] text-fg-3">{kicker}</div>
            <h2 id="sheet-title" className="wrap-balance text-sub font-semibold leading-tight tracking-[-0.02em]">{title}</h2>
          </div>
          <button type="button" onClick={() => { terms?.show(null); close(); }} className="press -mr-2 shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[13px] text-fg-3 hover:text-fg">Close<kbd className="ml-1.5 max-[440px]:hidden">esc</kbd></button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

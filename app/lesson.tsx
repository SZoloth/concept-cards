import { useCallback, useId, useMemo, useState, type KeyboardEvent } from "react";
import type { Step } from "../src/lesson.ts";
import { Prose } from "./inline.tsx";

export type Lesson = { at: number; go: (i: number) => void; done: boolean; next?: Step; forward: () => void; opened: (i: number) => boolean };

/** Where the learner is in a worked explanation, and whether they have opened every step. */
export function useLesson(steps: Step[]): Lesson {
  const [at, setAt] = useState(0);
  const [seen, setSeen] = useState<ReadonlySet<number>>(() => new Set([0]));
  const go = useCallback((i: number) => { setAt(i); setSeen((s) => (s.has(i) ? s : new Set([...s, i]))); }, []);
  // The next step he hasn't opened, from here on and then from the start.
  const next = useMemo(() => steps.map((_, i) => (at + 1 + i) % steps.length).find((i) => !seen.has(i)), [steps, at, seen]);
  return { at, go, done: next === undefined, next: next === undefined ? undefined : steps[next], forward: () => { if (next !== undefined) go(next); }, opened: (i) => seen.has(i) };
}

/** The steps as chips, and what the open one says. The drawing they move sits right below. */
export function LessonSteps({ steps, lesson }: { steps: Step[]; lesson: Lesson }) {
  const id = useId();
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const to = (lesson.at + d + steps.length) % steps.length;
    lesson.go(to);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
  };
  return (
    <div className="mb-5">
      <div role="tablist" aria-label="Steps" onKeyDown={keys} className="flex flex-wrap gap-1.5">
        {steps.map((s, i) => {
          const on = i === lesson.at;
          return (
            <button key={i} id={`${id}-${i}`} type="button" role="tab" aria-selected={on} aria-controls={`${id}-body`} tabIndex={on ? 0 : -1} onClick={() => lesson.go(i)}
              className={`press inline-flex min-h-9 min-w-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-left text-[13px] leading-tight ${on ? "bg-fg font-medium text-canvas" : `bg-raised hover:text-fg ${lesson.opened(i) ? "text-fg-2" : "text-fg-3"}`}`}>
              <span className="tnum font-mono text-[11px] opacity-60" aria-hidden>{i + 1}</span>{s.label}
            </button>
          );
        })}
      </div>
      <div id={`${id}-body`} role="tabpanel" aria-labelledby={`${id}-${lesson.at}`} className="mt-3.5 max-w-[62ch] space-y-2 text-[16px] leading-relaxed">
        <div key={lesson.at} className="swap"><Prose text={steps[lesson.at]!.body} /></div>
      </div>
    </div>
  );
}

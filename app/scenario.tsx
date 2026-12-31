import type { Card } from "../src/card.ts";
import { Sheet, SheetRow } from "./sheet.tsx";
import { TermText } from "./terms.tsx";

export type Scenario = NonNullable<Card["scenario"]>;

function Steps({ scenario, stagger = false }: { scenario: Scenario; stagger?: boolean }) {
  return (
    <ol className="mt-6 border-b border-line">
      {scenario.steps.map((s, i) => (
        <li key={i} style={stagger ? { animationDelay: `${120 + i * 50}ms` } : undefined}
          className={`${stagger ? "rise " : ""}grid grid-cols-[4.75rem_minmax(0,1fr)] gap-x-3 border-t border-line py-3.5 max-[300px]:grid-cols-1 max-[300px]:gap-y-0.5`}>
          <span className="tnum pt-[3px] font-mono text-[12px] text-fg-3">{s.time ?? `${i + 1}`}</span>
          <span className="wrap-pretty text-[15.5px] leading-snug"><TermText text={s.text} /></span>
        </li>
      ))}
    </ol>
  );
}

/** The walk-through laid flat, for the page that shows every beat at once. */
export function ScenarioList({ scenario }: { scenario: Scenario }) {
  return (
    <section className="border-t border-line py-12">
      <div className="mb-1.5 text-[13px] text-fg-3">In practice</div>
      <h2 className="wrap-balance text-sub font-semibold leading-tight tracking-[-0.02em]">{scenario.title}</h2>
      <Steps scenario={scenario} />
    </section>
  );
}

/** The row under a beat that opens the drawer. */
export const ScenarioRow = ({ scenario, open, className }: { scenario: Scenario; open: () => void; className?: string }) => <SheetRow kicker="In practice" title={scenario.title} k="t" open={open} className={className} />;

/** A concrete workday for the card's idea. */
export const ScenarioSheet = ({ scenario, close }: { scenario: Scenario; close: () => void }) => <Sheet kicker="In practice" title={scenario.title} k="t" close={close}><Steps scenario={scenario} stagger /></Sheet>;

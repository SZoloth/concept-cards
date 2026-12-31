import { useId, useState } from "react";
import type { Card } from "../src/card.ts";
import type { Method } from "../src/methods.ts";
import { useReadyNow } from "./beat.ts";
import { Headline, Kicker } from "./registry.tsx";

// A library method around a card: a way to work the question out, never its answer. The trap can hint at the answer,
// so it and the quote wait until the learner has answered.

const LINK = "text-fg-2 underline decoration-line-strong underline-offset-[3px] hover:text-fg hover:decoration-fg-3";

export function Source({ m }: { m: Method }) {
  return <>{m.author} · <a href={m.source.url} target="_blank" rel="noreferrer" className={LINK}>{m.source.title}</a></>;
}

function Steps({ m }: { m: Method }) {
  return (
    <ol className="border-b border-line">
      {m.steps.map((s, i) => (
        <li key={s.label} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2 border-t border-line py-3">
          <span className="tnum pt-[3px] font-mono text-[12px] text-fg-3">{i + 1}</span>
          <span className="wrap-pretty text-[15.5px] leading-snug"><span className="font-semibold">{s.label}.</span> <span className="text-fg-2">{s.body}</span></span>
        </li>
      ))}
    </ol>
  );
}

/** What waits for the answer: the trap, the author's own words, and which wording is ours. */
export function After({ m }: { m: Method }) {
  return (
    <div className="mt-4 space-y-3 text-[14.5px] leading-snug">
      <p className="wrap-pretty"><span className="mr-1.5 text-[12px] font-medium text-fg-3">Watch out</span>{m.trap}</p>
      {m.quote && <p className="wrap-pretty text-fg-2"><span className="mr-1.5 text-[12px] font-medium text-fg-3">In the source</span>“{m.quote}”</p>}
      {m.provenance?.ours && <p className="wrap-pretty text-[12.5px] text-fg-3">Ours, not the author's: {m.provenance.ours}</p>}
    </div>
  );
}

/** The screen between the Claim and the card's first question. */
export function MethodBeat({ props: m }: { props: Method }) {
  useReadyNow();
  return (
    <section>
      <Kicker>A method to use</Kicker>
      <Headline>{m.name}</Headline>
      <p className="mt-2 text-[13px] text-fg-3"><Source m={m} /></p>
      <p className="wrap-pretty mt-4 text-[16px] text-fg-2">{m.useWhen}</p>
      <div className="mt-6"><Steps m={m} /></div>
      {m.stepsAre === "paraphrase" && <p className="mt-3 text-[12.5px] text-fg-3">The steps are in our words.</p>}
    </section>
  );
}

/** One closed row above a check, so the question keeps its place; it opens to the steps. */
export function MethodRow({ m, answered = false }: { m: Method; answered?: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="mb-6">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className="press flex min-h-11 w-full items-center gap-3 border-y border-line py-2.5 text-left hover:bg-surface">
        <span className="shrink-0 text-[12.5px] text-fg-3">Method</span>
        <span className="wrap-pretty min-w-0 flex-1 text-[14.5px] leading-snug">{m.name}</span>
        <span className={`shrink-0 text-fg-3 transition-transform duration-200 motion-reduce:transition-none ${open ? "rotate-90" : ""}`} aria-hidden>›</span>
      </button>
      <div id={id} hidden={!open} className="pt-3">
        <p className="mb-3 text-[13px] text-fg-3"><Source m={m} /></p>
        <Steps m={m} />
        {answered && <After m={m} />}
      </div>
    </div>
  );
}

/** The whole method again, under the answered check. */
export function MethodAgain({ m }: { m: Method }) {
  return (
    <section aria-label="Method" className="rise mt-12">
      <div className="mb-1.5 text-[13px] text-fg-3">The method again</div>
      <h3 className="text-sub font-semibold leading-tight tracking-[-0.02em]">{m.name}</h3>
      <p className="mb-4 mt-1.5 text-[13px] text-fg-3"><Source m={m} /></p>
      <Steps m={m} />
      <After m={m} />
    </section>
  );
}

const KEY = "@method";
/** The card as it plays: its method as a screen after the Claim, which always comes first and never asks. */
export function withMethod(card: Card, m?: Method): Card {
  if (!m) return card;
  const { root, elements } = card.spec;
  const [claim, ...rest] = elements[root]!.children ?? [];
  return { ...card, spec: { root, elements: { ...elements, [root]: { ...elements[root]!, children: [claim!, KEY, ...rest] }, [KEY]: { type: "Method", props: m } } } };
}

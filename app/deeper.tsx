import type { Deeper } from "../src/deeper.ts";
import { Prose } from "./inline.tsx";
import { HScroll } from "./registry.tsx";
import { Sheet, SheetRow } from "./sheet.tsx";
import { TermText } from "./terms.tsx";

const NUMBER = /^[−+$-]?[\d,.]+\s?(?:%|×|x)?$/;

function Sections({ deeper }: { deeper: Deeper }) {
  return (
    <div className="mt-6 space-y-8">
      {deeper.sections.map((s, i) => (
        <section key={i}>
          <h3 className="mb-2 text-[16px] font-semibold tracking-[-0.01em]"><TermText text={s.label} /></h3>
          <div className="space-y-3 text-[15.5px] leading-relaxed text-fg-2"><Prose text={s.body} /></div>
          {s.table && (
            <figure className="mt-4">
              <HScroll>
                <table className="tnum w-full border-collapse text-[14px]">
                  <thead><tr>{s.table.head.map((h, c) => <th key={c} scope="col" className={`whitespace-nowrap py-2 text-[12.5px] font-normal text-fg-3 ${c ? "pl-4 text-right" : "text-left"}`}>{h}</th>)}</tr></thead>
                  <tbody>{s.table.rows.map((r, n) => (
                    <tr key={n} className="border-t border-line">{r.map((v, c) => <td key={c} className={`py-2 ${c ? "pl-4 text-right" : "text-left text-fg-2"} ${NUMBER.test(v) ? "whitespace-nowrap" : ""}`}>{v}</td>)}</tr>
                  ))}</tbody>
                </table>
              </HScroll>
              {s.table.caption && <figcaption className="wrap-pretty mt-2 text-[13px] text-fg-3">{s.table.caption}</figcaption>}
            </figure>
          )}
        </section>
      ))}
    </div>
  );
}

const KICKER = "Go deeper";
export const DeeperRow = ({ deeper, open, className }: { deeper: Deeper; open: () => void; className?: string }) => <SheetRow kicker={KICKER} title={deeper.title} k="d" open={open} className={className} />;
export const DeeperSheet = ({ deeper, close }: { deeper: Deeper; close: () => void }) => <Sheet kicker={KICKER} title={deeper.title} k="d" close={close}><Sections deeper={deeper} /></Sheet>;

/** Laid flat, for the page that shows every beat at once. */
export const DeeperList = ({ deeper }: { deeper: Deeper }) => (
  <section className="border-t border-line py-12">
    <div className="mb-1.5 text-[13px] text-fg-3">{KICKER}</div>
    <h2 className="wrap-balance text-sub font-semibold leading-tight tracking-[-0.02em]">{deeper.title}</h2>
    <Sections deeper={deeper} />
  </section>
);

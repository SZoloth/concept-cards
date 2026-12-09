export type Format = "money" | "int" | "fixed1" | "percent" | "multiple" | "compact";

const compact = (n: number) => Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);

export function fmt(n: number, f: Format | undefined): string {
  switch (f) {
    case "money":
      return Math.abs(n) >= 10_000 ? `$${compact(n)}` : `$${Math.round(n).toLocaleString("en-US")}`;
    case "int":
      return Math.round(n).toLocaleString("en-US");
    case "fixed1":
      return n.toFixed(1);
    case "multiple":
      return `${Number.isInteger(n) ? n : n.toFixed(1)}×`;
    case "percent":
      return `${(n * 100).toFixed(Math.abs(n) < 0.1 ? 1 : 0)}%`;
    default:
      return Math.abs(n) >= 1000 ? compact(n) : Number.isInteger(n) ? String(n) : n.toFixed(2);
  }
}

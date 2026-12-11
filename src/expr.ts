// A tiny arithmetic language for card formulas. Specs are data, never code:
// numbers, the variables x and k, the constant pi, + - * / ^, parentheses, and a fixed function set.
const FUNCS: Record<string, (...a: number[]) => number> = {
  min: Math.min, max: Math.max, abs: Math.abs, sqrt: Math.sqrt, log: Math.log,
  log2: Math.log2, log10: Math.log10, exp: Math.exp, round: Math.round,
  floor: Math.floor, ceil: Math.ceil, sin: Math.sin, cos: Math.cos, tan: Math.tan,
};

type Tok = { k: "num"; v: number } | { k: "id"; v: string } | { k: "op"; v: string };

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === " ") { i++; continue; }
    const num = /^\d+(\.\d+)?/.exec(src.slice(i));
    if (num) { out.push({ k: "num", v: Number(num[0]) }); i += num[0].length; continue; }
    const id = /^[a-z][a-z0-9]*/.exec(src.slice(i));
    if (id) { out.push({ k: "id", v: id[0] }); i += id[0].length; continue; }
    if ("+-*/^(),".includes(c)) { out.push({ k: "op", v: c }); i++; continue; }
    throw new Error(`unexpected "${c}" at ${i}`);
  }
  return out;
}

export type Expr = (x: number, k?: number) => number;

export const PLOT_SAMPLES = 97;
export const plotXs = (min: number, max: number) => Array.from({ length: PLOT_SAMPLES }, (_, i) => min + ((max - min) * i) / (PLOT_SAMPLES - 1));

export function compile(src: string): Expr {
  const t = lex(src);
  let p = 0;
  const peek = () => t[p];
  const eat = (v: string) => {
    const tok = t[p];
    if (tok?.k !== "op" || tok.v !== v) throw new Error(`expected "${v}"`);
    p++;
  };
  // expr := term (('+'|'-') term)* ; term := unary (('*'|'/') unary)* ; unary := '-' unary | pow ; pow := atom ('^' unary)?
  const expr = (): Expr => {
    let l = term();
    for (let tok = peek(); tok?.k === "op" && (tok.v === "+" || tok.v === "-"); tok = peek()) {
      p++; const r = term(); const a = l;
      l = tok.v === "+" ? (x, k) => a(x, k) + r(x, k) : (x, k) => a(x, k) - r(x, k);
    }
    return l;
  };
  const term = (): Expr => {
    let l = unary();
    for (let tok = peek(); tok?.k === "op" && (tok.v === "*" || tok.v === "/"); tok = peek()) {
      p++; const r = unary(); const a = l;
      l = tok.v === "*" ? (x, k) => a(x, k) * r(x, k) : (x, k) => a(x, k) / r(x, k);
    }
    return l;
  };
  const unary = (): Expr => {
    const tok = peek();
    if (tok?.k === "op" && tok.v === "-") { p++; const u = unary(); return (x, k) => -u(x, k); }
    const base = atom();
    const nxt = peek();
    if (nxt?.k === "op" && nxt.v === "^") { p++; const e = unary(); return (x, k) => base(x, k) ** e(x, k); }
    return base;
  };
  const atom = (): Expr => {
    const tok = t[p++];
    if (!tok) throw new Error("unexpected end");
    if (tok.k === "num") { const v = tok.v; return () => v; }
    if (tok.k === "id") {
      if (tok.v === "x") return (x) => x;
      if (tok.v === "k") return (_x, k = 0) => k;
      if (tok.v === "pi") return () => Math.PI;
      const fn = FUNCS[tok.v];
      if (!fn) throw new Error(`unknown name "${tok.v}"`);
      eat("(");
      const args: Expr[] = [expr()];
      while (peek()?.k === "op" && peek()!.v === ",") { p++; args.push(expr()); }
      eat(")");
      return (x, k) => fn(...args.map((a) => a(x, k)));
    }
    if (tok.v === "(") { const e = expr(); eat(")"); return e; }
    throw new Error(`unexpected "${tok.v}"`);
  };
  const e = expr();
  if (p !== t.length) throw new Error(`trailing input at token ${p}`);
  return e;
}

/** Guess slider scale. The app opens the slider at GUESS_START and calls a guess "close" with guessClose; validation uses both so no card opens on its own answer. */
export const GUESS_START = 0.3;
export const guessScale = (min: number, max: number, log: boolean) => ({
  toT: (v: number) => (log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min)),
  fromT: (t: number) => (log ? min * (max / min) ** t : min + t * (max - min)),
});
export const guessClose = (g: number, answer: number, min: number, max: number, log: boolean) => {
  const { toT } = guessScale(min, max, log);
  return log ? Math.max(g, answer) / Math.min(g, answer) < 1.25 : Math.abs(toT(g) - toT(answer)) < 0.05;
};

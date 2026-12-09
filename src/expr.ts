// A tiny arithmetic language for Scrubber rows. Specs are data, never code:
// numbers, the variable x, + - * / ^, parentheses, and a fixed function set.
const FUNCS: Record<string, (...a: number[]) => number> = {
  min: Math.min, max: Math.max, abs: Math.abs, sqrt: Math.sqrt, log: Math.log,
  log2: Math.log2, log10: Math.log10, exp: Math.exp, round: Math.round,
  floor: Math.floor, ceil: Math.ceil,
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

export type Expr = (x: number) => number;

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
      l = tok.v === "+" ? (x) => a(x) + r(x) : (x) => a(x) - r(x);
    }
    return l;
  };
  const term = (): Expr => {
    let l = unary();
    for (let tok = peek(); tok?.k === "op" && (tok.v === "*" || tok.v === "/"); tok = peek()) {
      p++; const r = unary(); const a = l;
      l = tok.v === "*" ? (x) => a(x) * r(x) : (x) => a(x) / r(x);
    }
    return l;
  };
  const unary = (): Expr => {
    const tok = peek();
    if (tok?.k === "op" && tok.v === "-") { p++; const u = unary(); return (x) => -u(x); }
    const base = atom();
    const nxt = peek();
    if (nxt?.k === "op" && nxt.v === "^") { p++; const e = unary(); return (x) => base(x) ** e(x); }
    return base;
  };
  const atom = (): Expr => {
    const tok = t[p++];
    if (!tok) throw new Error("unexpected end");
    if (tok.k === "num") { const v = tok.v; return () => v; }
    if (tok.k === "id") {
      if (tok.v === "x") return (x) => x;
      const fn = FUNCS[tok.v];
      if (!fn) throw new Error(`unknown name "${tok.v}"`);
      eat("(");
      const args: Expr[] = [expr()];
      while (peek()?.k === "op" && peek()!.v === ",") { p++; args.push(expr()); }
      eat(")");
      return (x) => fn(...args.map((a) => a(x)));
    }
    if (tok.v === "(") { const e = expr(); eat(")"); return e; }
    throw new Error(`unexpected "${tok.v}"`);
  };
  const e = expr();
  if (p !== t.length) throw new Error(`trailing input at token ${p}`);
  return e;
}

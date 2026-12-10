export const LOOP_W = 320;
export type Measure = (text: string, size: number, weight: number) => number;
export const estimate: Measure = (text, size) => [...text].reduce((w, c) => w + size * (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(c) ? 1.05 : /[A-Z@%MW]/.test(c) ? 0.72 : 0.6), 0);
export const LABEL_SIZE = 9.5, NODE_SIZE = 11;
const LABEL_H = 13;
const NODE_H = 30;
const PAD = 4;

type Box = { x: number; y: number; w: number; h: number };
type Edge = { from: string; to: string; label: string; sign?: string };
export type LoopLayout = {
  width: number;
  height: number;
  nodes: { id: string; label: string; box: Box }[];
  edges: { edge: Edge; d: string; label: Box; text: string; start: { x: number; y: number }; end: { x: number; y: number } }[];
};

const NODE_GAP = 40;
const grow = (b: Box, d: number): Box => ({ x: b.x - d, y: b.y - d, w: b.w + 2 * d, h: b.h + 2 * d });
const hit = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export function layoutLoop(nodes: { id: string; label: string }[], edges: Edge[], measure: Measure = estimate): LoopLayout {
  const n = nodes.length, dense = n >= 5;
  const bend = dense ? 14 : 34;
  const widths = nodes.map((node) => Math.max(76, measure(node.label, NODE_SIZE, 600) + 22));
  const place = (rx: number, ry: number, cx: number, cy: number) => nodes.map((node, i) => {
    const a = -Math.PI / 2 + (i / n) * Math.PI * 2, w = widths[i]!;
    const x = cx + rx * Math.cos(a), y = cy + ry * Math.sin(a);
    return { ...node, x, y, box: { x: x - w / 2, y: y - NODE_H / 2, w, h: NODE_H } };
  });
  const apart = (ps: ReturnType<typeof place>) => ps.every((p, i) => ps.every((q, j) => j <= i || !hit(grow(p.box, NODE_GAP / 2), grow(q.box, NODE_GAP / 2))));
  let rx = dense ? 112 : 92, ry = dense ? 108 : 92;
  while (!apart(place(rx, ry, 0, 0)) && rx < 2000) { rx *= 1.06; ry *= 1.06; }
  const xs = place(rx, ry, 0, 0).flatMap((p) => [p.box.x, p.box.x + p.box.w]);
  const width = Math.max(LOOP_W, Math.ceil(Math.max(...xs) - Math.min(...xs) + 2 * PAD));
  const span = Math.max(...xs) - Math.min(...xs);
  const cx = (width - span) / 2 - Math.min(...xs), cy = ry + 40;
  const placed = place(rx, ry, cx, cy);
  const at = new Map(placed.map((p) => [p.id, p]));
  const out = edges.map((edge) => {
    const a = at.get(edge.from)!, b = at.get(edge.to)!;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    let nx = -(b.y - a.y), ny = b.x - a.x;
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl; ny /= nl;
    const twoWay = edges.some((e) => e.from === edge.to && e.to === edge.from);
    const side = twoWay ? 1 : (mx - cx) * nx + (my - cy) * ny >= 0 ? 1 : -1;
    const qx = mx + nx * side * bend, qy = my + ny * side * bend;
    const trim = (p: typeof a) => {
      const dx = qx - p.x, dy = qy - p.y, d = Math.hypot(dx, dy) || 1;
      const t = Math.min(p.box.w / 2 / (Math.abs(dx / d) || 1e-6), NODE_H / 2 / (Math.abs(dy / d) || 1e-6)) + 7;
      return { x: p.x + (dx / d) * t, y: p.y + (dy / d) * t };
    };
    const s = trim(a), e = trim(b);
    const text = `${edge.sign ? `${edge.sign} ` : ""}${edge.label}`;
    const w = measure(text, LABEL_SIZE, 400) + 2;
    const lx = twoWay && Math.abs(qx - cx) > 1 ? (qx < cx ? qx - 4 - w : qx + 4) : qx - w / 2;
    return { edge, text, start: s, end: e, d: `M${s.x.toFixed(1)} ${s.y.toFixed(1)} Q${qx.toFixed(1)} ${qy.toFixed(1)} ${e.x.toFixed(1)} ${e.y.toFixed(1)}`, label: { x: lx, y: qy - LABEL_H / 2, w, h: LABEL_H } };
  });
  const labels = out.map((o) => o.label);
  const solids = placed.map((p) => ({ x: p.box.x - PAD, y: p.box.y - PAD, w: p.box.w + 2 * PAD, h: p.box.h + 2 * PAD }));
  const clampX = (l: Box) => { l.x = Math.min(width - PAD - l.w, Math.max(PAD, l.x)); };
  labels.forEach(clampX);
  const taken: Box[] = [...solids];
  for (const l of labels) {
    const y0 = l.y;
    for (let k = 0; k < 400; k++) {
      const step = Math.ceil(k / 2) * 3 * (k % 2 ? -1 : 1);
      l.y = y0 + step;
      if (!taken.some((t) => hit(l, t))) break;
    }
    taken.push({ x: l.x - 1, y: l.y - 1, w: l.w + 2, h: l.h + 2 });
  }
  const top = Math.min(0, ...labels.map((l) => l.y - PAD));
  if (top < 0) {
    for (const b of [...labels, ...placed.map((p) => p.box)]) b.y -= top;
    out.forEach((o) => { o.start.y -= top; o.end.y -= top; });
    out.forEach((o) => { o.d = o.d.replace(/(-?\d+\.\d) (-?\d+\.\d)/g, (_, x, y) => `${x} ${(Number(y) - top).toFixed(1)}`); });
  }
  const bottom = Math.max(...labels.map((l) => l.y + l.h), ...placed.map((p) => p.box.y + p.box.h));
  return { width, height: Math.ceil(bottom + PAD * 2), nodes: placed.map((p) => ({ id: p.id, label: p.label, box: p.box })), edges: out };
}

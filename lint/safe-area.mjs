// Local oxlint rule. The app draws under the status bar and home indicator (viewport-fit=cover), so an element fixed to
// the top or bottom edge must pad or offset by that edge's env(safe-area-inset-*), or it hides under the notch.
// Limits, on purpose (it reads classes, not Tailwind's cascade): a shorthand inset undone by a longhand (py-[env] pb-0),
// a backdrop panel padded in only one branch, and a breakpoint-only `fixed` padded only at that breakpoint (flagged).

/** Class tokens in one class string, split into variants and the utility. A bracketed value is one piece. */
function tokens(text) {
  return (text.match(/(?:\[[^\]]*\]|[^\s"'`{}(),$[\]])+/g) ?? []).map((raw) => {
    const parts = [];
    let depth = 0, cur = "";
    for (const ch of raw) {
      if (ch === "[") depth++;
      if (ch === "]") depth--;
      if (ch === ":" && depth === 0) { parts.push(cur); cur = ""; } else cur += ch;
    }
    return { variants: parts, utility: cur.replace(/^!/, "") };
  });
}

/** Every class string a className expression can produce: each branch of a conditional on its own, with the
 *  template's shared text carried into each. Anything it can't read contributes nothing. */
function alternatives(node, source) {
  if (!node) return [""];
  switch (node.type) {
    case "Literal": return [typeof node.value === "string" ? node.value : ""];
    case "JSXExpressionContainer": return alternatives(node.expression, source);
    case "ConditionalExpression": return [...alternatives(node.consequent, source), ...alternatives(node.alternate, source)];
    case "LogicalExpression": return node.operator === "&&" ? [...alternatives(node.right, source), ""] : [...alternatives(node.left, source), ...alternatives(node.right, source)];
    case "TemplateLiteral": {
      let out = [""];
      node.quasis.forEach((q, i) => {
        out = out.map((s) => s + (q.value.cooked ?? q.value.raw));
        const e = node.expressions[i];
        if (e) { const alts = alternatives(e, source); out = out.flatMap((s) => alts.map((a) => `${s} ${a} `)).slice(0, 64); }
      });
      return out;
    }
    case "CallExpression": return node.arguments.reduce((acc, arg) => { const alts = alternatives(arg, source); return acc.flatMap((s) => alts.map((a) => `${s} ${a}`)).slice(0, 64); }, [""]);
    default: return [""];
  }
}

// A variant that moves the class onto something else: a pseudo-element or a child.
const elsewhere = (v) => v.some((x) => /^(before|after|placeholder|file|marker|selection|backdrop)$/.test(x) || x.startsWith("[&") || x.startsWith("*"));
const key = (v) => v.join(":");
const NAMES = ["inset-x", "inset-y", "inset", "top", "bottom", "py", "pt", "pb", "p", "my", "mt", "mb", "m"];
/** A utility's property name and value: inset-y-auto is inset-y with auto, pb-[env(...)] is pb with the bracket. */
function parse(u) {
  const bare = u.replace(/^-/, "");
  const name = NAMES.find((n) => bare.startsWith(`${n}-`));
  return name ? { name, value: bare.slice(name.length + 1) } : { name: "", value: "" };
}
const anchors = (u, side) => { const { name, value } = parse(u); return (name === side || name === "inset" || name === "inset-y") && value !== "auto"; };
const moves = (u, side) => [side, "inset", "inset-y", "p", "py", `p${side[0]}`, "m", "my", `m${side[0]}`].includes(parse(u).name);

function problems(own, kids, side) {
  const inset = `safe-area-inset-${side}`;
  const carries = (t) => moves(t.utility, side) && t.utility.includes(inset);
  // An inset that a breakpoint resets (pb-[env(...)] sm:pb-0) stops holding there, unless something there carries it.
  const holds = (t, pool) => !pool.some((u) => u.variants.length && parse(u.utility).name === parse(t.utility).name && !u.utility.includes(inset)
    && !pool.some((w) => carries(w) && key(w.variants) === key(u.variants)));
  for (const a of own.filter((t) => anchors(t.utility, side))) {
    // Under the anchor's own variants, or unconditional and not the very property the anchor resets.
    const covers = (t, pool) => carries(t) && holds(t, pool)
      && (t === a || key(t.variants) === key(a.variants) || (t.variants.length === 0 && parse(t.utility).name !== parse(a.utility).name));
    if (!own.some((t) => covers(t, own)) && !kids.some((t) => covers(t, kids))) return true;
  }
  return false;
}

const attr = (opening) => opening?.attributes?.find((p) => p.type === "JSXAttribute" && p.name?.name === "className")?.value;

const fixedEdgeSafeArea = {
  meta: { type: "problem", docs: { description: "Elements fixed to the top or bottom edge clear that edge's safe area." } },
  create(context) {
    const source = context.sourceCode;
    return {
      JSXOpeningElement(node) {
        const value = attr(node);
        if (!value) return;
        const kidsText = node.parent?.type === "JSXElement"
          ? node.parent.children.filter((c) => c.type === "JSXElement").flatMap((c) => alternatives(attr(c.openingElement), source)).join(" ")
          : "";
        const reported = new Set();
        for (const text of alternatives(value, source)) {
          const own = tokens(text).filter((t) => !elsewhere(t.variants));
          if (!own.some((t) => t.utility === "fixed")) continue;
          // A full-screen backdrop may leave the inset to its panel: its direct child elements.
          const kids = own.some((t) => t.utility === "inset-0") ? tokens(kidsText).filter((t) => !elsewhere(t.variants)) : [];
          for (const side of ["top", "bottom"]) {
            if (reported.has(side) || !problems(own, kids, side)) continue;
            reported.add(side);
            context.report({ node, message: `Fixed to the ${side} edge without env(safe-area-inset-${side}), so it sits under the ${side === "top" ? "status bar" : "home indicator"} on an iPhone home-screen app. Pad or offset it by env(safe-area-inset-${side}).` });
          }
        }
      },
    };
  },
};

export default { meta: { name: "cards" }, rules: { "fixed-edge-safe-area": fixedEdgeSafeArea } };

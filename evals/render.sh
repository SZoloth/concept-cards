#!/bin/sh
# Screenshot every card with all beats stacked, and every tutoring session, at a narrow and a wide pane width.
# Flags page overflow, page errors, drawing text under 9px, and edge labels that touch a node or each other.
# Prints overflow (scrollWidth > width) and page errors per card. Needs agent-browser and a running `cards serve`.
# For a tutor turn it also flags a question, facts, options or (from 560px) the end of a drawing that start below the first screen (BELOWFOLD).
# usage: evals/render.sh <out-dir> [port]
out="${1:?out dir}"; port="${2:-4517}"
mkdir -p "$out"
out=$(cd "$out" && pwd) # agent-browser resolves paths from its own folder
export AGENT_BROWSER_SESSION_NAME=concept-cards-render
ab() { agent-browser "$@" 2>&1 | grep -v -E "restore|behind the current|✓ Done"; }
ab close >/dev/null # errors pile up per session; start clean so old ones are not counted
ab set media dark >/dev/null
ids=$(curl -s "http://127.0.0.1:$port/api/state" | python3 -c 'import json,sys;print(" ".join(c["id"] for c in json.load(sys.stdin)["cards"]))')
# The smallest text any drawing renders, in screen pixels (SVG text shrinks with the drawing).
smallest='(()=>{let m=99;document.querySelectorAll("svg[viewBox]").forEach(s=>{const vb=s.viewBox.baseVal,r=s.getBoundingClientRect();if(!vb||!vb.width||!r.width)return;s.querySelectorAll("text").forEach(t=>{const f=parseFloat(getComputedStyle(t).fontSize);if(f)m=Math.min(m,f*r.width/vb.width)})});return m.toFixed(1)})()'
# Edge labels that touch a node box or another label, counted per drawing side (your model / what happens).
collide='(()=>{let n=0;document.querySelectorAll("svg[viewBox]").forEach(s=>{const rects=[...s.querySelectorAll("rect")].map(r=>r.getBBox());const groups=new Map();s.querySelectorAll("text[paint-order]").forEach(t=>groups.set(t.parentElement,[...(groups.get(t.parentElement)||[]),t.getBBox()]));const hit=(a,b)=>Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x)>1&&Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y)>1;groups.forEach(bs=>bs.forEach((b,i)=>{rects.forEach(r=>{if(hit(b,r))n++});bs.forEach((c,j)=>{if(j>i&&hit(b,c))n++})}))});return n})()'
# An Interactive draws in a frame of another origin, which this page can't look into. The frame reports its own sideways overflow, smallest text and errors.
frames='(()=>[...document.querySelectorAll("[data-interactive]")].flatMap(f=>[+f.dataset.wide>0&&"wide+"+f.dataset.wide,!(+f.dataset.small)&&"silent",+f.dataset.small<9&&"text"+f.dataset.small]).concat([...document.querySelectorAll("[data-interactive-error]")].map(e=>"error:"+e.dataset.interactiveError)).filter(Boolean).join(","))()'
# A tutor turn's question, facts and the start of its answer belong on the first screen, clear of the answer box.
# From 560px the whole drawing does too: a legend under the box once left four blank bars (2026-12-23).
fold='(()=>{const dock=document.querySelector(".dock")?.getBoundingClientRect().top;if(dock===undefined)return "";const end=Math.min(dock,innerHeight)+1;const late=([s,part])=>{const r=document.querySelector(s)?.getBoundingClientRect();return r&&(part?Math.min(r.bottom,r.top+part):r.bottom)>end};return [["h1"],["[aria-label=Givens]"],["[role=radiogroup]:not([data-matrix])",48],["[data-matrix]"],...(innerWidth>=560?[[".picture"]]:[])].filter(late).map(x=>x[0]).join(",")})()'
# The same checks for every screen, card or tutoring session: they draw with the same components.
problems() {
  sw=$(ab eval "document.documentElement.scrollWidth")
  errs=$(ab errors | grep -c . )
  small=$(ab eval "$smallest" | tr -d '"')
  hits=$(ab eval "$collide" | tr -d '"')
  inside=$(ab eval "$frames" | tr -d '"')
  flag=""; [ "$sw" -gt "$w" ] && flag=" OVERFLOW"; [ "$errs" -gt 0 ] && flag="$flag ERRORS=$errs"
  awk "BEGIN{exit !($small < 9)}" && flag="$flag SMALLTEXT=${small}px"
  [ "$hits" -gt 0 ] && flag="$flag LABELS=$hits"
  [ -n "$inside" ] && flag="$flag FRAME=$inside"
  printf '%s' "$flag"
}
sessions=$(curl -s "http://127.0.0.1:$port/api/state" | python3 -c 'import json,sys;print(" ".join(s["slug"] for s in json.load(sys.stdin).get("sessions", [])))')
for w in ${WIDTHS:-162 440 900}; do
  ab set viewport "$w" 900 >/dev/null
  for id in $ids; do
    ab open "http://127.0.0.1:$port/?r=$$-$w#/card/$id/all" >/dev/null
    sleep 1.2
    echo "$w $id$(problems)"
    ab screenshot --full "$out/$id-$w.png" >/dev/null
  done
  # Tutoring sessions render on their own route.
  for slug in $sessions; do
    ab open "http://127.0.0.1:$port/?r=$$-$w#/tutor/$slug" >/dev/null
    sleep 1.2
    late=$(ab eval "$fold" | tr -d '"')
    echo "$w tutor/$slug$(problems)${late:+ BELOWFOLD=$late}"
    mkdir -p "$out/tutor"; ab screenshot --full "$out/tutor/$slug-$w.png" >/dev/null
  done
done
ab close >/dev/null

#!/bin/sh
# Screenshot every card with all beats stacked, at a narrow and a wide pane width.
# Prints overflow (scrollWidth > width) and page errors per card. Needs agent-browser and a running `cards serve`.
# usage: evals/render.sh <out-dir> [port]
out="${1:?out dir}"; port="${2:-4517}"
mkdir -p "$out"
out=$(cd "$out" && pwd) # agent-browser resolves paths from its own folder
export AGENT_BROWSER_SESSION_NAME=concept-cards-render
ab() { agent-browser "$@" 2>&1 | grep -v -E "restore|behind the current|✓ Done"; }
ab close >/dev/null # errors pile up per session; start clean so old ones are not counted
ab set media dark >/dev/null
ids=$(curl -s "http://127.0.0.1:$port/api/state" | python3 -c 'import json,sys;print(" ".join(c["id"] for c in json.load(sys.stdin)["cards"]))')
for w in ${WIDTHS:-162 440 900}; do
  ab set viewport "$w" 900 >/dev/null
  for id in $ids; do
    ab open "http://127.0.0.1:$port/?r=$$-$w#/card/$id/all" >/dev/null
    sleep 1.2
    sw=$(ab eval "document.documentElement.scrollWidth")
    errs=$(ab errors | grep -c . )
    flag=""; [ "$sw" -gt "$w" ] && flag=" OVERFLOW"; [ "$errs" -gt 0 ] && flag="$flag ERRORS=$errs"
    echo "$w $id$flag"
    ab screenshot --full "$out/$id-$w.png" >/dev/null
  done
done
ab close >/dev/null

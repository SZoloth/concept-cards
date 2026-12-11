#!/bin/sh
# Builds worst-case tutoring sessions (widest labels, huge axis values, money bands) for evals/render.sh.
# usage: evals/stress.sh <data-dir>   then: CONCEPT_CARDS_DIR=<data-dir> CONCEPT_CARDS_PORT=4602 cards serve; evals/render.sh <out> 4602
set -e
export CONCEPT_CARDS_DIR="${1:?data dir}"
cards="$(dirname "$0")/../bin/cards"
mk() {
  "$cards" tutor start "{\"topic\":\"$1\",\"skills\":[{\"id\":\"a\",\"label\":\"A\"}]}" >/dev/null
  "$cards" tutor ask --topic "$1" --wait 0 "$2" >/dev/null 2>&1 || [ $? -eq 75 ] # 75: asked, nobody answered
}
mk "Plot huge" '{"kind":"text","question":"q","show":{"type":"Plot","props":{"title":"Huge axis","x":{"label":"Requests per second at peak","min":99999999,"max":100000000,"format":"int"},"lines":[{"label":"Cost","expr":"x/1000","accent":true}],"model":{"label":"Belief","expr":"x/900"}}}}'
mk "Plot one huge end" '{"kind":"text","question":"q","show":{"type":"Plot","props":{"title":"One end too wide for the pane","x":{"label":"Bytes","min":0,"max":1000000000000000000000,"format":"int"},"lines":[{"label":"Cost","expr":"x/1000","accent":true}]}}}'
mk "Flow wide" '{"kind":"text","question":"q","show":{"type":"Flow","props":{"title":"Wide labels","focus":"d","values":false,"nodes":[{"id":"a","label":"WWWWWWWWWWWWWW","note":"MMMMMMMMMMMMMMMMMM"},{"id":"b","label":"MAX WIDTH NODE"},{"id":"c","label":"WWWWWWWWWWWWWW"},{"id":"d","label":"MMMMMMMMMMMMMM"},{"id":"e","label":"SIDE"},{"id":"f","label":"OTHER"}],"edges":[{"from":"a","to":"b","value":1,"label":"MAX WIDTH WWWWWWWW"},{"from":"b","to":"c","value":1,"label":"MAX WIDTH MMMMMMMM"},{"from":"c","to":"d","value":1,"label":"MAX WIDTH"},{"from":"a","to":"e","value":1,"label":"WWWWWWWWWWWWWWWWWW"},{"from":"e","to":"d","value":1,"label":"MMMMMMMMMMMMMMMMMM"},{"from":"a","to":"d","value":1,"label":"SKIPS TWO COLUMNS!"},{"from":"f","to":"c","value":1,"label":"FAN IN WWWWWWWWWWW"}],"model":{"note":"MMMMMMMMMMMMMMMMMM","edges":[{"from":"a","to":"d","label":"WWWWWWWWWWWWWWWWWW"},{"from":"b","to":"d","label":"MMMMMMMMMMMMMMMMMM"}]}}}}'
mk "Flow values" '{"kind":"text","question":"q","show":{"type":"Flow","props":{"title":"Values","format":"money","nodes":[{"id":"a","label":"Company"},{"id":"b","label":"PEO"},{"id":"c","label":"IRS"},{"id":"d","label":"Insurer"},{"id":"e","label":"Employee"}],"edges":[{"from":"a","to":"b","value":99999999,"label":"funds it all wwww"},{"from":"b","to":"c","value":4590,"label":"employer tax WWWW"},{"from":"b","to":"d","value":10000,"label":"health premium WW"},{"from":"b","to":"e","value":60000,"label":"wages wwwwwwwwwww"}]}}}'
"$cards" tutor state

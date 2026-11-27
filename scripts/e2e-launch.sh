#!/usr/bin/env bash
# End-to-end check of launching a new campaign (sandbox mode):
#   brief -> AI drafts -> guardrails -> create paused campaign/ad set/creative/ad
#   -> ask to turn on -> approve -> campaign is live.
# Usage: WEB=http://localhost:3000 scripts/e2e-launch.sh
set -euo pipefail

WEB="${WEB:-http://localhost:3000}"
OUT="$(mktemp -d)"

post() {
  curl -sS -X POST "$WEB$1" -H "content-type: application/json" -H "origin: $WEB" -d "$2"
}

PAGE="$(curl -sS "$WEB/api/pages" | python3 -c 'import json,sys; p=json.load(sys.stdin)["pages"][0]; print(p["id"] + "|" + p["name"])')"
PAGE_ID="${PAGE%%|*}"
PAGE_NAME="${PAGE#*|}"
echo "== page: $PAGE_NAME ($PAGE_ID)"

BRIEF=$(cat <<JSON
{"product":"Cold Brew Concentrate","url":"https://example.com/cold-brew","about":"Small-batch cold brew concentrate. Mix with water or milk for cafe-style iced coffee at home in 10 seconds.","objective":"OUTCOME_TRAFFIC","daily_budget":40,"countries":["US","CA"],"age_min":21,"age_max":45,"image_url":"","page_id":"$PAGE_ID","page_name":"$PAGE_NAME"}
JSON
)

echo "== AI drafts"
post /api/launch/draft "{\"brief\":$BRIEF}" > "$OUT/drafts.json"
python3 - "$OUT/drafts.json" <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))
if "error" in r: print("ERROR", r["error"]); sys.exit(1)
print(f"model={r['model']} note={r.get('note')}")
for d in r["drafts"]:
    print(f"  [{d['call_to_action']}] {d['headline']} | {d['primary_text']}")
PY
DRAFT="$(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1]))["drafts"][0]))' "$OUT/drafts.json")"

echo "== create (guardrails decide)"
post /api/launch "{\"brief\":$BRIEF,\"draft\":$DRAFT}" > "$OUT/launch.json"
python3 - "$OUT/launch.json" <<'PY'
import json, sys
l = json.load(open(sys.argv[1]))
if "error" in l: print("ERROR", l["error"]); sys.exit(1)
print(f"status={l['status']} reasons={[r['code'] for r in l['reasons']]}")
for s in l["steps"]:
    print(f"  {s['label']:<9} {'ok ' + s['id'] if s['ok'] else 'FAILED ' + s.get('error', '')}")
PY
LAUNCH_ID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["id"])' "$OUT/launch.json")"

echo "== turn on"
post "/api/launch/$LAUNCH_ID/activate" '{}' > "$OUT/act.json"
python3 -c 'import json,sys; l=json.load(open(sys.argv[1])); print("status=" + l.get("status", l.get("error", "?")), [r["code"] for r in l.get("reasons", [])])' "$OUT/act.json"
APPROVAL="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("approval_id") or "")' "$OUT/act.json")"

if [ -n "$APPROVAL" ]; then
  echo "== approve #$APPROVAL"
  post "/api/approvals/$APPROVAL" '{"action":"approve"}' | python3 -c 'import json,sys; r=json.load(sys.stdin); print("  ", r.get("detail") or r.get("error"))'
fi

echo "== result"
curl -sS "$WEB/api/state" > "$OUT/state.json"
python3 - "$OUT/state.json" <<'PY'
import json, sys
s = json.load(open(sys.argv[1]))
l = s["launches"][0]
print(f"launch {l['brief']['product']}: {l['status']}")
for e in s["entities"]:
    if e["id"] == l.get("adset_id"):
        print(f"ad set {e['name']}: {e['status']}, ${e['daily_budget']}/day, learning={e['in_learning']}")
PY

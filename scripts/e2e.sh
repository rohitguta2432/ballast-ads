#!/usr/bin/env bash
# End-to-end check against running servers (sandbox mode):
#   AI run -> approve one held change -> inject a spend spike -> AI run again.
# Usage: WEB=http://localhost:3000 ENGINE=http://127.0.0.1:8787 BALLAST_ENGINE_TOKEN=... scripts/e2e.sh
set -euo pipefail

WEB="${WEB:-http://localhost:3000}"
ENGINE="${ENGINE:-http://127.0.0.1:8787}"
TOKEN="${BALLAST_ENGINE_TOKEN:-}"
ACCOUNT="act_sandbox_1001"
OUT="$(mktemp -d)"

post() {
  curl -sS -X POST "$WEB$1" -H "content-type: application/json" -H "origin: $WEB" -d "$2"
}

engine_get() {
  if [ -n "$TOKEN" ]; then
    curl -sS -H "authorization: Bearer $TOKEN" "$ENGINE$1"
  else
    curl -sS "$ENGINE$1"
  fi
}

show_run() {
  python3 - "$1" <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))
if "error" in r:
    print("ERROR", r["error"]); sys.exit(1)
secs = round((r["finished_at"] - r["started_at"]) / 1000)
print(f"planner={r['planner']} model={r['model']} took={secs}s fallback={r.get('fallback_reason')}")
for s in r["steps"]:
    change = s.get("new_budget") if s.get("new_budget") is not None else s.get("new_status")
    ran = "RAN " if s["executed"] else "    "
    reasons = [x["code"] for x in s["reasons"]]
    print(f"  {s['verdict']:<15} {ran} {s['kind']:<11} {s.get('current_budget')} -> {change} | {s['entity_name'][:34]} | {reasons}")
PY
}

echo "== run 1"
post /api/run '{}' > "$OUT/r1.json"
show_run "$OUT/r1.json"

ID="$(engine_get "/v1/approvals?account_id=$ACCOUNT" | python3 -c 'import json,sys; a=json.load(sys.stdin)["approvals"]; print(a[-1]["id"] if a else "")')"
if [ -n "$ID" ]; then
  echo "== approve #$ID"
  post "/api/approvals/$ID" '{"action":"approve"}' | python3 -c 'import json,sys; r=json.load(sys.stdin); print("  ", r.get("detail") or r.get("error"))'
fi

echo "== spend spike"
post /api/simulate '{"hours":1,"spike":true}'
echo

echo "== run 2"
post /api/run '{}' > "$OUT/r2.json"
show_run "$OUT/r2.json"

echo "== audit chain"
engine_get /v1/audit/verify
echo

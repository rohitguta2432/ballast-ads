# Ballast

**Run Meta ads with AI, through Meta's Ads MCP server, without handing the AI your budget.** Ballast is a self-hosted, open-source app: connect your own Meta ad account, launch new campaigns with AI-written ads, and let an AI autopilot manage budgets. Every change passes a Rust guardrail engine that decides what runs now, what waits for your OK, and what is blocked, and every decision lands in a hash-chained audit log.

![Ballast dashboard](docs/dashboard.png)

**What you can do with it**

1. **Connect your ad account** (Account tab): paste a Meta access token, pick the ad account, set your CPA and ROAS targets. The token stays on your machine.
2. **Launch ads** (Launch ads tab): describe your product, get three AI-written ad variants with a live feed preview, edit, and create the campaign, ad set, creative and ad on Meta, all **paused**. Turning the campaign on is a separate step that passes your guardrails (by default, your approval).
3. **Run the autopilot** (Autopilot tab): the AI reviews every ad set's spend, CPA and ROAS and proposes budget changes and pauses; the guardrails run, hold or block each one.

![Launch ads](docs/launch.png)

**How it stays safe**

- **AI proposes, never executes.** The model gets exactly one tool, `propose_change`. It never holds Meta's write tools; Ballast does.
- **Guardrails you can read.** Daily spend cap, per-ad-set cap, max budget step, auto-approve step, learning-phase lock, edit cooldown, activation review, and three modes (Observe, Assist, Autopilot).
- **Humans approve the big moves.** Anything above your auto limits lands in an approval inbox, re-checked against hard limits before it runs.
- **Tamper-evident audit.** Each entry stores the SHA-256 of the one before it. Edit or delete a line and verification fails at that entry.
- **Fast.** 53–60M signals/s and 6.2–6.5M guardrail decisions/s over HTTP on one laptop (numbers below), so one engine can sit in front of many accounts and agents.
- **Runs on a local model.** Works with Ollama (default `qwen3.5:9b`), Vercel AI Gateway, or a deterministic rules planner when no model is available.

## Why

Meta opened its Ads MCP server (`mcp.facebook.com/ads`) to AI agents in 2026: create, edit and activate campaigns from Claude, ChatGPT or your own app. The server creates entities paused and has per-account rules in limited availability, but agents still:

- reset Meta's learning phase with eager budget edits,
- push spend past what the business meant to risk,
- act on numbers that look anomalous or are simply wrong,
- leave no record a team or client can audit.

Ballast is the layer between the agent and the account that handles those.

## How it works

```
             ┌──────────────────────────────── web (Next.js) ───────────────────────────────┐
  snapshot   │                                                                               │
  ─────────▶ │  AI planner (AI SDK)  ── propose_change ──▶  guardrail check ──┬─ allow ──▶ Meta client ──▶ Meta Ads MCP
             │  Ollama / AI Gateway /                          (engine)       ├─ needs OK ─▶ approval inbox ─▶ you
             │  rules fallback                                                └─ deny ────▶ reason shown to the AI
             └───────────────────────────────────────────────────────────────────────────────┘
                                                   │
                       ┌───────────────────────── engine (Rust, axum) ─────────────────────────┐
                       │ policy core · sharded signal store + EWMA spend-spike detection ·      │
                       │ reservations · approvals · SHA-256 hash-chained audit log (JSONL)      │
                       └────────────────────────────────────────────────────────────────────────┘
```

1. The dashboard streams performance signals (spend, impressions, clicks, conversions, budgets, learning state) into the engine.
2. On **Run autopilot**, the planner reads a snapshot and calls `propose_change` for each change it wants.
3. The engine judges each proposal against the account's guardrails and returns `allow`, `needs_approval` or `deny` with plain-language reasons. The AI sees the verdict and can propose a smaller step if blocked.
4. Only `allow` reaches Meta. The engine reserves the new budget and edit time at decision time, so parallel proposals can't jointly break the cap, and rolls the reservation back if the Meta write fails.
5. Approvals and every outcome are appended to the audit log. On restart the engine replays that log, so guardrails and cooldowns survive.

## Guardrail rules

| Code | Effect | When |
|---|---|---|
| `action_not_allowed` | block | The action type is switched off for the account |
| `budget_step_too_large` | block | Budget change is bigger than the max step (default ±30%) |
| `entity_budget_cap` | block | New budget is above the per-ad-set cap |
| `account_daily_cap` | block | Total daily budget (paused ad sets included) would pass the cap |
| `invalid_proposal` | block | Missing or negative values |
| `audit_unavailable` | block | The audit log can't be written; nothing runs without a record |
| `budget_step_review` | needs OK | Change is above the auto-approve step (default ±15%) |
| `learning_phase` | needs OK | Ad set is still in Meta's learning phase |
| `edit_cooldown` | needs OK | Edited within the cooldown window (default 24 h) |
| `activation_review` | needs OK | Turning spend on, unless allowed |
| `anomaly_hold` | needs OK | Budget increase while spend is spiking |
| `observe_mode` / `assist_mode` | needs OK | Mode keeps the change for a human |

Pausing is always allowed in Assist and Autopilot. Accounts nobody configured fail closed in **Observe** mode. The engine only trusts its own view of the current budget: a stale or forged `current_budget` from the caller is ignored, and a budget for an ad set the engine has never seen always needs review.

## Benchmarks

Apple M5 Pro (15 cores), Rust 1.95, release build with LTO, macOS. The load generator runs on the same machine over loopback, so these numbers include its CPU cost.

| Workload | Result | Command |
|---|---|---|
| HTTP signal ingest, 32 connections, 10,000 signals per request | **53–60M signals/s**, p50 5–6 ms, p99 9–11 ms per request | `cargo run --release --bin loadgen -- --target signals` |
| HTTP guardrail decisions, 32 connections, 5,000 per request | **6.2–6.5M decisions/s**, p99 40 ms per request | `cargo run --release --bin loadgen -- --target decide --batch 5000` |
| Decision core in-process, 1 thread / 15 threads | 506–569M/s / 6.6–7.2B/s | `cargo run --release --bin bench` |
| Ingest in-process incl. JSON parsing, 1 thread / 15 threads | 6.8–7.2M/s / 70–73M/s | `cargo run --release --bin bench` |

Ranges are from three runs with the dashboard and other apps running. The target was 2M/s; HTTP ingest clears it 26–30×. Throughput comes from batching (one shard lock per batch), 256 lock-sharded maps with pre-hashed keys, zero-copy JSON (`serde` borrowed strings), mimalloc, and a decision core that is pure arithmetic on a compiled policy. Recorded decisions (the ones that reach Meta) are serialized per engine and `fsync`ed to the audit log, so they are far slower by design; real Meta API rate limits are lower still.

## Quick start

Requirements: Rust (stable), Node.js 22+, pnpm. Optional: [Ollama](https://ollama.com) with a tool-calling model.

```bash
# 1. Guardrail engine
cd engine
cargo run --release            # http://127.0.0.1:8787, audit log in engine/data/audit.jsonl

# 2. Dashboard (new terminal)
cd web
cp .env.example .env.local
pnpm install
pnpm dev                       # http://localhost:3000

# 3. Optional: local AI planner
ollama pull qwen3.5:9b
```

Open http://localhost:3000. You start on a **sandbox account** (a simulated coffee brand with 8 ad sets) that speaks the same Meta Ads MCP tools as the real server, so every feature works before you connect anything:

- **Launch ads:** fill in a brief, press **Write my ad with AI**, pick a draft, **Create paused campaign**, then **Turn on** and approve.
- **Autopilot:** press **Run autopilot**, approve or reject what waits for you, press **Spend spike** to watch anomaly detection pause a runaway ad set, and tune the guardrails on the right.

When you're ready, open the **Account** tab and connect your own ad account (next section).

End-to-end checks against running servers:

```bash
WEB=http://localhost:3000 scripts/e2e.sh          # autopilot: AI run, approval, spend spike
WEB=http://localhost:3000 scripts/e2e-launch.sh   # launch: AI drafts, create paused, turn on, approve
```

### Configuration

| Variable | Where | Default | Purpose |
|---|---|---|---|
| `PORT`, `HOST` | engine | `8787`, `127.0.0.1` | Listen address |
| `BALLAST_AUDIT_PATH` | engine | `data/audit.jsonl` | Audit log file (`memory` for none) |
| `BALLAST_ENGINE_TOKEN` | engine + web | unset | Require `Authorization: Bearer` on every `/v1` route. Set it whenever the engine is reachable beyond localhost |
| `ENGINE_URL` | web | `http://127.0.0.1:8787` | Where the dashboard finds the engine |
| `BALLAST_ALLOWED_HOSTS` | engine + web | localhost only | Comma-separated hosts each server answers to (blocks DNS rebinding). The engine also refuses any request carrying a browser `Origin` header |
| `BALLAST_TRUST_PROXY=1` | web | unset | Trust `x-forwarded-host` behind your own reverse proxy |
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | web | `http://127.0.0.1:11434`, `qwen3.5:9b` | Local planner |
| `AI_GATEWAY_API_KEY`, `BALLAST_MODEL` | web | unset, `anthropic/claude-sonnet-5-5` | Use Vercel AI Gateway instead |
| `BALLAST_PLANNER=rules` | web | unset | Force the deterministic planner |
| `META_ACCESS_TOKEN`, `META_AD_ACCOUNT_ID` | web | unset | Connect a live account from env instead of the Account page (takes priority) |
| `BALLAST_DATA_DIR` | web | `web/.ballast` | Where the saved connection and launches live |
| `BALLAST_MODE=sandbox` | web | unset | Force the sandbox even when a connection exists |

## Connect your own Meta ad account

![Account page](docs/account.png)

1. **Create a Meta app** at [developers.facebook.com/apps](https://developers.facebook.com/apps) and add the use case **Create and manage ads with ads MCP server**. Agencies managing other businesses' accounts also need Advanced Access on `ads_mcp_management` (app review).
2. **Generate a token** in the [Graph API Explorer](https://developers.facebook.com/tools/explorer) with `ads_mcp_management`, `ads_management`, `ads_read`, `pages_show_list` and `business_management`. For a long-lived token use a system user with the Employee role.
3. **Open the Account tab**, paste the token, press **Check token** (Ballast asks Meta's Ads MCP server which ad accounts it can see), pick one, set your targets, and **Save and switch to live**.

The token is written to `web/.ballast/connection.json` with owner-only permissions (git-ignored), sent only to `mcp.facebook.com/ads`, and never to the AI model. **Disconnect** deletes it. Servers and CI can use `META_ACCESS_TOKEN` and `META_AD_ACCOUNT_ID` instead.

**What's verified against Meta, and what isn't.** The MCP connection itself is verified: Ballast reaches `mcp.facebook.com/ads`, and Meta's 401 for a bad token surfaces as a clear error. The tool calls (`ads_get_ad_accounts`, `ads_get_ad_entities`, `ads_create_campaign`, `ads_create_ad_set`, `ads_create_creative`, `ads_create_ad`, `ads_update_entity`, `ads_activate_entity`) use Marketing API field names (budgets in minor units, `PAUSED`/`ACTIVE`, `object_story_spec`, `targeting.geo_locations`), and the sandbox validates them the same way. They have **not yet been run against a real ad account**, because Meta rolls tools and argument shapes out per account. Run `pnpm meta:tools` to print your account's schemas, start the autopilot in **Observe** mode, launch one small campaign, and read the audit log before trusting it with more. Reports and fixes from real accounts are very welcome.

## Engine API

| Method | Path | |
|---|---|---|
| `POST` | `/v1/signals` | `{ "signals": [ { account_id, entity_id, spend, impressions, clicks, conversions, daily_budget?, in_learning? } ] }` |
| `POST` | `/v1/decide` | `{ "proposals": [...], "record": bool, "actor": "..." }` → verdicts with reasons |
| `POST` | `/v1/executed` | Report a Meta write result (commits or rolls back the reservation) |
| `GET/PUT` | `/v1/policies/{account_id}` | Read or replace guardrails |
| `GET` | `/v1/approvals?account_id=` | Pending approvals |
| `POST` | `/v1/approvals/{id}/approve` · `/reject` | Resolve |
| `GET` | `/v1/audit?account_id=&limit=` · `/v1/audit/verify` | Audit entries · chain verification |
| `GET` | `/v1/entities?account_id=` · `/v1/stats` · `/v1/reasons` | State, throughput, reason catalog |

## Project layout

```
engine/   Rust guardrail engine (axum, tokio, rayon, parking_lot, sha2)
  src/policy.rs     decision core
  src/store.rs      sharded signal store, anomaly detection
  src/audit.rs      hash-chained audit log
  src/engine.rs     reservations, approvals, replay
  src/bin/bench.rs  in-process benchmark
  src/bin/loadgen.rs HTTP load generator
  tests/            20 integration tests
web/      Next.js 16 dashboard + AI planner (AI SDK 7, @ai-sdk/mcp)
  src/app/launch/   Launch ads page        src/app/account/  connect your account
  src/lib/launch.ts AI ad drafts, paused create, guarded go-live
  src/lib/agent/    autopilot planner, rules fallback
  src/lib/meta/     sandbox account and live Meta Ads MCP client (same tools)
  src/app/promo/    the 15-second promo scene (pnpm video renders it to MP4)
scripts/e2e.sh, e2e-launch.sh   end-to-end scenarios
```

## Limitations

- Single engine node; state is in memory, rebuilt from the audit log on restart. Pending approvals are not persisted yet (a launch waiting on a lost approval falls back so you can ask again).
- Tool calls are unverified against a real ad account (see "Connect your own Meta ad account").
- Meta's Ads MCP server has no image upload tool yet; ads use a public image URL.
- One ad account per install; launches support Traffic, Sales (with a Pixel) and Awareness objectives.
- The anomaly model watches spend per signal interval; it does not yet model conversions or day-parting.
- The dashboard has no login. Run it on localhost or behind your own auth.

## License

MIT. Built by [Rohit Raj](https://rohitraj.tech).

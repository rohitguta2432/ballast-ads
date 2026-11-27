# Ballast

**Guardrails for AI-run Meta ads.** Your AI proposes changes through Meta's Ads MCP server. A Rust guardrail engine decides what runs now, what waits for your OK, and what is blocked. Every decision is written to a hash-chained audit log.

![Ballast dashboard](docs/dashboard.png)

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

Open http://localhost:3000. You start on a **sandbox account** (a simulated coffee brand with 8 ad sets). Press **Run autopilot**, approve or reject what waits for you, press **Spend spike** to watch anomaly detection pause a runaway ad set, and tune the guardrails on the right.

End-to-end check against running servers:

```bash
WEB=http://localhost:3000 scripts/e2e.sh
```

### Configuration

| Variable | Where | Default | Purpose |
|---|---|---|---|
| `PORT`, `HOST` | engine | `8787`, `127.0.0.1` | Listen address |
| `BALLAST_AUDIT_PATH` | engine | `data/audit.jsonl` | Audit log file (`memory` for none) |
| `BALLAST_ENGINE_TOKEN` | engine + web | unset | Require `Authorization: Bearer` on every `/v1` route. Set it whenever the engine is reachable beyond localhost |
| `ENGINE_URL` | web | `http://127.0.0.1:8787` | Where the dashboard finds the engine |
| `BALLAST_ALLOWED_HOSTS` | web | localhost only | Comma-separated hosts the dashboard answers to (blocks DNS rebinding) |
| `BALLAST_TRUST_PROXY=1` | web | unset | Trust `x-forwarded-host` behind your own reverse proxy |
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | web | `http://127.0.0.1:11434`, `qwen3.5:9b` | Local planner |
| `AI_GATEWAY_API_KEY`, `BALLAST_MODEL` | web | unset, `anthropic/claude-sonnet-5-5` | Use Vercel AI Gateway instead |
| `BALLAST_PLANNER=rules` | web | unset | Force the deterministic planner |
| `META_ACCESS_TOKEN`, `META_AD_ACCOUNT_ID` | web | unset | Switch from sandbox to a live account |

## Live Meta accounts (experimental)

1. Create a Meta app, add the use case **Create and manage ads with ads MCP server**, and get a token with `ads_mcp_management` plus `ads_read`/`ads_management`. Agencies managing other businesses need Advanced Access via app review.
2. Set `META_ACCESS_TOKEN` and `META_AD_ACCOUNT_ID` in `web/.env.local`.
3. Run `pnpm meta:tools` to print the tool schemas your account actually has. Meta rolls tools out gradually; if `ads_get_ad_entities` takes different arguments, set `META_ENTITIES_ARGS`.

The live client maps `ads_get_ad_entities`, `ads_update_entity` and `ads_activate_entity` from Meta's documentation. It has **not yet been run against a real ad account**. Start in Observe mode, read the audit log, and only then move to Assist or Autopilot.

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
  src/lib/agent/    planner, rules fallback
  src/lib/meta/     sandbox account, live Meta Ads MCP client
  src/app/promo/    the 15-second promo scene (pnpm video renders it to MP4)
scripts/e2e.sh    end-to-end scenario
```

## Limitations

- Single engine node; state is in memory, rebuilt from the audit log on restart. Pending approvals are not persisted yet.
- The live Meta client's argument mapping is unverified against a real account (see above).
- The anomaly model watches spend per signal interval; it does not yet model conversions or day-parting.
- The dashboard has no login. Run it on localhost or behind your own auth.

## License

MIT. Built by [Rohit Raj](https://rohitraj.tech).

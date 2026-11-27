//! The engine ties the decision core, state, approvals and audit log together.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::time::Instant;

use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::approvals::{Approval, Approvals};
use crate::audit::{AuditLog, NewEntry};
use crate::model::{ActionKind, EntityStatus, Policy, ProposalIn, ReasonOut, Rules, Verdict};
use crate::policy::{decide, reason, reasons_out, verdict_for};
use crate::store::Store;

#[derive(Default)]
pub struct Stats {
    pub signals: AtomicU64,
    pub decisions: AtomicU64,
    pub signals_rate: AtomicU64,
    pub decisions_rate: AtomicU64,
    pub peak_signals_rate: AtomicU64,
    pub peak_decisions_rate: AtomicU64,
}

#[derive(Debug, Serialize)]
pub struct StatsOut {
    pub uptime_secs: u64,
    pub signals_total: u64,
    pub decisions_total: u64,
    pub signals_per_sec: u64,
    pub decisions_per_sec: u64,
    pub peak_signals_per_sec: u64,
    pub peak_decisions_per_sec: u64,
    pub entities: usize,
    pub pending_approvals: usize,
    pub audit_entries: usize,
}

#[derive(Debug, Serialize)]
pub struct DecisionOut<'a> {
    pub index: usize,
    pub account_id: &'a str,
    pub entity_id: &'a str,
    pub kind: ActionKind,
    pub verdict: Verdict,
    pub reasons: Vec<ReasonOut>,
    pub proposal_id: Option<u64>,
    pub approval_id: Option<u64>,
}

#[derive(Debug, Deserialize)]
pub struct ExecutedIn {
    #[serde(default)]
    pub proposal_id: Option<u64>,
    pub account_id: String,
    pub entity_id: String,
    pub kind: ActionKind,
    #[serde(default)]
    pub new_budget: Option<f64>,
    #[serde(default)]
    pub new_status: Option<EntityStatus>,
    pub ok: bool,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub actor: Option<String>,
}

/// Budget/edit state applied at decision time for an allowed proposal, so concurrent
/// proposals see it immediately. Rolled back if the Meta write fails.
struct Reservation {
    account_id: String,
    entity_id: String,
    prev_budget: f64,
    prev_last_edit: i64,
}

pub struct Engine {
    pub store: Store,
    pub audit: AuditLog,
    pub approvals: Approvals,
    pub stats: Stats,
    policies: RwLock<HashMap<String, (Policy, Rules)>>,
    reservations: Mutex<HashMap<u64, Reservation>>,
    /// Recorded decisions run one batch at a time so the cap and cooldown checks see every reservation.
    decide_lock: Mutex<()>,
    next_id: AtomicU64,
    started: Instant,
}

fn is_significant(kind: ActionKind) -> bool {
    matches!(kind, ActionKind::SetBudget | ActionKind::EditTargeting | ActionKind::EditCreative)
}

impl Engine {
    pub fn new(audit: AuditLog) -> Self {
        let start_id = audit.len() as u64 + 1;
        let engine = Engine {
            store: Store::new(),
            audit,
            approvals: Approvals::default(),
            stats: Stats::default(),
            policies: RwLock::new(HashMap::new()),
            reservations: Mutex::new(HashMap::new()),
            decide_lock: Mutex::new(()),
            next_id: AtomicU64::new(start_id),
            started: Instant::now(),
        };
        engine.replay();
        engine
    }

    /// Rebuild guardrails, budgets and edit times from the audit log, so a restart never
    /// falls back to defaults or forgets a cooldown.
    fn replay(&self) {
        let mut policies = self.policies.write();
        for e in self.audit.entries() {
            match e.kind.as_str() {
                "policy_updated" => {
                    if let Ok(p) = serde_json::from_value::<Policy>(e.data.clone()) {
                        let rules = p.compile();
                        policies.insert(e.account_id.clone(), (p, rules));
                    }
                }
                "executed" => {
                    let kind = e.data.get("kind").and_then(|k| serde_json::from_value::<ActionKind>(k.clone()).ok());
                    let budget = e.data.get("new_budget").and_then(|v| v.as_f64());
                    let edited = kind.is_some_and(is_significant).then_some(e.ts);
                    self.store.set_entity(&e.account_id, &e.entity_id, budget, edited);
                }
                _ => {}
            }
        }
    }

    pub fn policy_for(&self, account_id: &str) -> Policy {
        self.policies.read().get(account_id).map(|(p, _)| p.clone()).unwrap_or_else(|| Policy::default_for(account_id))
    }

    pub fn rules_for(&self, account_id: &str) -> Rules {
        self.policies
            .read()
            .get(account_id)
            .map(|(_, r)| *r)
            .unwrap_or_else(|| Policy::default_for(account_id).compile())
    }

    pub fn set_policy(&self, account_id: &str, mut policy: Policy, actor: &str, now: i64) -> Result<Policy, String> {
        policy.account_id = account_id.to_string();
        policy.validate()?;
        let rules = policy.compile();
        let _guard = self.decide_lock.lock();
        self.audit.append(
            NewEntry {
                kind: "policy_updated",
                actor,
                account_id,
                entity_id: "",
                summary: format!("Guardrails updated ({:?} mode, cap {:.0}/day)", policy.mode, policy.daily_spend_cap),
                data: serde_json::to_value(&policy).unwrap_or_default(),
            },
            now,
        )?;
        self.policies.write().insert(account_id.to_string(), (policy.clone(), rules));
        Ok(policy)
    }

    /// Decide a batch. With `record`, decisions are audited, allowed changes are reserved in the
    /// store straight away, and held proposals are queued for approval.
    pub fn decide_batch<'a>(&self, proposals: &'a [ProposalIn], record: bool, actor: &str, now: i64) -> Vec<DecisionOut<'a>> {
        let _guard = record.then(|| self.decide_lock.lock());
        let mut out = Vec::with_capacity(proposals.len());
        let mut cached: Option<(&str, Rules, f64)> = None;
        for (index, p) in proposals.iter().enumerate() {
            let (rules, cached_total) = match cached {
                Some((acct, r, t)) if acct == p.account_id => (r, t),
                _ => {
                    let r = self.rules_for(&p.account_id);
                    let t = self.store.account_total(&p.account_id);
                    cached = Some((&p.account_id, r, t));
                    (r, t)
                }
            };
            // Recorded decisions reserve budget as they go, so they must re-read the total;
            // read-only checks can reuse it for the whole batch.
            let total = if record { self.store.account_total(&p.account_id) } else { cached_total };
            let view = self.store.view(&p.account_id, &p.entity_id, now);
            let mut d = decide(&rules, total, &view, &p.core(now));

            let mut proposal_id = None;
            let mut approval_id = None;
            if record {
                let id = self.next_id.fetch_add(1, Relaxed);
                proposal_id = Some(id);
                let name = p.entity_name.as_deref().unwrap_or(&p.entity_id);
                let verb = match d.verdict {
                    Verdict::Allow => "allowed",
                    Verdict::NeedsApproval => "held for your approval",
                    Verdict::Deny => "blocked",
                };
                let cur = if view.known { Some(view.daily_budget) } else { p.current_budget };
                let change = match (p.kind, cur, p.new_budget, p.new_status) {
                    (ActionKind::SetBudget, Some(c), Some(n), _) => format!(" ({c:.0} → {n:.0})"),
                    (ActionKind::SetStatus, _, _, Some(EntityStatus::Paused)) => " (pause)".to_string(),
                    (ActionKind::SetStatus, _, _, Some(EntityStatus::Active)) => " (turn on)".to_string(),
                    _ => String::new(),
                };
                let logged = self.audit.append(
                    NewEntry {
                        kind: "decision",
                        actor,
                        account_id: &p.account_id,
                        entity_id: &p.entity_id,
                        summary: format!("{}{} on {} {}", p.kind.label(), change, name, verb),
                        data: json!({
                            "proposal_id": id,
                            "proposal": p,
                            "verdict": d.verdict,
                            "reasons": reasons_out(d.reasons).iter().map(|r| r.code).collect::<Vec<_>>(),
                        }),
                    },
                    now,
                );
                if let Err(err) = logged {
                    eprintln!("{err}");
                    d.reasons |= reason::AUDIT_UNAVAILABLE;
                    d.verdict = verdict_for(d.reasons);
                }
                match d.verdict {
                    Verdict::Allow => {
                        // New budgets (a budget change, or a new campaign/ad set with a budget) count
                        // against the cap straight away, so the next proposal in line sees them.
                        let budget = matches!(p.kind, ActionKind::SetBudget | ActionKind::Create).then_some(p.new_budget).flatten();
                        let edited = is_significant(p.kind).then_some(now);
                        let (prev_budget, prev_last_edit) = self.store.set_entity(&p.account_id, &p.entity_id, budget, edited);
                        self.reservations.lock().insert(
                            id,
                            Reservation { account_id: p.account_id.clone(), entity_id: p.entity_id.clone(), prev_budget, prev_last_edit },
                        );
                    }
                    Verdict::NeedsApproval => {
                        self.approvals.push(id, p.clone(), reasons_out(d.reasons), now);
                        approval_id = Some(id);
                    }
                    Verdict::Deny => {}
                }
            }

            out.push(DecisionOut {
                index,
                account_id: &p.account_id,
                entity_id: &p.entity_id,
                kind: p.kind,
                verdict: d.verdict,
                reasons: reasons_out(d.reasons),
                proposal_id,
                approval_id,
            });
        }
        self.stats.decisions.fetch_add(proposals.len() as u64, Relaxed);
        out
    }

    pub fn resolve_approval(
        &self,
        id: u64,
        approve: bool,
        actor: &str,
        now: i64,
        account_id: Option<&str>,
    ) -> Result<Option<Approval>, String> {
        let Some(a) = self.approvals.resolve(id, approve, actor, now, account_id) else {
            return Ok(None);
        };
        let name = a.proposal.entity_name.clone().unwrap_or_else(|| a.proposal.entity_id.clone());
        self.audit.append(
            NewEntry {
                kind: if approve { "approval_approved" } else { "approval_rejected" },
                actor,
                account_id: &a.proposal.account_id,
                entity_id: &a.proposal.entity_id,
                summary: format!(
                    "{} {} on {}",
                    if approve { "Approved" } else { "Rejected" },
                    a.proposal.kind.label().to_lowercase(),
                    name
                ),
                data: json!({ "proposal_id": id }),
            },
            now,
        )?;
        Ok(Some(a))
    }

    pub fn record_executed(&self, e: &ExecutedIn, now: i64) -> Result<(), String> {
        let reservation = e.proposal_id.and_then(|id| self.reservations.lock().remove(&id));
        match (e.ok, reservation) {
            // A create was reserved under a placeholder id; move its budget to the real id Meta returned.
            (true, Some(r)) if r.entity_id != e.entity_id => {
                self.store.set_entity(&r.account_id, &r.entity_id, Some(0.0), None);
                self.store.mark_executed(&e.account_id, &e.entity_id, e.new_budget, is_significant(e.kind), now);
            }
            // Confirm the final values (idempotent if the reservation already applied them).
            (true, _) => self.store.mark_executed(&e.account_id, &e.entity_id, e.new_budget, is_significant(e.kind), now),
            // The write failed: give back the budget and cooldown the decision reserved.
            (false, Some(r)) => self.store.restore(&r.account_id, &r.entity_id, r.prev_budget, r.prev_last_edit),
            (false, None) => {}
        }
        let actor = e.actor.as_deref().unwrap_or("agent");
        self.audit.append(
            NewEntry {
                kind: if e.ok { "executed" } else { "execution_failed" },
                actor,
                account_id: &e.account_id,
                entity_id: &e.entity_id,
                summary: match (&e.detail, e.ok) {
                    (Some(d), _) => d.clone(),
                    (None, true) => format!("{} sent to Meta", e.kind.label()),
                    (None, false) => format!("{} failed on Meta", e.kind.label()),
                },
                data: json!({
                    "proposal_id": e.proposal_id,
                    "kind": e.kind,
                    "new_budget": e.new_budget,
                    "new_status": e.new_status,
                }),
            },
            now,
        )?;
        Ok(())
    }

    /// Called once a second by the server to turn counters into rates.
    pub fn sample_rates(&self, last_signals: &mut u64, last_decisions: &mut u64, elapsed_secs: f64) {
        let s = self.stats.signals.load(Relaxed);
        let d = self.stats.decisions.load(Relaxed);
        let sr = ((s - *last_signals) as f64 / elapsed_secs) as u64;
        let dr = ((d - *last_decisions) as f64 / elapsed_secs) as u64;
        *last_signals = s;
        *last_decisions = d;
        self.stats.signals_rate.store(sr, Relaxed);
        self.stats.decisions_rate.store(dr, Relaxed);
        self.stats.peak_signals_rate.fetch_max(sr, Relaxed);
        self.stats.peak_decisions_rate.fetch_max(dr, Relaxed);
    }

    pub fn stats(&self) -> StatsOut {
        StatsOut {
            uptime_secs: self.started.elapsed().as_secs(),
            signals_total: self.stats.signals.load(Relaxed),
            decisions_total: self.stats.decisions.load(Relaxed),
            signals_per_sec: self.stats.signals_rate.load(Relaxed),
            decisions_per_sec: self.stats.decisions_rate.load(Relaxed),
            peak_signals_per_sec: self.stats.peak_signals_rate.load(Relaxed),
            peak_decisions_per_sec: self.stats.peak_decisions_rate.load(Relaxed),
            entities: self.store.entity_count(),
            pending_approvals: self.approvals.pending_count(),
            audit_entries: self.audit.len(),
        }
    }
}

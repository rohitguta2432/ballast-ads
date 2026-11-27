//! The decision core. Pure, branch-light and allocation-free so it can run
//! tens of millions of times per second per core.

use crate::model::{ActionKind, Decision, EntityStatus, EntityView, Mode, ProposalCore, ReasonOut, Rules, Verdict};

pub mod reason {
    pub const ACTION_NOT_ALLOWED: u32 = 1 << 0;
    pub const BUDGET_STEP_TOO_LARGE: u32 = 1 << 1;
    pub const BUDGET_STEP_REVIEW: u32 = 1 << 2;
    pub const ENTITY_BUDGET_CAP: u32 = 1 << 3;
    pub const ACCOUNT_DAILY_CAP: u32 = 1 << 4;
    pub const LEARNING_PHASE: u32 = 1 << 5;
    pub const EDIT_COOLDOWN: u32 = 1 << 6;
    pub const ACTIVATION_REVIEW: u32 = 1 << 7;
    pub const OBSERVE_MODE: u32 = 1 << 8;
    pub const ASSIST_MODE: u32 = 1 << 9;
    pub const ANOMALY_HOLD: u32 = 1 << 10;
    pub const INVALID: u32 = 1 << 11;
    pub const AUDIT_UNAVAILABLE: u32 = 1 << 12;

    /// Any of these blocks the proposal outright.
    pub const DENY_MASK: u32 = ACTION_NOT_ALLOWED | BUDGET_STEP_TOO_LARGE | ENTITY_BUDGET_CAP | ACCOUNT_DAILY_CAP | INVALID | AUDIT_UNAVAILABLE;

    pub const CATALOG: [(u32, &str, &str); 13] = [
        (ACTION_NOT_ALLOWED, "action_not_allowed", "This kind of change is switched off for the account."),
        (BUDGET_STEP_TOO_LARGE, "budget_step_too_large", "Budget change is bigger than the maximum step allowed."),
        (BUDGET_STEP_REVIEW, "budget_step_review", "Budget change is above the auto-approve step, so a human signs off."),
        (ENTITY_BUDGET_CAP, "entity_budget_cap", "New daily budget is above the per-campaign cap."),
        (ACCOUNT_DAILY_CAP, "account_daily_cap", "Account's total daily budget would pass the spend cap."),
        (LEARNING_PHASE, "learning_phase", "Still in Meta's learning phase. Editing now would reset learning."),
        (EDIT_COOLDOWN, "edit_cooldown", "Edited too recently. Waiting avoids resetting learning."),
        (ACTIVATION_REVIEW, "activation_review", "Turning spend on needs a human."),
        (OBSERVE_MODE, "observe_mode", "Account is in observe mode. Nothing runs without a human."),
        (ASSIST_MODE, "assist_mode", "Account is in assist mode. Only pauses run on their own."),
        (ANOMALY_HOLD, "anomaly_hold", "Spend looks anomalous right now, so budget increases wait for a human."),
        (INVALID, "invalid_proposal", "Proposal is missing a value or has a negative one."),
        (AUDIT_UNAVAILABLE, "audit_unavailable", "Audit log could not be written, so nothing runs without a record."),
    ];

    pub fn describe(bits: u32) -> Vec<super::ReasonOut> {
        CATALOG
            .iter()
            .filter(|(bit, _, _)| bits & bit != 0)
            .map(|(_, code, message)| super::ReasonOut { code, message })
            .collect()
    }
}

#[inline(always)]
pub fn verdict_for(bits: u32) -> Verdict {
    if bits & reason::DENY_MASK != 0 {
        Verdict::Deny
    } else if bits != 0 {
        Verdict::NeedsApproval
    } else {
        Verdict::Allow
    }
}

/// Decide one proposal.
///
/// `account_total_budget` is the current sum of daily budgets across the account.
#[inline]
pub fn decide(rules: &Rules, account_total_budget: f64, entity: &EntityView, p: &ProposalCore) -> Decision {
    use reason::*;
    let mut r = 0u32;

    if rules.allowed_mask & p.kind.bit() == 0 {
        r |= ACTION_NOT_ALLOWED;
    }

    let is_pause = p.kind == ActionKind::SetStatus && p.new_status == Some(EntityStatus::Paused);

    match p.kind {
        ActionKind::SetBudget | ActionKind::Create => {
            let new = p.new_budget;
            let is_create = p.kind == ActionKind::Create;
            if is_create && new.is_nan() {
                // Creating without a budget (for example an ad under an ad set) adds no spend.
            } else if !new.is_finite() || new < 0.0 {
                r |= INVALID;
            } else {
                // Only the engine's own view of the budget counts. A caller's value may be stale or
                // forged, so for an entity the engine has never seen the baseline is zero and any
                // budget needs review (and counts fully against the account cap).
                let cur = if is_create || !entity.known { 0.0 } else { entity.daily_budget };
                if !is_create {
                    if cur > 0.0 {
                        let pct = (new - cur).abs() / cur * 100.0;
                        if pct > rules.max_change_pct {
                            r |= BUDGET_STEP_TOO_LARGE;
                        } else if pct > rules.auto_change_pct {
                            r |= BUDGET_STEP_REVIEW;
                        }
                    } else if new > 0.0 {
                        r |= BUDGET_STEP_REVIEW;
                    }
                    if new > cur && entity.anomalous {
                        r |= ANOMALY_HOLD;
                    }
                }
                if new > rules.max_entity_budget {
                    r |= ENTITY_BUDGET_CAP;
                }
                if new > cur && account_total_budget - cur + new > rules.daily_spend_cap {
                    r |= ACCOUNT_DAILY_CAP;
                }
            }
        }
        ActionKind::SetStatus => match p.new_status {
            Some(EntityStatus::Active) if !rules.allow_activation => r |= ACTIVATION_REVIEW,
            Some(_) => {}
            None => r |= INVALID,
        },
        ActionKind::Activate => {
            if !rules.allow_activation {
                r |= ACTIVATION_REVIEW;
            }
        }
        ActionKind::EditTargeting | ActionKind::EditCreative => {}
    }

    // Significant edits reset Meta's learning phase; protect it.
    let significant = matches!(p.kind, ActionKind::SetBudget | ActionKind::EditTargeting | ActionKind::EditCreative);
    if significant {
        if rules.learning_lock && entity.in_learning {
            r |= LEARNING_PHASE;
        }
        if entity.last_edit_ts > 0 && p.now - entity.last_edit_ts < rules.min_secs_between_edits {
            r |= EDIT_COOLDOWN;
        }
    }

    match rules.mode {
        Mode::Observe => r |= OBSERVE_MODE,
        Mode::Assist if !is_pause => r |= ASSIST_MODE,
        _ => {}
    }

    Decision { verdict: verdict_for(r), reasons: r }
}

pub fn reasons_out(bits: u32) -> Vec<ReasonOut> {
    reason::describe(bits)
}

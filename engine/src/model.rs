//! Wire types shared by the HTTP API, the decision core and the benchmarks.

use serde::{Deserialize, Serialize};

/// A change an AI agent wants to make to an ad account.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionKind {
    SetBudget,
    SetStatus,
    EditTargeting,
    EditCreative,
    Create,
    Activate,
}

impl ActionKind {
    pub const ALL: [ActionKind; 6] = [
        ActionKind::SetBudget,
        ActionKind::SetStatus,
        ActionKind::EditTargeting,
        ActionKind::EditCreative,
        ActionKind::Create,
        ActionKind::Activate,
    ];

    #[inline(always)]
    pub fn bit(self) -> u32 {
        1u32 << (self as u32)
    }

    /// Human label used in audit summaries.
    pub fn label(self) -> &'static str {
        match self {
            ActionKind::SetBudget => "Budget change",
            ActionKind::SetStatus => "Status change",
            ActionKind::EditTargeting => "Targeting edit",
            ActionKind::EditCreative => "Creative edit",
            ActionKind::Create => "New entity",
            ActionKind::Activate => "Activation",
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            ActionKind::SetBudget => "set_budget",
            ActionKind::SetStatus => "set_status",
            ActionKind::EditTargeting => "edit_targeting",
            ActionKind::EditCreative => "edit_creative",
            ActionKind::Create => "create",
            ActionKind::Activate => "activate",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntityStatus {
    Active,
    Paused,
}

/// How much freedom the agent has on an account.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// Nothing executes. Every proposal waits for a human.
    Observe,
    /// Pauses execute; every other write waits for a human.
    Assist,
    /// Writes inside the guardrails execute; the rest wait or are blocked.
    Autopilot,
}

/// Per-account guardrails, as stored and edited through the API.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Policy {
    #[serde(default)]
    pub account_id: String,
    pub mode: Mode,
    /// Upper bound for the sum of all daily budgets on the account.
    pub daily_spend_cap: f64,
    /// Budget edits larger than this (percent, either direction) are blocked.
    pub max_budget_change_pct: f64,
    /// Budget edits up to this size (percent) run without review in autopilot.
    pub auto_approve_change_pct: f64,
    /// No single campaign or ad set may have a daily budget above this.
    pub max_entity_daily_budget: f64,
    /// Hold significant edits to entities still in Meta's learning phase.
    pub learning_lock: bool,
    /// Minimum gap between significant edits to the same entity.
    pub min_hours_between_edits: f64,
    /// Allow the agent to turn spend on (activate) without review.
    pub allow_activation: bool,
    pub allowed_actions: Vec<ActionKind>,
}

impl Policy {
    pub fn default_for(account_id: &str) -> Self {
        Policy {
            account_id: account_id.to_string(),
            // Fail closed: an account nobody configured only observes.
            mode: Mode::Observe,
            daily_spend_cap: 2_000.0,
            max_budget_change_pct: 30.0,
            auto_approve_change_pct: 15.0,
            max_entity_daily_budget: 500.0,
            learning_lock: true,
            min_hours_between_edits: 24.0,
            allow_activation: false,
            allowed_actions: vec![
                ActionKind::SetBudget,
                ActionKind::SetStatus,
                ActionKind::EditTargeting,
                ActionKind::EditCreative,
                ActionKind::Create,
                ActionKind::Activate,
            ],
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        let finite_non_negative = |name: &str, v: f64| {
            if v.is_finite() && v >= 0.0 {
                Ok(())
            } else {
                Err(format!("{name} must be a non-negative number"))
            }
        };
        finite_non_negative("daily_spend_cap", self.daily_spend_cap)?;
        finite_non_negative("max_budget_change_pct", self.max_budget_change_pct)?;
        finite_non_negative("auto_approve_change_pct", self.auto_approve_change_pct)?;
        finite_non_negative("max_entity_daily_budget", self.max_entity_daily_budget)?;
        finite_non_negative("min_hours_between_edits", self.min_hours_between_edits)?;
        if self.max_budget_change_pct > 1000.0 || self.auto_approve_change_pct > 1000.0 {
            return Err("budget change percentages must be 1000 or less".into());
        }
        if self.min_hours_between_edits > 24.0 * 365.0 {
            return Err("min_hours_between_edits must be a year or less".into());
        }
        if self.auto_approve_change_pct > self.max_budget_change_pct {
            return Err("auto_approve_change_pct cannot exceed max_budget_change_pct".into());
        }
        Ok(())
    }

    /// Flatten into the copyable form the hot path evaluates.
    pub fn compile(&self) -> Rules {
        Rules {
            mode: self.mode,
            daily_spend_cap: self.daily_spend_cap,
            max_change_pct: self.max_budget_change_pct,
            auto_change_pct: self.auto_approve_change_pct,
            max_entity_budget: self.max_entity_daily_budget,
            learning_lock: self.learning_lock,
            min_secs_between_edits: (self.min_hours_between_edits * 3600.0) as i64,
            allow_activation: self.allow_activation,
            allowed_mask: self.allowed_actions.iter().fold(0, |m, a| m | a.bit()),
        }
    }
}

/// Compiled policy: plain numbers and a bitmask, no allocation.
#[derive(Debug, Clone, Copy)]
pub struct Rules {
    pub mode: Mode,
    pub daily_spend_cap: f64,
    pub max_change_pct: f64,
    pub auto_change_pct: f64,
    pub max_entity_budget: f64,
    pub learning_lock: bool,
    pub min_secs_between_edits: i64,
    pub allow_activation: bool,
    pub allowed_mask: u32,
}

/// What the engine knows about one campaign or ad set when it decides.
#[derive(Debug, Clone, Copy, Default)]
pub struct EntityView {
    /// True when the engine has seen this entity; its own budget then wins over the caller's.
    pub known: bool,
    pub daily_budget: f64,
    pub in_learning: bool,
    /// Unix seconds of the last significant edit, 0 if never edited.
    pub last_edit_ts: i64,
    pub anomalous: bool,
}

/// The numeric part of a proposal. `f64::NAN` means "not given".
#[derive(Debug, Clone, Copy)]
pub struct ProposalCore {
    pub kind: ActionKind,
    pub current_budget: f64,
    pub new_budget: f64,
    pub new_status: Option<EntityStatus>,
    pub now: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Allow,
    NeedsApproval,
    Deny,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Decision {
    pub verdict: Verdict,
    pub reasons: u32,
}

/// Proposal as sent by the agent over HTTP.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProposalIn {
    pub account_id: String,
    pub entity_id: String,
    #[serde(default)]
    pub entity_name: Option<String>,
    pub kind: ActionKind,
    #[serde(default)]
    pub current_budget: Option<f64>,
    #[serde(default)]
    pub new_budget: Option<f64>,
    #[serde(default)]
    pub new_status: Option<EntityStatus>,
    #[serde(default)]
    pub rationale: Option<String>,
    /// Who proposed it, for example "llm:qwen3.5:9b" or "heuristic".
    #[serde(default)]
    pub source: Option<String>,
    /// Opaque data the caller needs to carry out the change later, for example the exact
    /// Meta MCP tool call (`{"tool": "...", "args": {...}}`) to run once a human approves.
    /// The engine stores it with approvals and the audit log but never interprets it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload: Option<serde_json::Value>,
}

impl ProposalIn {
    pub fn core(&self, now: i64) -> ProposalCore {
        ProposalCore {
            kind: self.kind,
            current_budget: self.current_budget.unwrap_or(f64::NAN),
            new_budget: self.new_budget.unwrap_or(f64::NAN),
            new_status: self.new_status,
            now,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReasonOut {
    pub code: &'static str,
    pub message: &'static str,
}

//! Ballast engine: the guardrail layer between an AI ad agent and Meta's Ads MCP server.
//!
//! - [`policy::decide`] judges each proposed change against per-account guardrails.
//! - [`store::Store`] ingests performance signals and flags spend anomalies.
//! - [`audit::AuditLog`] keeps a hash-chained record of every decision.
//! - [`approvals::Approvals`] holds proposals that need a human.

pub mod api;
pub mod approvals;
pub mod audit;
pub mod engine;
pub mod model;
pub mod policy;
pub mod store;

pub fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

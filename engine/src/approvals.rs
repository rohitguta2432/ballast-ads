//! Queue of proposals waiting for a human.

use parking_lot::Mutex;
use serde::Serialize;

use crate::model::{ProposalIn, ReasonOut};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalStatus {
    Pending,
    Approved,
    Rejected,
}

#[derive(Debug, Clone, Serialize)]
pub struct Approval {
    pub id: u64,
    pub created_ts: i64,
    pub proposal: ProposalIn,
    pub reasons: Vec<ReasonOut>,
    pub status: ApprovalStatus,
    pub resolved_by: Option<String>,
    pub resolved_ts: Option<i64>,
}

#[derive(Default)]
pub struct Approvals {
    items: Mutex<Vec<Approval>>,
}

impl Approvals {
    pub fn push(&self, id: u64, proposal: ProposalIn, reasons: Vec<ReasonOut>, now: i64) {
        let mut items = self.items.lock();
        // One open request per entity and action kind: a newer proposal replaces an older pending one.
        items.retain(|a| {
            !(a.status == ApprovalStatus::Pending
                && a.proposal.account_id == proposal.account_id
                && a.proposal.entity_id == proposal.entity_id
                && a.proposal.kind == proposal.kind)
        });
        items.push(Approval {
            id,
            created_ts: now,
            proposal,
            reasons,
            status: ApprovalStatus::Pending,
            resolved_by: None,
            resolved_ts: None,
        });
    }

    pub fn list(&self, account_id: Option<&str>, only_pending: bool) -> Vec<Approval> {
        let items = self.items.lock();
        let mut out: Vec<Approval> = items
            .iter()
            .filter(|a| account_id.is_none_or(|acc| a.proposal.account_id == acc))
            .filter(|a| !only_pending || a.status == ApprovalStatus::Pending)
            .cloned()
            .collect();
        out.sort_by_key(|a| std::cmp::Reverse(a.id));
        out
    }

    /// Resolve a pending approval. Returns None if it doesn't exist or was already resolved.
    /// With `account_id`, only an approval belonging to that account can be resolved.
    pub fn resolve(&self, id: u64, approve: bool, actor: &str, now: i64, account_id: Option<&str>) -> Option<Approval> {
        let mut items = self.items.lock();
        let a = items.iter_mut().find(|a| {
            a.id == id && a.status == ApprovalStatus::Pending && account_id.is_none_or(|acc| a.proposal.account_id == acc)
        })?;
        a.status = if approve { ApprovalStatus::Approved } else { ApprovalStatus::Rejected };
        a.resolved_by = Some(actor.to_string());
        a.resolved_ts = Some(now);
        Some(a.clone())
    }

    pub fn pending_count(&self) -> usize {
        self.items.lock().iter().filter(|a| a.status == ApprovalStatus::Pending).count()
    }
}

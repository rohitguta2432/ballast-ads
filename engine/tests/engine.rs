use ballast_engine::audit::{AuditLog, NewEntry, verify_chain};
use ballast_engine::engine::{Engine, ExecutedIn};
use ballast_engine::model::{ActionKind, EntityStatus, EntityView, Mode, Policy, ProposalCore, ProposalIn, Verdict};
use ballast_engine::policy::{decide, reason};
use ballast_engine::store::{SignalBatch, Store};
use serde_json::json;

const NOW: i64 = 1_800_000_000;

fn budget(cur: f64, new: f64) -> ProposalCore {
    ProposalCore { kind: ActionKind::SetBudget, current_budget: cur, new_budget: new, new_status: None, now: NOW }
}

fn autopilot(account: &str) -> Policy {
    let mut p = Policy::default_for(account);
    p.mode = Mode::Autopilot;
    p
}

fn rules() -> ballast_engine::model::Rules {
    autopilot("act_1").compile()
}

fn proposal(entity: &str, cur: f64, new: f64) -> ProposalIn {
    ProposalIn {
        account_id: "act_1".into(),
        entity_id: entity.into(),
        entity_name: None,
        kind: ActionKind::SetBudget,
        current_budget: Some(cur),
        new_budget: Some(new),
        new_status: None,
        rationale: None,
        source: None,
        payload: None,
    }
}

#[test]
fn small_budget_step_is_allowed_in_autopilot() {
    let d = decide(&rules(), 500.0, &EntityView { known: true, daily_budget: 100.0, ..Default::default() }, &budget(100.0, 110.0));
    assert_eq!(d.verdict, Verdict::Allow);
    assert_eq!(d.reasons, 0);
}

#[test]
fn medium_step_needs_approval_and_large_step_is_blocked() {
    let v = EntityView { known: true, daily_budget: 100.0, ..Default::default() };
    let mid = decide(&rules(), 500.0, &v, &budget(100.0, 125.0));
    assert_eq!(mid.verdict, Verdict::NeedsApproval);
    assert!(mid.reasons & reason::BUDGET_STEP_REVIEW != 0);

    let big = decide(&rules(), 500.0, &v, &budget(100.0, 200.0));
    assert_eq!(big.verdict, Verdict::Deny);
    assert!(big.reasons & reason::BUDGET_STEP_TOO_LARGE != 0);
}

#[test]
fn account_cap_and_entity_cap_block_increases() {
    let v = EntityView { known: true, daily_budget: 400.0, ..Default::default() };
    // 1990 total + 40 increase passes the 2000 cap
    let d = decide(&rules(), 1990.0, &v, &budget(400.0, 440.0));
    assert!(d.reasons & reason::ACCOUNT_DAILY_CAP != 0);
    assert_eq!(d.verdict, Verdict::Deny);

    let e = decide(&rules(), 100.0, &v, &budget(400.0, 520.0));
    assert!(e.reasons & reason::ENTITY_BUDGET_CAP != 0);
}

#[test]
fn decreases_never_hit_the_spend_cap() {
    let v = EntityView { known: true, daily_budget: 400.0, ..Default::default() };
    let d = decide(&rules(), 5000.0, &v, &budget(400.0, 360.0));
    assert_eq!(d.reasons & reason::ACCOUNT_DAILY_CAP, 0);
    assert_eq!(d.verdict, Verdict::Allow);
}

#[test]
fn learning_phase_and_cooldown_hold_significant_edits() {
    let learning = EntityView { known: true, daily_budget: 100.0, in_learning: true, ..Default::default() };
    let d = decide(&rules(), 500.0, &learning, &budget(100.0, 105.0));
    assert_eq!(d.verdict, Verdict::NeedsApproval);
    assert!(d.reasons & reason::LEARNING_PHASE != 0);

    let recent = EntityView { known: true, daily_budget: 100.0, last_edit_ts: NOW - 3600, ..Default::default() };
    let d = decide(&rules(), 500.0, &recent, &budget(100.0, 105.0));
    assert!(d.reasons & reason::EDIT_COOLDOWN != 0);
}

#[test]
fn pausing_is_always_safe_but_activation_needs_review() {
    let learning = EntityView { in_learning: true, last_edit_ts: NOW - 60, ..Default::default() };
    let pause = ProposalCore { kind: ActionKind::SetStatus, current_budget: f64::NAN, new_budget: f64::NAN, new_status: Some(EntityStatus::Paused), now: NOW };
    assert_eq!(decide(&rules(), 0.0, &learning, &pause).verdict, Verdict::Allow);

    let activate = ProposalCore { new_status: Some(EntityStatus::Active), ..pause };
    let d = decide(&rules(), 0.0, &learning, &activate);
    assert_eq!(d.verdict, Verdict::NeedsApproval);
    assert!(d.reasons & reason::ACTIVATION_REVIEW != 0);
}

#[test]
fn modes_change_what_runs_unattended() {
    let mut p = Policy::default_for("act_1");
    p.mode = Mode::Observe;
    let pause = ProposalCore { kind: ActionKind::SetStatus, current_budget: f64::NAN, new_budget: f64::NAN, new_status: Some(EntityStatus::Paused), now: NOW };
    assert_eq!(decide(&p.compile(), 0.0, &EntityView::default(), &pause).verdict, Verdict::NeedsApproval);

    p.mode = Mode::Assist;
    let r = p.compile();
    assert_eq!(decide(&r, 0.0, &EntityView::default(), &pause).verdict, Verdict::Allow);
    let v = EntityView { known: true, daily_budget: 100.0, ..Default::default() };
    assert_eq!(decide(&r, 0.0, &v, &budget(100.0, 105.0)).verdict, Verdict::NeedsApproval);
}

#[test]
fn disallowed_action_and_invalid_values_are_denied() {
    let mut p = Policy::default_for("act_1");
    p.allowed_actions = vec![ActionKind::SetStatus];
    let d = decide(&p.compile(), 0.0, &EntityView { known: true, daily_budget: 100.0, ..Default::default() }, &budget(100.0, 101.0));
    assert!(d.reasons & reason::ACTION_NOT_ALLOWED != 0);
    assert_eq!(d.verdict, Verdict::Deny);

    let d = decide(&rules(), 0.0, &EntityView::default(), &budget(100.0, -5.0));
    assert!(d.reasons & reason::INVALID != 0);
}

#[test]
fn policy_validation_rejects_bad_values() {
    let mut p = Policy::default_for("a");
    p.auto_approve_change_pct = 50.0;
    assert!(p.validate().is_err());
    p.auto_approve_change_pct = 10.0;
    p.daily_spend_cap = f64::NAN;
    assert!(p.validate().is_err());
}

#[test]
fn ingest_tracks_budgets_and_flags_spend_spikes() {
    let store = Store::new();
    let steady: String = format!(
        "{{\"signals\":[{}]}}",
        (0..30)
            .map(|i| format!("{{\"account_id\":\"act_1\",\"entity_id\":\"as_1\",\"ts\":{},\"spend\":{},\"daily_budget\":120,\"in_learning\":false}}", NOW + i, 10.0 + (i % 3) as f64 * 0.2))
            .collect::<Vec<_>>()
            .join(",")
    );
    let batch: SignalBatch<'_> = serde_json::from_str(&steady).unwrap();
    let r = store.ingest(&batch.signals, NOW);
    assert_eq!(r.accepted, 30);
    assert_eq!(r.new_anomalies, 0);
    assert_eq!(store.account_total("act_1"), 120.0);
    assert!(!store.view("act_1", "as_1", NOW + 31).anomalous);

    let spike = r#"{"signals":[{"account_id":"act_1","entity_id":"as_1","ts":1800000040,"spend":80}]}"#;
    let batch: SignalBatch<'_> = serde_json::from_str(spike).unwrap();
    let r = store.ingest(&batch.signals, NOW);
    assert_eq!(r.new_anomalies, 1);
    assert!(store.view("act_1", "as_1", NOW + 41).anomalous);

    // budget change through a signal moves the account total
    let b = r#"{"signals":[{"account_id":"act_1","entity_id":"as_1","spend":10,"daily_budget":150}]}"#;
    let batch: SignalBatch<'_> = serde_json::from_str(b).unwrap();
    store.ingest(&batch.signals, NOW);
    assert_eq!(store.account_total("act_1"), 150.0);
}

#[test]
fn audit_chain_detects_tampering() {
    let log = AuditLog::in_memory();
    for i in 0..5 {
        log.append(
            NewEntry { kind: "decision", actor: "test", account_id: "act_1", entity_id: "as_1", summary: format!("entry {i}"), data: json!({ "i": i }) },
            NOW + i,
        )
        .unwrap();
    }
    assert!(log.verify().ok);

    let mut entries = log.recent(10, None);
    entries.reverse();
    entries[2].summary = "budget raised to 9999".into();
    let report = verify_chain(&entries);
    assert!(!report.ok);
    assert_eq!(report.first_bad_seq, Some(3));
}

#[test]
fn audit_log_persists_and_reloads() {
    let dir = std::env::temp_dir().join(format!("ballast-test-{}", std::process::id()));
    let path = dir.join("audit.jsonl");
    let _ = std::fs::remove_file(&path);
    {
        let log = AuditLog::open(&path).unwrap();
        log.append(NewEntry { kind: "k", actor: "a", account_id: "x", entity_id: "y", summary: "one".into(), data: json!({}) }, NOW).unwrap();
        log.append(NewEntry { kind: "k", actor: "a", account_id: "x", entity_id: "y", summary: "two".into(), data: json!({}) }, NOW).unwrap();
    }
    let log = AuditLog::open(&path).unwrap();
    let r = log.verify();
    assert!(r.ok);
    assert_eq!(r.entries, 2);
    let _ = std::fs::remove_file(&path);
}

#[test]
fn engine_records_decisions_queues_approvals_and_applies_execution() {
    let engine = Engine::new(AuditLog::in_memory());
    engine.set_policy("act_1", autopilot("act_1"), "test", NOW).unwrap();
    engine.store.set_entity("act_1", "as_1", Some(100.0), None);
    engine.store.set_entity("act_1", "as_2", Some(100.0), None);
    let proposals = vec![
        ProposalIn {
            account_id: "act_1".into(),
            entity_id: "as_1".into(),
            entity_name: Some("Prospecting".into()),
            kind: ActionKind::SetBudget,
            current_budget: Some(100.0),
            new_budget: Some(110.0),
            new_status: None,
            rationale: Some("ROAS strong".into()),
            source: Some("test".into()),
            payload: None,
        },
        ProposalIn {
            account_id: "act_1".into(),
            entity_id: "as_2".into(),
            entity_name: None,
            kind: ActionKind::SetBudget,
            current_budget: Some(100.0),
            new_budget: Some(125.0),
            new_status: None,
            rationale: None,
            source: None,
            payload: None,
        },
    ];
    let out = engine.decide_batch(&proposals, true, "test", NOW);
    assert_eq!(out[0].verdict, Verdict::Allow);
    assert_eq!(out[1].verdict, Verdict::NeedsApproval);
    assert_eq!(engine.approvals.pending_count(), 1);
    assert_eq!(engine.audit.len(), 3);

    let approval_id = out[1].approval_id.unwrap();
    let a = engine.resolve_approval(approval_id, true, "rohit", NOW, Some("act_1")).unwrap().unwrap();
    assert_eq!(a.proposal.entity_id, "as_2");
    assert_eq!(engine.approvals.pending_count(), 0);
    assert!(engine.resolve_approval(approval_id, true, "rohit", NOW, Some("act_1")).unwrap().is_none(), "cannot approve twice");

    engine.record_executed(
        &ExecutedIn {
            proposal_id: out[0].proposal_id,
            account_id: "act_1".into(),
            entity_id: "as_1".into(),
            kind: ActionKind::SetBudget,
            new_budget: Some(110.0),
            new_status: None,
            ok: true,
            detail: None,
            actor: None,
        },
        NOW,
    )
    .unwrap();
    // the executed edit starts a cooldown
    let again = engine.decide_batch(&proposals[..1], false, "test", NOW + 60);
    assert_eq!(again[0].verdict, Verdict::NeedsApproval);
    assert!(again[0].reasons.iter().any(|r| r.code == "edit_cooldown"));
    assert!(engine.audit.verify().ok);
}

#[test]
fn unconfigured_accounts_fail_closed() {
    let p = Policy::default_for("new_account");
    assert_eq!(p.mode, Mode::Observe);
    let pause = ProposalCore { kind: ActionKind::SetStatus, current_budget: f64::NAN, new_budget: f64::NAN, new_status: Some(EntityStatus::Paused), now: NOW };
    assert_eq!(decide(&p.compile(), 0.0, &EntityView::default(), &pause).verdict, Verdict::NeedsApproval);
}

#[test]
fn engine_budget_beats_a_stale_caller_budget() {
    // The proposal was made when the budget was 100; it has since dropped to 70.
    let v = EntityView { known: true, daily_budget: 70.0, ..Default::default() };
    let d = decide(&rules(), 500.0, &v, &budget(100.0, 120.0));
    assert_eq!(d.verdict, Verdict::Deny, "120 is +71% on the real budget of 70");
    assert!(d.reasons & reason::BUDGET_STEP_TOO_LARGE != 0);
}

#[test]
fn allowed_changes_are_reserved_so_a_batch_cannot_break_the_cap() {
    let engine = Engine::new(AuditLog::in_memory());
    let mut p = autopilot("act_1");
    p.daily_spend_cap = 900.0;
    engine.set_policy("act_1", p, "test", NOW).unwrap();
    engine.store.set_entity("act_1", "a", Some(400.0), None);
    engine.store.set_entity("act_1", "b", Some(400.0), None);

    // Each +15% fits under the cap alone (860), but not together (920).
    let batch = [proposal("a", 400.0, 460.0), proposal("b", 400.0, 460.0)];
    let out = engine.decide_batch(&batch, true, "test", NOW);
    assert_eq!(out[0].verdict, Verdict::Allow);
    assert_eq!(out[1].verdict, Verdict::Deny);
    assert!(out[1].reasons.iter().any(|r| r.code == "account_daily_cap"));
    assert_eq!(engine.store.account_total("act_1"), 860.0);
}

#[test]
fn failed_meta_write_rolls_back_the_reservation() {
    let engine = Engine::new(AuditLog::in_memory());
    engine.set_policy("act_1", autopilot("act_1"), "test", NOW).unwrap();
    engine.store.set_entity("act_1", "a", Some(100.0), None);
    let batch = [proposal("a", 100.0, 110.0)];
    let out = engine.decide_batch(&batch, true, "test", NOW);
    assert_eq!(out[0].verdict, Verdict::Allow);
    assert_eq!(engine.store.account_total("act_1"), 110.0);

    engine
        .record_executed(
            &ExecutedIn {
                proposal_id: out[0].proposal_id,
                account_id: "act_1".into(),
                entity_id: "a".into(),
                kind: ActionKind::SetBudget,
                new_budget: Some(110.0),
                new_status: None,
                ok: false,
                detail: Some("Meta returned an error".into()),
                actor: None,
            },
            NOW,
        )
        .unwrap();
    assert_eq!(engine.store.account_total("act_1"), 100.0);
    let v = engine.store.view("act_1", "a", NOW + 10);
    assert_eq!(v.daily_budget, 100.0);
    assert_eq!(v.last_edit_ts, 0, "no cooldown for a change that never happened");
}

#[test]
fn restart_restores_guardrails_and_cooldowns_from_the_audit_log() {
    let path = std::env::temp_dir().join(format!("ballast-replay-{}.jsonl", std::process::id()));
    let _ = std::fs::remove_file(&path);
    {
        let engine = Engine::new(AuditLog::open(&path).unwrap());
        let mut p = autopilot("act_1");
        p.daily_spend_cap = 777.0;
        engine.set_policy("act_1", p, "test", NOW).unwrap();
        let batch = [proposal("a", 100.0, 110.0)];
        let out = engine.decide_batch(&batch, true, "test", NOW);
        engine
            .record_executed(
                &ExecutedIn {
                    proposal_id: out[0].proposal_id,
                    account_id: "act_1".into(),
                    entity_id: "a".into(),
                    kind: ActionKind::SetBudget,
                    new_budget: Some(110.0),
                    new_status: None,
                    ok: true,
                    detail: None,
                    actor: None,
                },
                NOW,
            )
            .unwrap();
    }
    let engine = Engine::new(AuditLog::open(&path).unwrap());
    let p = engine.policy_for("act_1");
    assert_eq!(p.mode, Mode::Autopilot);
    assert_eq!(p.daily_spend_cap, 777.0);
    let v = engine.store.view("act_1", "a", NOW + 60);
    assert_eq!(v.daily_budget, 110.0);
    assert_eq!(v.last_edit_ts, NOW, "cooldown survives the restart");
    let _ = std::fs::remove_file(&path);
}

#[test]
fn unknown_entity_budget_needs_review_whatever_the_caller_claims() {
    // Caller claims the budget is already 500, so "500 -> 520" would look like +4%.
    let d = decide(&rules(), 0.0, &EntityView::default(), &budget(500.0, 520.0));
    assert_eq!(d.verdict, Verdict::Deny, "520 is above the 500 per-entity cap");
    let d = decide(&rules(), 0.0, &EntityView::default(), &budget(100.0, 104.0));
    assert_eq!(d.verdict, Verdict::NeedsApproval);
    assert!(d.reasons & reason::BUDGET_STEP_REVIEW != 0);
}

#[test]
fn approvals_are_scoped_to_their_account() {
    let engine = Engine::new(AuditLog::in_memory());
    engine.set_policy("act_1", autopilot("act_1"), "test", NOW).unwrap();
    engine.store.set_entity("act_1", "a", Some(100.0), None);
    let batch = [proposal("a", 100.0, 125.0)];
    let out = engine.decide_batch(&batch, true, "test", NOW);
    let id = out[0].approval_id.unwrap();
    assert!(engine.resolve_approval(id, false, "intruder", NOW, Some("act_other")).unwrap().is_none());
    assert!(engine.resolve_approval(id, false, "owner", NOW, Some("act_1")).unwrap().is_some());
}

#[test]
fn creating_with_a_budget_reserves_it_under_a_placeholder_then_moves_it() {
    let engine = Engine::new(AuditLog::in_memory());
    let mut p = autopilot("act_1");
    p.daily_spend_cap = 300.0;
    engine.set_policy("act_1", p, "test", NOW).unwrap();
    engine.store.set_entity("act_1", "existing", Some(200.0), None);

    let create = |id: &str, budget: f64| ProposalIn {
        account_id: "act_1".into(),
        entity_id: id.into(),
        entity_name: Some("Launch".into()),
        kind: ActionKind::Create,
        current_budget: None,
        new_budget: Some(budget),
        new_status: None,
        rationale: None,
        source: None,
        payload: Some(json!({ "tool": "ads_create_ad_set", "args": { "daily_budget": (budget * 100.0) as i64 } })),
    };
    let batch = [create("new:adset:a", 80.0), create("new:adset:b", 80.0)];
    let out = engine.decide_batch(&batch, true, "test", NOW);
    assert_eq!(out[0].verdict, Verdict::Allow, "200 + 80 fits under 300");
    assert_eq!(out[1].verdict, Verdict::Deny, "the first create's budget is already counted");
    assert_eq!(engine.store.account_total("act_1"), 280.0);

    engine
        .record_executed(
            &ExecutedIn {
                proposal_id: out[0].proposal_id,
                account_id: "act_1".into(),
                entity_id: "120330000001".into(),
                kind: ActionKind::Create,
                new_budget: Some(80.0),
                new_status: None,
                ok: true,
                detail: None,
                actor: None,
            },
            NOW,
        )
        .unwrap();
    assert_eq!(engine.store.account_total("act_1"), 280.0, "budget moved, not doubled");
    assert_eq!(engine.store.view("act_1", "120330000001", NOW).daily_budget, 80.0);
}

#[test]
fn approvals_keep_the_payload_needed_to_execute_later() {
    let engine = Engine::new(AuditLog::in_memory());
    engine.set_policy("act_1", autopilot("act_1"), "test", NOW).unwrap();
    let activate = ProposalIn {
        account_id: "act_1".into(),
        entity_id: "c1".into(),
        entity_name: None,
        kind: ActionKind::Activate,
        current_budget: None,
        new_budget: None,
        new_status: None,
        rationale: None,
        source: None,
        payload: Some(json!({ "tool": "ads_activate_entity", "args": { "entity_id": "c1" } })),
    };
    let batch = [activate];
    let out = engine.decide_batch(&batch, true, "test", NOW);
    assert_eq!(out[0].verdict, Verdict::NeedsApproval);
    let pending = engine.approvals.list(Some("act_1"), true);
    assert_eq!(pending[0].proposal.payload.as_ref().unwrap()["tool"], "ads_activate_entity");
}

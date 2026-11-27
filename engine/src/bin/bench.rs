//! In-process throughput benchmark.
//!
//! cargo run --release --bin bench
//!
//! Measures (1) the guardrail decision core and (2) signal ingestion
//! including JSON parsing, single-threaded and across all cores.

use std::hint::black_box;
use std::time::Instant;

use ballast_engine::model::{ActionKind, EntityStatus, EntityView, Policy, ProposalCore};
use ballast_engine::now_secs;
use ballast_engine::policy::decide;
use ballast_engine::store::{SignalBatch, Store};
use rayon::prelude::*;

#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn fmt_rate(r: f64) -> String {
    if r >= 1e9 {
        format!("{:.2} B/s", r / 1e9)
    } else if r >= 1e6 {
        format!("{:.2} M/s", r / 1e6)
    } else {
        format!("{:.0} K/s", r / 1e3)
    }
}

fn signal_body(batch: usize, entities: usize, offset: usize) -> Vec<u8> {
    let mut s = String::with_capacity(batch * 140);
    s.push_str("{\"signals\":[");
    for i in 0..batch {
        if i > 0 {
            s.push(',');
        }
        let n = (offset + i * 7919) % entities;
        let acct = n % 50;
        let spend = 1.0 + ((n * 31 + i) % 97) as f64 / 10.0;
        s.push_str(&format!(
            "{{\"account_id\":\"act_{acct}\",\"entity_id\":\"{n}\",\"spend\":{spend:.2},\"impressions\":{},\"clicks\":{},\"conversions\":{}}}",
            100 + n % 900,
            n % 40,
            n % 3
        ));
    }
    s.push_str("]}");
    s.into_bytes()
}

fn main() {
    let threads = rayon::current_num_threads();
    let now = now_secs();
    println!("ballast-engine bench · {threads} threads\n");

    // ---------- 1. decision core ----------
    let rules = Policy::default_for("act_1").compile();
    let views: Vec<EntityView> = (0..4096)
        .map(|i| EntityView {
            known: true,
            daily_budget: 50.0 + (i % 400) as f64,
            in_learning: i % 7 == 0,
            last_edit_ts: if i % 5 == 0 { now - 3600 } else { 0 },
            anomalous: i % 31 == 0,
        })
        .collect();
    let n = 1usize << 20;
    let proposals: Vec<ProposalCore> = (0..n)
        .map(|i| {
            let v = &views[i & 4095];
            ProposalCore {
                kind: ActionKind::ALL[i % 6],
                current_budget: v.daily_budget,
                new_budget: v.daily_budget * (0.7 + (i % 60) as f64 / 100.0),
                new_status: Some(if i % 2 == 0 { EntityStatus::Active } else { EntityStatus::Paused }),
                now,
            }
        })
        .collect();

    let reps_single = 40;
    let t = Instant::now();
    let mut acc = 0u64;
    for _ in 0..reps_single {
        for (i, p) in proposals.iter().enumerate() {
            acc = acc.wrapping_add(decide(&rules, 1500.0, &views[i & 4095], black_box(p)).reasons as u64);
        }
    }
    black_box(acc);
    let single = (n * reps_single) as f64 / t.elapsed().as_secs_f64();

    let reps_par = 200;
    let t = Instant::now();
    let acc: u64 = (0..reps_par)
        .into_par_iter()
        .map(|_| {
            let mut a = 0u64;
            for (i, p) in proposals.iter().enumerate() {
                a = a.wrapping_add(decide(&rules, 1500.0, &views[i & 4095], black_box(p)).reasons as u64);
            }
            a
        })
        .sum();
    black_box(acc);
    let par = (n * reps_par) as f64 / t.elapsed().as_secs_f64();

    // ---------- 2. ingestion: JSON parse + sharded apply ----------
    let batch = 10_000;
    let entities = 100_000;
    let bodies: Vec<Vec<u8>> = (0..64).map(|k| signal_body(batch, entities, k * 104_729)).collect();
    let bytes_per_event = bodies[0].len() as f64 / batch as f64;

    let store = Store::new();
    // warm the store so every entity exists
    for b in &bodies {
        let parsed: SignalBatch<'_> = serde_json::from_slice(b).unwrap();
        store.ingest(&parsed.signals, now);
    }

    let t = Instant::now();
    let mut events = 0usize;
    for b in bodies.iter().take(16) {
        let parsed: SignalBatch<'_> = serde_json::from_slice(b).unwrap();
        events += store.ingest(&parsed.signals, now).accepted;
    }
    let ingest_single = events as f64 / t.elapsed().as_secs_f64();

    let rounds = 12;
    let t = Instant::now();
    let events: usize = (0..rounds * bodies.len())
        .into_par_iter()
        .map(|i| {
            let parsed: SignalBatch<'_> = serde_json::from_slice(&bodies[i % bodies.len()]).unwrap();
            store.ingest(&parsed.signals, now).accepted
        })
        .sum();
    let ingest_par = events as f64 / t.elapsed().as_secs_f64();

    println!("{:<44} {:>14} {:>14}", "workload", "1 thread", format!("{threads} threads"));
    println!("{}", "-".repeat(74));
    println!("{:<44} {:>14} {:>14}", "guardrail decisions (decide core)", fmt_rate(single), fmt_rate(par));
    println!(
        "{:<44} {:>14} {:>14}",
        format!("signal ingest (JSON parse + apply, {bytes_per_event:.0} B/event)"),
        fmt_rate(ingest_single),
        fmt_rate(ingest_par)
    );
    println!("\nentities tracked: {}", store.entity_count());
    let target = 2_000_000.0;
    println!(
        "2M/s target · decisions: {} · ingest: {}",
        if par >= target { "PASS" } else { "FAIL" },
        if ingest_par >= target { "PASS" } else { "FAIL" }
    );
    println!(
        "{{\"threads\":{threads},\"decide_single\":{single:.0},\"decide_parallel\":{par:.0},\"ingest_single\":{ingest_single:.0},\"ingest_parallel\":{ingest_par:.0}}}"
    );
}

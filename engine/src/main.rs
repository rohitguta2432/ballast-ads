use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use ballast_engine::api::router;
use ballast_engine::audit::AuditLog;
use ballast_engine::engine::Engine;

#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

#[tokio::main]
async fn main() {
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8787);
    let host = std::env::var("HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let audit_path = PathBuf::from(std::env::var("BALLAST_AUDIT_PATH").unwrap_or_else(|_| "data/audit.jsonl".into()));

    let audit = if audit_path.as_os_str() == "memory" {
        AuditLog::in_memory()
    } else {
        AuditLog::open(&audit_path).unwrap_or_else(|e| panic!("cannot open audit log {}: {e}", audit_path.display()))
    };
    let report = audit.verify();
    if !report.ok {
        eprintln!("WARNING: audit chain broken at seq {:?}; investigate before trusting history", report.first_bad_seq);
    }
    let engine = Arc::new(Engine::new(audit));

    let sampler = engine.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        let (mut s, mut d) = (0u64, 0u64);
        let mut last = Instant::now();
        loop {
            tick.tick().await;
            let elapsed = last.elapsed().as_secs_f64().max(1e-3);
            last = Instant::now();
            sampler.sample_rates(&mut s, &mut d, elapsed);
        }
    });

    let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await.expect("bind");
    println!(
        "ballast-engine listening on http://{host}:{port} (audit: {}, {} entries, chain ok: {})",
        if audit_path.as_os_str() == "memory" { "memory".to_string() } else { audit_path.display().to_string() },
        report.entries,
        report.ok
    );
    let token = std::env::var("BALLAST_ENGINE_TOKEN").ok().filter(|t| !t.is_empty());
    if token.is_none() && host != "127.0.0.1" && host != "localhost" {
        eprintln!("WARNING: listening on {host} without BALLAST_ENGINE_TOKEN; anyone who can reach this port can change guardrails");
    }
    axum::serve(listener, router(engine, token))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .expect("server");
}

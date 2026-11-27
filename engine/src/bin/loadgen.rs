//! HTTP load generator for a running engine.
//!
//! cargo run --release --bin loadgen -- --target signals --conns 48 --secs 10 --batch 10000
//!
//! Uses raw keep-alive HTTP/1.1 over TCP so the client spends almost no CPU
//! and the numbers reflect the server.

use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

struct Args {
    addr: String,
    target: String,
    conns: usize,
    secs: u64,
    batch: usize,
    entities: usize,
}

fn parse_args() -> Args {
    let mut a = Args {
        addr: "127.0.0.1:8787".into(),
        target: "signals".into(),
        conns: 48,
        secs: 10,
        batch: 10_000,
        entities: 100_000,
    };
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i + 1 < argv.len() {
        let v = argv[i + 1].clone();
        match argv[i].as_str() {
            "--addr" => a.addr = v,
            "--target" => a.target = v,
            "--conns" => a.conns = v.parse().expect("--conns"),
            "--secs" => a.secs = v.parse().expect("--secs"),
            "--batch" => a.batch = v.parse().expect("--batch"),
            "--entities" => a.entities = v.parse().expect("--entities"),
            other => panic!("unknown flag {other}"),
        }
        i += 2;
    }
    a
}

fn signals_body(batch: usize, entities: usize, offset: usize) -> String {
    let mut s = String::with_capacity(batch * 140);
    s.push_str("{\"signals\":[");
    for i in 0..batch {
        if i > 0 {
            s.push(',');
        }
        let n = (offset + i * 7919) % entities;
        s.push_str(&format!(
            "{{\"account_id\":\"act_{}\",\"entity_id\":\"{n}\",\"spend\":{:.2},\"impressions\":{},\"clicks\":{},\"conversions\":{}}}",
            n % 50,
            1.0 + ((n * 31 + i) % 97) as f64 / 10.0,
            100 + n % 900,
            n % 40,
            n % 3
        ));
    }
    s.push_str("]}");
    s
}

fn decide_body(batch: usize, entities: usize, offset: usize) -> String {
    let kinds = ["set_budget", "set_status", "edit_targeting", "edit_creative", "create", "activate"];
    let mut s = String::with_capacity(batch * 160);
    s.push_str("{\"record\":false,\"proposals\":[");
    for i in 0..batch {
        if i > 0 {
            s.push(',');
        }
        let n = (offset + i * 7919) % entities;
        let cur = 50.0 + (n % 400) as f64;
        s.push_str(&format!(
            "{{\"account_id\":\"act_{}\",\"entity_id\":\"{n}\",\"kind\":\"{}\",\"current_budget\":{cur:.2},\"new_budget\":{:.2},\"new_status\":\"paused\"}}",
            n % 50,
            kinds[i % kinds.len()],
            cur * (0.7 + (i % 60) as f64 / 100.0)
        ));
    }
    s.push_str("]}");
    s
}

async fn post(stream: &mut TcpStream, req: &[u8], buf: &mut Vec<u8>) -> std::io::Result<()> {
    stream.write_all(req).await?;
    buf.clear();
    let mut tmp = [0u8; 16 * 1024];
    let header_end = loop {
        let n = stream.read(&mut tmp).await?;
        if n == 0 {
            return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "closed"));
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break p + 4;
        }
    };
    let head = std::str::from_utf8(&buf[..header_end]).unwrap_or("");
    if !head.starts_with("HTTP/1.1 200") {
        return Err(std::io::Error::other(head.lines().next().unwrap_or("bad response").to_string()));
    }
    let len = head
        .lines()
        .find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.eq_ignore_ascii_case("content-length").then(|| v.trim().parse::<usize>().ok()).flatten()
        })
        .unwrap_or(0);
    while buf.len() < header_end + len {
        let n = stream.read(&mut tmp).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..n]);
    }
    Ok(())
}

#[tokio::main]
async fn main() {
    let args = parse_args();
    let path = match args.target.as_str() {
        "signals" => "/v1/signals",
        "decide" => "/v1/decide",
        t => panic!("--target must be signals or decide, got {t}"),
    };
    let requests: Vec<Vec<u8>> = (0..16)
        .map(|k| {
            let body = if path == "/v1/signals" {
                signals_body(args.batch, args.entities, k * 104_729)
            } else {
                decide_body(args.batch, args.entities, k * 104_729)
            };
            let auth = std::env::var("BALLAST_ENGINE_TOKEN").map(|t| format!("Authorization: Bearer {t}\r\n")).unwrap_or_default();
            let mut r = format!(
                "POST {path} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{auth}Connection: keep-alive\r\n\r\n",
                args.addr,
                body.len()
            )
            .into_bytes();
            r.extend_from_slice(body.as_bytes());
            r
        })
        .collect();
    let body_mb = requests[0].len() as f64 / 1e6;
    let requests = std::sync::Arc::new(requests);

    println!(
        "loadgen → http://{}{path} · {} conns · {}s · batch {} ({body_mb:.2} MB/request)",
        args.addr, args.conns, args.secs, args.batch
    );

    let deadline = Instant::now() + Duration::from_secs(args.secs);
    let started = Instant::now();
    let mut handles = Vec::new();
    for c in 0..args.conns {
        let reqs = requests.clone();
        let addr = args.addr.clone();
        handles.push(tokio::spawn(async move {
            let mut stream = TcpStream::connect(&addr).await.expect("connect");
            stream.set_nodelay(true).ok();
            let mut buf = Vec::with_capacity(64 * 1024);
            let mut lat = Vec::new();
            let mut done = 0u64;
            let mut errors = 0u64;
            let mut k = c;
            while Instant::now() < deadline {
                let t = Instant::now();
                match post(&mut stream, &reqs[k % reqs.len()], &mut buf).await {
                    Ok(()) => {
                        done += 1;
                        lat.push(t.elapsed().as_micros() as u32);
                    }
                    Err(e) => {
                        errors += 1;
                        if errors == 1 {
                            eprintln!("conn {c}: {e}");
                        }
                        stream = TcpStream::connect(&addr).await.expect("reconnect");
                        stream.set_nodelay(true).ok();
                    }
                }
                k += 1;
            }
            (done, errors, lat)
        }));
    }

    let mut total = 0u64;
    let mut errors = 0u64;
    let mut lat = Vec::new();
    for h in handles {
        let (d, e, l) = h.await.unwrap();
        total += d;
        errors += e;
        lat.extend(l);
    }
    let elapsed = started.elapsed().as_secs_f64();
    lat.sort_unstable();
    let pct = |p: f64| lat.get(((lat.len() as f64 * p) as usize).min(lat.len().saturating_sub(1))).copied().unwrap_or(0) as f64 / 1000.0;
    let events = total as f64 * args.batch as f64;
    let rate = events / elapsed;
    println!("requests: {total} ({:.0}/s), errors: {errors}", total as f64 / elapsed);
    println!("events:   {:.0} ({:.2} M/s, {:.0} MB/s)", events, rate / 1e6, total as f64 * body_mb / elapsed);
    println!("latency:  p50 {:.1} ms · p99 {:.1} ms per {}-event request", pct(0.50), pct(0.99), args.batch);
    println!("2M/s target: {}", if rate >= 2_000_000.0 { "PASS" } else { "FAIL" });
    println!(
        "{{\"target\":\"{}\",\"events_per_sec\":{rate:.0},\"requests\":{total},\"errors\":{errors},\"p50_ms\":{:.2},\"p99_ms\":{:.2}}}",
        args.target,
        pct(0.5),
        pct(0.99)
    );
}

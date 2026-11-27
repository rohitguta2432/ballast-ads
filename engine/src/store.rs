//! Sharded in-memory state for every campaign and ad set the engine has seen.
//!
//! Signals arrive in batches. Each batch is grouped by shard so every shard
//! lock is taken once per batch, which keeps contention low when many
//! connections ingest at the same time.

use std::borrow::Cow;
use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};

use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};

use crate::model::EntityView;

pub const SHARDS: usize = 256;
const WARMUP: u32 = 12;
const ALPHA: f64 = 0.12;
const Z_THRESHOLD: f64 = 4.0;
const ANOMALY_HOLD_SECS: i64 = 3600;

/// Fast, non-cryptographic hash for string ids (FxHash-style).
#[inline]
pub fn fxhash(bytes: &[u8], seed: u64) -> u64 {
    const K: u64 = 0x517c_c1b7_2722_0a95;
    let mut h = seed;
    let mut chunks = bytes.chunks_exact(8);
    for c in &mut chunks {
        let v = u64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]);
        h = (h.rotate_left(5) ^ v).wrapping_mul(K);
    }
    let rem = chunks.remainder();
    if !rem.is_empty() {
        let mut buf = [0u8; 8];
        buf[..rem.len()].copy_from_slice(rem);
        h = (h.rotate_left(5) ^ u64::from_le_bytes(buf)).wrapping_mul(K);
    }
    // final avalanche so the top bits (used for sharding) are well mixed
    h ^= h >> 33;
    h = h.wrapping_mul(0xff51_afd7_ed55_8ccd);
    h ^= h >> 33;
    h
}

#[inline]
pub fn entity_key(account_id: &str, entity_id: &str) -> u64 {
    fxhash(entity_id.as_bytes(), fxhash(account_id.as_bytes(), 0x9e37_79b9_7f4a_7c15))
}

#[inline]
pub fn account_key(account_id: &str) -> u64 {
    fxhash(account_id.as_bytes(), 0x2545_f491_4f6c_dd1d)
}

#[inline(always)]
fn shard_of(key: u64) -> usize {
    (key >> 56) as usize & (SHARDS - 1)
}

/// Keys are already hashed; don't hash them again.
#[derive(Default)]
pub struct IdentityHasher(u64);
impl Hasher for IdentityHasher {
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, _: &[u8]) {
        unreachable!("IdentityHasher only hashes u64 keys")
    }
    fn write_u64(&mut self, n: u64) {
        self.0 = n;
    }
}
type FastMap<V> = HashMap<u64, V, BuildHasherDefault<IdentityHasher>>;

/// One metric sample for a campaign or ad set.
#[derive(Debug, Deserialize)]
pub struct SignalIn<'a> {
    #[serde(borrow)]
    pub account_id: Cow<'a, str>,
    #[serde(borrow)]
    pub entity_id: Cow<'a, str>,
    #[serde(default)]
    pub ts: i64,
    #[serde(default)]
    pub spend: f64,
    #[serde(default)]
    pub impressions: f64,
    #[serde(default)]
    pub clicks: f64,
    #[serde(default)]
    pub conversions: f64,
    #[serde(default)]
    pub daily_budget: Option<f64>,
    #[serde(default)]
    pub in_learning: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct SignalBatch<'a> {
    #[serde(borrow)]
    pub signals: Vec<SignalIn<'a>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct EntityState {
    pub account_id: String,
    pub entity_id: String,
    pub daily_budget: f64,
    pub in_learning: bool,
    pub last_edit_ts: i64,
    pub last_signal_ts: i64,
    pub signals: u64,
    pub spend: f64,
    pub impressions: f64,
    pub clicks: f64,
    pub conversions: f64,
    pub spend_mean: f64,
    pub spend_var: f64,
    pub last_z: f64,
    pub anomaly_ts: i64,
}

impl EntityState {
    fn new(account_id: &str, entity_id: &str) -> Self {
        EntityState {
            account_id: account_id.to_string(),
            entity_id: entity_id.to_string(),
            daily_budget: 0.0,
            in_learning: false,
            last_edit_ts: 0,
            last_signal_ts: 0,
            signals: 0,
            spend: 0.0,
            impressions: 0.0,
            clicks: 0.0,
            conversions: 0.0,
            spend_mean: 0.0,
            spend_var: 0.0,
            last_z: 0.0,
            anomaly_ts: 0,
        }
    }

    pub fn anomalous(&self, now: i64) -> bool {
        self.anomaly_ts > 0 && now - self.anomaly_ts < ANOMALY_HOLD_SECS
    }

    pub fn view(&self, now: i64) -> EntityView {
        EntityView {
            known: true,
            daily_budget: self.daily_budget,
            in_learning: self.in_learning,
            last_edit_ts: self.last_edit_ts,
            anomalous: self.anomalous(now),
        }
    }

    /// Update totals and the EWMA spend model. Returns true if this sample is a new anomaly.
    #[inline]
    fn observe(&mut self, s: &SignalIn<'_>, ts: i64) -> bool {
        self.signals += 1;
        self.last_signal_ts = ts;
        self.spend += s.spend;
        self.impressions += s.impressions;
        self.clicks += s.clicks;
        self.conversions += s.conversions;
        if let Some(l) = s.in_learning {
            self.in_learning = l;
        }

        let x = s.spend;
        let mut fresh_anomaly = false;
        if self.signals <= 1 {
            self.spend_mean = x;
            self.spend_var = 0.0;
            self.last_z = 0.0;
        } else {
            let std = self.spend_var.sqrt().max(self.spend_mean.abs() * 0.05).max(1e-6);
            let z = (x - self.spend_mean) / std;
            self.last_z = z;
            if self.signals > WARMUP as u64 && z > Z_THRESHOLD {
                if !self.anomalous(ts) {
                    fresh_anomaly = true;
                }
                self.anomaly_ts = ts;
                // Clamp the spike's pull on the model so one burst doesn't hide the next.
                let capped = self.spend_mean + Z_THRESHOLD * std;
                let d = capped - self.spend_mean;
                self.spend_mean += ALPHA * d;
                self.spend_var = (1.0 - ALPHA) * (self.spend_var + ALPHA * d * d);
                return fresh_anomaly;
            }
            let d = x - self.spend_mean;
            self.spend_mean += ALPHA * d;
            self.spend_var = (1.0 - ALPHA) * (self.spend_var + ALPHA * d * d);
        }
        fresh_anomaly
    }
}

#[derive(Debug, Default, Clone, Copy, Serialize)]
pub struct IngestResult {
    pub accepted: usize,
    pub new_anomalies: usize,
}

pub struct Store {
    shards: Vec<RwLock<FastMap<EntityState>>>,
    /// Sum of daily budgets per account, kept in step with entity budgets.
    account_totals: Mutex<FastMap<f64>>,
}

impl Default for Store {
    fn default() -> Self {
        Self::new()
    }
}

impl Store {
    pub fn new() -> Self {
        Store {
            shards: (0..SHARDS).map(|_| RwLock::new(FastMap::default())).collect(),
            account_totals: Mutex::new(FastMap::default()),
        }
    }

    /// Apply a batch of signals. Takes each shard lock once per batch.
    pub fn ingest(&self, signals: &[SignalIn<'_>], now: i64) -> IngestResult {
        let mut order: Vec<(u32, u64, u32)> = Vec::with_capacity(signals.len());
        for (i, s) in signals.iter().enumerate() {
            let key = entity_key(&s.account_id, &s.entity_id);
            order.push((shard_of(key) as u32, key, i as u32));
        }
        order.sort_unstable_by_key(|&(shard, _, _)| shard);

        let mut result = IngestResult { accepted: signals.len(), new_anomalies: 0 };
        let mut budget_deltas: Vec<(u64, f64)> = Vec::new();

        let mut i = 0;
        while i < order.len() {
            let shard = order[i].0;
            let mut guard = self.shards[shard as usize].write();
            while i < order.len() && order[i].0 == shard {
                let (_, key, idx) = order[i];
                let s = &signals[idx as usize];
                let ts = if s.ts > 0 { s.ts } else { now };
                let e = guard.entry(key).or_insert_with(|| EntityState::new(&s.account_id, &s.entity_id));
                if let Some(b) = s.daily_budget
                    && b.is_finite()
                    && b >= 0.0
                    && b != e.daily_budget
                {
                    budget_deltas.push((account_key(&s.account_id), b - e.daily_budget));
                    e.daily_budget = b;
                }
                if e.observe(s, ts) {
                    result.new_anomalies += 1;
                }
                i += 1;
            }
        }

        if !budget_deltas.is_empty() {
            let mut totals = self.account_totals.lock();
            for (acct, delta) in budget_deltas {
                *totals.entry(acct).or_insert(0.0) += delta;
            }
        }
        result
    }

    pub fn view(&self, account_id: &str, entity_id: &str, now: i64) -> EntityView {
        let key = entity_key(account_id, entity_id);
        self.shards[shard_of(key)].read().get(&key).map(|e| e.view(now)).unwrap_or_default()
    }

    pub fn account_total(&self, account_id: &str) -> f64 {
        self.account_totals.lock().get(&account_key(account_id)).copied().unwrap_or(0.0)
    }

    /// Set an entity's budget and/or last-edit time. Returns the previous (budget, last_edit_ts)
    /// so a reservation can be rolled back.
    pub fn set_entity(&self, account_id: &str, entity_id: &str, new_budget: Option<f64>, last_edit_ts: Option<i64>) -> (f64, i64) {
        let key = entity_key(account_id, entity_id);
        let mut delta = None;
        let prev;
        {
            let mut guard = self.shards[shard_of(key)].write();
            let e = guard.entry(key).or_insert_with(|| EntityState::new(account_id, entity_id));
            prev = (e.daily_budget, e.last_edit_ts);
            if let Some(ts) = last_edit_ts {
                e.last_edit_ts = ts;
            }
            if let Some(b) = new_budget
                && b.is_finite()
                && b >= 0.0
                && b != e.daily_budget
            {
                delta = Some(b - e.daily_budget);
                e.daily_budget = b;
            }
        }
        if let Some(d) = delta {
            *self.account_totals.lock().entry(account_key(account_id)).or_insert(0.0) += d;
        }
        prev
    }

    /// Record that a change was executed on Meta: stamps the edit time and updates the budget.
    pub fn mark_executed(&self, account_id: &str, entity_id: &str, new_budget: Option<f64>, significant: bool, now: i64) {
        self.set_entity(account_id, entity_id, new_budget, significant.then_some(now));
    }

    /// Undo a reservation whose Meta write failed.
    pub fn restore(&self, account_id: &str, entity_id: &str, budget: f64, last_edit_ts: i64) {
        self.set_entity(account_id, entity_id, Some(budget), Some(last_edit_ts));
    }

    pub fn entities_for(&self, account_id: &str) -> Vec<EntityState> {
        let mut out = Vec::new();
        for shard in &self.shards {
            for e in shard.read().values() {
                if e.account_id == account_id {
                    out.push(e.clone());
                }
            }
        }
        out.sort_by(|a, b| a.entity_id.cmp(&b.entity_id));
        out
    }

    pub fn entity_count(&self) -> usize {
        self.shards.iter().map(|s| s.read().len()).sum()
    }
}

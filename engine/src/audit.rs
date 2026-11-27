//! Append-only, hash-chained audit log.
//!
//! Every entry stores the SHA-256 of the previous entry, so editing or
//! deleting any line breaks the chain from that point on. `verify` walks the
//! chain and reports the first broken sequence number.

use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const GENESIS: &str = "0000000000000000000000000000000000000000000000000000000000000000";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEntry {
    pub seq: u64,
    pub ts: i64,
    pub kind: String,
    pub actor: String,
    pub account_id: String,
    pub entity_id: String,
    pub summary: String,
    pub data: Value,
    pub prev_hash: String,
    pub hash: String,
}

impl AuditEntry {
    pub fn compute_hash(&self) -> String {
        let mut h = Sha256::new();
        // serde_json's default map is a BTreeMap, so `data` serialises deterministically.
        let data = serde_json::to_string(&self.data).unwrap_or_default();
        for part in [
            self.seq.to_string().as_str(),
            self.ts.to_string().as_str(),
            &self.kind,
            &self.actor,
            &self.account_id,
            &self.entity_id,
            &self.summary,
            &data,
            &self.prev_hash,
        ] {
            h.update((part.len() as u64).to_le_bytes());
            h.update(part.as_bytes());
        }
        hex::encode(h.finalize())
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct VerifyReport {
    pub ok: bool,
    pub entries: usize,
    pub head_hash: String,
    pub first_bad_seq: Option<u64>,
}

pub struct NewEntry<'a> {
    pub kind: &'a str,
    pub actor: &'a str,
    pub account_id: &'a str,
    pub entity_id: &'a str,
    pub summary: String,
    pub data: Value,
}

struct Inner {
    entries: Vec<AuditEntry>,
    file: Option<File>,
}

pub struct AuditLog {
    inner: Mutex<Inner>,
    path: Option<PathBuf>,
}

impl AuditLog {
    pub fn in_memory() -> Self {
        AuditLog { inner: Mutex::new(Inner { entries: Vec::new(), file: None }), path: None }
    }

    /// Open (or create) a JSONL audit file and load the existing chain.
    pub fn open(path: &Path) -> std::io::Result<Self> {
        if let Some(dir) = path.parent()
            && !dir.as_os_str().is_empty()
        {
            std::fs::create_dir_all(dir)?;
        }
        let mut entries = Vec::new();
        if path.exists() {
            let reader = BufReader::new(File::open(path)?);
            for line in reader.lines() {
                let line = line?;
                if line.trim().is_empty() {
                    continue;
                }
                match serde_json::from_str::<AuditEntry>(&line) {
                    Ok(e) => entries.push(e),
                    Err(err) => eprintln!("audit: skipping unreadable line: {err}"),
                }
            }
        }
        // Repair a torn final line (crash mid-write) so the next entry starts on its own line.
        if path.exists() && std::fs::metadata(path)?.len() > 0 {
            let mut f = File::open(path)?;
            f.seek(SeekFrom::End(-1))?;
            let mut last = [0u8; 1];
            f.read_exact(&mut last)?;
            if last[0] != b'\n' {
                OpenOptions::new().append(true).open(path)?.write_all(b"\n")?;
            }
        }
        let file = OpenOptions::new().create(true).append(true).open(path)?;
        Ok(AuditLog { inner: Mutex::new(Inner { entries, file: Some(file) }), path: Some(path.to_path_buf()) })
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    /// Append an entry. With a file attached, the entry is only kept once it is durably on disk;
    /// on a write error nothing is recorded and the caller must not act.
    pub fn append(&self, e: NewEntry<'_>, ts: i64) -> Result<AuditEntry, String> {
        let mut inner = self.inner.lock();
        let (seq, prev_hash) = match inner.entries.last() {
            Some(last) => (last.seq + 1, last.hash.clone()),
            None => (1, GENESIS.to_string()),
        };
        let mut entry = AuditEntry {
            seq,
            ts,
            kind: e.kind.to_string(),
            actor: e.actor.to_string(),
            account_id: e.account_id.to_string(),
            entity_id: e.entity_id.to_string(),
            summary: e.summary,
            data: e.data,
            prev_hash,
            hash: String::new(),
        };
        entry.hash = entry.compute_hash();
        if let Some(f) = inner.file.as_mut() {
            let mut line = serde_json::to_string(&entry).map_err(|e| format!("audit serialise failed: {e}"))?;
            line.push('\n');
            f.write_all(line.as_bytes())
                .and_then(|_| f.sync_data())
                .map_err(|e| format!("audit write failed: {e}"))?;
        }
        inner.entries.push(entry.clone());
        Ok(entry)
    }

    /// All entries in order (used to rebuild state on startup).
    pub fn entries(&self) -> Vec<AuditEntry> {
        self.inner.lock().entries.clone()
    }

    pub fn recent(&self, limit: usize, account_id: Option<&str>) -> Vec<AuditEntry> {
        let inner = self.inner.lock();
        inner
            .entries
            .iter()
            .rev()
            .filter(|e| account_id.is_none_or(|a| e.account_id == a || e.account_id.is_empty()))
            .take(limit)
            .cloned()
            .collect()
    }

    pub fn verify(&self) -> VerifyReport {
        let inner = self.inner.lock();
        verify_chain(&inner.entries)
    }

    pub fn len(&self) -> usize {
        self.inner.lock().entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

pub fn verify_chain(entries: &[AuditEntry]) -> VerifyReport {
    let mut prev = GENESIS.to_string();
    for e in entries {
        if e.prev_hash != prev || e.compute_hash() != e.hash {
            return VerifyReport { ok: false, entries: entries.len(), head_hash: prev, first_bad_seq: Some(e.seq) };
        }
        prev = e.hash.clone();
    }
    VerifyReport { ok: true, entries: entries.len(), head_hash: prev, first_bad_seq: None }
}

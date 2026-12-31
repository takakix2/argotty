//! One round: receive what changed after `since`, then send what differs from the record.

use crate::config::Slot;
use crate::config::{self, random_hex};
use crate::folder;
use crate::server::{Change, Entry, Server};
use crate::wire;
use crate::wire::{conflict_copy_path, content_sha, wire_content, Envelope};
use crate::{parallel, Event, Stage};
use base64::Engine;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::{BTreeMap, HashSet};

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;
/// The server refuses more (its limit is on the sealed form of a file this large).
const MAX_FILE_BYTES: u64 = 1024 * 1024;
/// The account is full. The app looks for this text to say it in its own words.
pub const QUOTA: &str = "the 20 MB for synced files are used up, new files are not sent";
/// Transfers running side by side.
const AT_ONCE: usize = 8;
/// Changes in one commit (the server takes 100).
const GROUP: usize = 100;

#[derive(Serialize, Deserialize, Clone)]
pub struct Record {
    pub path: String,
    pub seq: u64,
    /// `None`: deleted, as far as the server knows.
    pub sha: Option<String>,
    /// Another path here differs only in case, which this filesystem cannot hold. Left alone.
    #[serde(default)]
    pub clash: bool,
}

#[derive(Serialize, Deserialize, Default)]
pub struct State {
    pub vault_id: String,
    /// Moved by what was received only, never by our own commits (docs/PROTOCOL.md §5).
    pub since: u64,
    /// Unix seconds at the end of the last round that finished.
    #[serde(default)]
    pub last_sync: u64,
    pub files: BTreeMap<String, Record>,
}

pub struct Keys {
    pub content: [u8; 32],
    path: [u8; 32],
}

impl Keys {
    pub fn of(phrase: &str, vault_id: &str, salt: &str) -> Keys {
        Keys {
            content: wire::derive_key(phrase, vault_id),
            path: wire::derive_key(phrase, &format!("path:{salt}")),
        }
    }

    pub fn path_key(&self, path: &str) -> String {
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.path).expect("any length is a key");
        mac.update(path.as_bytes());
        mac.finalize()
            .into_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }
}

#[derive(Default, Debug, Clone, Serialize)]
pub struct Report {
    pub received: usize,
    pub sent: usize,
    pub deleted: usize,
    /// The files deleted here because another device deleted them.
    pub removed: Vec<String>,
    pub conflicts: Vec<String>,
    pub problems: Vec<String>,
}

impl Report {
    pub fn is_quiet(&self) -> bool {
        self.received + self.sent + self.deleted == 0
            && self.conflicts.is_empty()
            && self.problems.is_empty()
    }

    /// Said once, and first: it is one problem however many files it holds back.
    fn full(&mut self) {
        if !self.is_full() {
            self.problems.insert(0, QUOTA.into());
        }
    }

    fn is_full(&self) -> bool {
        self.problems.first().is_some_and(|p| p == QUOTA)
    }
}

pub fn load_state(slot: Slot, vault_id: &str) -> Result<State, String> {
    let file = slot.state_file();
    match std::fs::read(config::home().join(file)) {
        Ok(bytes) => {
            // A record that cannot be read is an error, not an empty one: empty would resend everything.
            let mut state: State =
                serde_json::from_slice(&bytes).map_err(|e| format!("{file}: {e}"))?;
            // Records of files now left alone must not read as deletions.
            state.files.retain(|_, r| !folder::ignored(&r.path));
            if state.vault_id == vault_id {
                return Ok(state);
            }
        }
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(format!("{file}: {e}")),
        Err(_) => {}
    }
    Ok(State {
        vault_id: vault_id.to_string(),
        ..State::default()
    })
}

pub fn round(
    server: &Server,
    keys: &Keys,
    allow_mass_delete: bool,
    on: &mut dyn FnMut(Event),
) -> Result<Report, String> {
    let root = server.config.folder.clone();
    let mut state = load_state(server.config.slot, &server.config.vault_id)?;
    let mut report = Report::default();
    // A missing folder must stop here, before anything reads as deleted.
    folder::scan(&root)?;
    pull(server, keys, &mut state, &mut report, on)?;
    push(server, keys, &mut state, &mut report, allow_mass_delete, on)?;
    state.last_sync = crate::now();
    config::save(server.config.slot.state_file(), &state)?;
    Ok(report)
}

/// A folder held against what was last synced, without talking to the server.
#[derive(Debug, Default, Serialize)]
pub struct Difference {
    pub same: usize,
    pub changed: usize,
    pub only_here: usize,
    pub missing: usize,
}

pub fn compare(folder: &std::path::Path, keys: &Keys, state: &State) -> Result<Difference, String> {
    let scan = folder::scan(folder)?;
    let mut found = Difference::default();
    for rel in scan.keys() {
        let record = state.files.get(&keys.path_key(rel));
        if record.is_some_and(|r| r.clash) {
            continue;
        }
        let content = std::fs::read(folder.join(rel)).map_err(|e| format!("{rel}: {e}"))?;
        match record.and_then(|r| r.sha.as_ref()) {
            Some(sha) if *sha == content_sha(rel, &content) => found.same += 1,
            Some(_) => found.changed += 1,
            None => found.only_here += 1,
        }
    }
    found.missing = state
        .files
        .values()
        .filter(|r| r.sha.is_some() && !r.clash && !scan.contains_key(&r.path))
        .count();
    Ok(found)
}

fn pull(
    server: &Server,
    keys: &Keys,
    state: &mut State,
    report: &mut Report,
    on: &mut dyn FnMut(Event),
) -> Result<(), String> {
    // The whole list first (names and numbers only), so the count shown is the real one.
    let mut entries: Vec<Entry> = Vec::new();
    loop {
        let page = server.changes(entries.last().map_or(state.since, |e| e.seq))?;
        let more = page.more && !page.entries.is_empty();
        entries.extend(page.entries);
        if !more {
            break;
        }
    }
    // Our own commits come back with the seq we already hold.
    let news: Vec<&Entry> = entries
        .iter()
        .filter(|e| !state.files.get(&e.path_key).is_some_and(|r| r.seq == e.seq))
        .collect();
    let (mut done, mut blocked) = (0, false);
    for group in news.chunks(AT_ONCE * 2) {
        let fetched = parallel(
            group,
            AT_ONCE,
            |entry| match entry.blob_id.as_deref().filter(|_| !entry.deleted) {
                Some(id) => server.get_blob(id).map(Some),
                None => Ok(None),
            },
            || {
                done += 1;
                on(Event::Progress {
                    stage: Stage::Receiving,
                    done,
                    total: news.len(),
                });
            },
        );
        for (entry, sealed) in group.iter().zip(fetched) {
            match sealed.and_then(|sealed| apply(server, keys, state, report, entry, sealed)) {
                // `since` stays before the first failure, so that one comes again.
                Ok(()) if !blocked => state.since = entry.seq,
                Ok(()) => {}
                Err(problem) => {
                    report.problems.push(problem);
                    blocked = true;
                }
            }
        }
        config::save(server.config.slot.state_file(), state)?;
    }
    if let (false, Some(last)) = (blocked, entries.last()) {
        state.since = last.seq;
    }
    config::save(server.config.slot.state_file(), state)
}

fn apply(
    server: &Server,
    keys: &Keys,
    state: &mut State,
    report: &mut Report,
    entry: &Entry,
    sealed: Option<Vec<u8>>,
) -> Result<(), String> {
    let root = server.config.folder.clone();
    let base = state.files.get(&entry.path_key).cloned();
    let scan = folder::scan(&root)?;

    let Some(sealed) = sealed else {
        // Never had it: nothing to remove. The number is kept all the same, or a file of that name
        // here would be refused as a conflict on every round instead of coming back.
        let mut record = base.unwrap_or(Record {
            path: String::new(),
            seq: 0,
            sha: None,
            clash: false,
        });
        if scan.contains_key(&record.path) && !record.clash {
            let path = folder::place(&root, &record.path)
                .ok_or_else(|| format!("refused path {}", record.path))?;
            let local = std::fs::read(&path).map_err(|e| format!("{}: {e}", record.path))?;
            // An edit beats a delete: the file stays and the push below brings it back.
            if record.sha.as_deref() == Some(content_sha(&record.path, &local).as_str()) {
                std::fs::remove_file(&path).map_err(|e| format!("{}: {e}", record.path))?;
                report.deleted += 1;
                report.removed.push(record.path.clone());
            }
        }
        record.seq = entry.seq;
        record.sha = None;
        state.files.insert(entry.path_key.clone(), record);
        return Ok(());
    };

    let blob_id = entry.blob_id.as_deref().unwrap_or_default();
    let plain =
        wire::decrypt(&keys.content, &sealed).map_err(|e| format!("blob {blob_id}: {e}"))?;
    let envelope: Envelope =
        serde_json::from_slice(&plain).map_err(|e| format!("blob {blob_id}: {e}"))?;
    let rel = envelope.path;
    // The name is inside the seal; it must be the one the entry is filed under.
    if keys.path_key(&rel) != entry.path_key {
        return Err(format!("blob {blob_id}: name does not match its key"));
    }
    // Another client may still send one: pass over it without writing or recording.
    if folder::ignored(&rel) {
        return Ok(());
    }
    let content = B64
        .decode(envelope.content_b64.unwrap_or_default())
        .map_err(|e| format!("{rel}: {e}"))?;
    let sha = content_sha(&rel, &content);
    let mut record = Record {
        path: rel.clone(),
        seq: entry.seq,
        sha: Some(sha.clone()),
        clash: false,
    };

    let lower = rel.to_lowercase();
    let case_blind = cfg!(any(target_os = "macos", windows));
    if case_blind
        && scan
            .keys()
            .any(|other| *other != rel && other.to_lowercase() == lower)
    {
        report.problems.push(format!(
            "{rel}: a name differing only in case is already here; not written"
        ));
        record.clash = true;
        state.files.insert(entry.path_key.clone(), record);
        return Ok(());
    }

    let path = folder::place(&root, &rel).ok_or_else(|| format!("refused path {rel}"))?;
    let base_sha = base.and_then(|r| r.sha);
    let local = match scan.contains_key(&rel) {
        true => Some(std::fs::read(&path).map_err(|e| format!("{rel}: {e}"))?),
        false => None,
    };
    let local_sha = local.as_ref().map(|bytes| content_sha(&rel, bytes));
    let write = match &local_sha {
        // Had exactly this and removed it: the push below sends the delete.
        None => base_sha.as_ref() != Some(&sha),
        Some(mine) if *mine == sha => false,
        Some(mine) if Some(mine) == base_sha.as_ref() => true,
        // Only this side moved: keep it, the push sends it on top of this seq.
        Some(_) if base_sha.as_ref() == Some(&sha) => false,
        Some(_) => {
            let copy = conflict_copy_path(&rel);
            // Not through `place`: conflict copies live in a hidden directory on purpose.
            folder::write(&root.join(&copy), local.as_deref().unwrap_or_default())?;
            report.conflicts.push(copy);
            true
        }
    };
    if write {
        folder::write(&path, &content)?;
        report.received += 1;
    }
    state.files.insert(entry.path_key.clone(), record);
    Ok(())
}

struct Upload {
    rel: String,
    path_key: String,
    base_seq: u64,
    sha: String,
}

fn upload(server: &Server, keys: &Keys, item: &Upload) -> Result<String, String> {
    let rel = &item.rel;
    let content =
        std::fs::read(server.config.folder.join(rel)).map_err(|e| format!("{rel}: {e}"))?;
    let envelope = Envelope {
        v: 2,
        path: rel.clone(),
        content_b64: Some(B64.encode(wire_content(rel, &content))),
        deleted: false,
        mtime_ms: 0,
    };
    let sealed = wire::encrypt(
        &keys.content,
        &serde_json::to_vec(&envelope).map_err(|e| e.to_string())?,
    )?;
    let blob_id = random_hex(16);
    server.put_blob(&blob_id, sealed)?;
    Ok(blob_id)
}

fn push(
    server: &Server,
    keys: &Keys,
    state: &mut State,
    report: &mut Report,
    allow_mass_delete: bool,
    on: &mut dyn FnMut(Event),
) -> Result<(), String> {
    let root = server.config.folder.clone();
    let scan = folder::scan(&root)?;

    let gone: Vec<(String, u64, String)> = state
        .files
        .iter()
        .filter(|(_, r)| r.sha.is_some() && !r.clash && !scan.contains_key(&r.path))
        .map(|(key, r)| (key.clone(), r.seq, r.path.clone()))
        .collect();
    let known = state.files.values().filter(|r| r.sha.is_some()).count();
    if !allow_mass_delete && gone.len() > 10 && gone.len() * 2 > known {
        return Err(format!(
            "{} of {known} files are missing from {}. Nothing was sent. If that is intended: sync --allow-mass-delete",
            gone.len(),
            root.display()
        ));
    }

    let clashing: HashSet<&str> = state
        .files
        .values()
        .filter(|r| r.clash)
        .map(|r| r.path.as_str())
        .collect();
    let mut uploads = Vec::new();
    for (rel, (_, size)) in &scan {
        if clashing.contains(rel.as_str()) {
            continue;
        }
        if *size > MAX_FILE_BYTES {
            report
                .problems
                .push(format!("{rel}: larger than 1 MB, not sent"));
            continue;
        }
        let content = std::fs::read(root.join(rel)).map_err(|e| format!("{rel}: {e}"))?;
        let sha = content_sha(rel, &content);
        let path_key = keys.path_key(rel);
        let base = state.files.get(&path_key);
        if base.and_then(|r| r.sha.as_ref()) != Some(&sha) {
            let base_seq = base.map_or(0, |r| r.seq);
            uploads.push(Upload {
                rel: rel.clone(),
                path_key,
                base_seq,
                sha,
            });
        }
    }
    drop(clashing);
    // Rewrites before new files: when the account is full, one that makes a file smaller must still be reached.
    uploads.sort_by_key(|item| item.base_seq == 0);

    // Deletes first: after a rename that only changes case, the old name must be gone before the new one arrives.
    for group in gone.chunks(GROUP) {
        let changes = group
            .iter()
            .map(|(path_key, base_seq, path)| {
                (
                    Change {
                        path_key: path_key.clone(),
                        base_seq: *base_seq,
                        blob_id: None,
                        deleted: true,
                    },
                    path.clone(),
                    None,
                )
            })
            .collect();
        commit(server, state, report, changes)?;
    }
    let mut done = 0;
    for group in uploads.chunks(GROUP) {
        let blobs = parallel(
            group,
            AT_ONCE,
            |item| upload(server, keys, item),
            || {
                done += 1;
                on(Event::Progress {
                    stage: Stage::Sending,
                    done,
                    total: uploads.len(),
                });
            },
        );
        let mut changes = Vec::new();
        for (item, blob) in group.iter().zip(blobs) {
            match blob {
                Ok(blob_id) => changes.push((
                    Change {
                        path_key: item.path_key.clone(),
                        base_seq: item.base_seq,
                        blob_id: Some(blob_id),
                        deleted: false,
                    },
                    item.rel.clone(),
                    Some(item.sha.clone()),
                )),
                Err(problem) if problem.contains("\"quota\"") => report.full(),
                Err(problem) => report.problems.push(problem),
            }
        }
        // Nothing went up: the network is gone, not one file. Stop instead of trying the rest.
        if changes.is_empty() && !report.is_full() {
            return Err(report
                .problems
                .pop()
                .unwrap_or_else(|| "nothing could be sent".into()));
        }
        if !changes.is_empty() {
            commit(server, state, report, changes)?;
        }
        if report.is_full() {
            break;
        }
    }
    Ok(())
}

fn commit(
    server: &Server,
    state: &mut State,
    report: &mut Report,
    waiting: Vec<(Change, String, Option<String>)>,
) -> Result<(), String> {
    let (changes, meta): (Vec<Change>, Vec<(String, Option<String>)>) = waiting
        .into_iter()
        .map(|(change, path, sha)| (change, (path, sha)))
        .unzip();
    for (outcome, (path, sha)) in server.commit(&changes)?.into_iter().zip(meta) {
        match outcome.status.as_str() {
            "ok" => {
                if sha.is_some() {
                    report.sent += 1;
                } else {
                    report.deleted += 1;
                }
                state.files.insert(
                    outcome.path_key,
                    Record {
                        path,
                        seq: outcome.seq,
                        sha,
                        clash: false,
                    },
                );
            }
            // Someone else got there first. The next receive brings it; make sure it looks that far back.
            "conflict" => state.since = state.since.min(outcome.seq.saturating_sub(1)),
            "quota" => report.full(),
            other => report.problems.push(format!("{path}: {other}")),
        }
    }
    config::save(server.config.slot.state_file(), state)
}

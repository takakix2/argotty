//! Where this device keeps its settings. One file, readable by its owner only: the refresh token and
//! the recovery phrase are in it (the folder it protects is plain text on the same disk).

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// The two folders one account keeps in step. Each has its own vault, record and lock; the sign-in
/// and the recovery phrase are the account's.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum Slot {
    /// A folder of the person's choosing.
    #[default]
    Own,
    /// Claude Code's memory (claude.rs).
    Claude,
}

impl Slot {
    pub const ALL: [Slot; 2] = [Slot::Own, Slot::Claude];

    /// What the vault's sealed label says. "memory" is what the first vaults were given.
    pub fn label(self) -> &'static str {
        match self {
            Slot::Own => "memory",
            Slot::Claude => "claude",
        }
    }

    /// What the server is told the vault is: its limits follow from it (PROTOCOL.md 3-1).
    pub fn kind(self) -> Option<&'static str> {
        match self {
            Slot::Own => None,
            Slot::Claude => Some("memory"),
        }
    }

    pub fn state_file(self) -> &'static str {
        match self {
            Slot::Own => "state.json",
            Slot::Claude => "claude-state.json",
        }
    }

    pub fn lock_file(self) -> &'static str {
        match self {
            Slot::Own => "lock",
            Slot::Claude => "claude.lock",
        }
    }
}

/// What `claude.json` holds; the rest is in `config.json`.
#[derive(Serialize, Deserialize, Default)]
struct Place {
    folder: PathBuf,
    vault_id: String,
    salt: String,
}

const PLACE_FILE: &str = "claude.json";
const PAUSED_FILE: &str = "claude.paused.json";

/// Kept over a sign-out, beside the record of what was synced: enough to go on where it stopped once the
/// same account signs in again, and nothing that opens anything.
#[derive(Debug, Serialize, Deserialize)]
pub struct Paused {
    pub email: String,
    pub server: String,
    pub folder: PathBuf,
}

pub fn paused() -> Result<Option<Paused>, String> {
    match std::fs::read(home().join(PAUSED_FILE)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| format!("{PAUSED_FILE}: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{PAUSED_FILE}: {e}")),
    }
}

/// Puts the second folder's settings aside; its record stays.
pub fn pause_claude(config: &Config) -> Result<(), String> {
    save(
        PAUSED_FILE,
        &Paused {
            email: config.email.clone(),
            server: config.server.clone(),
            folder: config.folder.clone(),
        },
    )?;
    remove(PLACE_FILE)
}

fn remove(file: &str) -> Result<(), String> {
    match std::fs::remove_file(home().join(file)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

pub fn load_slot(slot: Slot) -> Result<Config, String> {
    let mut config = load()?;
    if slot == Slot::Claude {
        let place: Place = match std::fs::read(home().join(PLACE_FILE)) {
            Ok(bytes) => {
                serde_json::from_slice(&bytes).map_err(|e| format!("{PLACE_FILE}: {e}"))?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Place::default(),
            Err(e) => return Err(format!("{PLACE_FILE}: {e}")),
        };
        (config.folder, config.vault_id, config.salt) = (place.folder, place.vault_id, place.salt);
    }
    config.slot = slot;
    Ok(config)
}

/// Saves what belongs to the slot the configuration was loaded for, and the account's part.
pub fn save_slot(config: &Config) -> Result<(), String> {
    if config.slot == Slot::Own {
        return save("config.json", config);
    }
    let place = Place {
        folder: config.folder.clone(),
        vault_id: config.vault_id.clone(),
        salt: config.salt.clone(),
    };
    save(PLACE_FILE, &place)?;
    let mut account = load()?;
    (
        account.server,
        account.device_id,
        account.phrase,
        account.refresh_token,
    ) = (
        config.server.clone(),
        config.device_id.clone(),
        config.phrase.clone(),
        config.refresh_token.clone(),
    );
    save("config.json", &account)?;
    remove(PAUSED_FILE)
}

/// Removes the second folder's settings and both records.
pub fn forget_slot(slot: Slot) -> Result<(), String> {
    remove(slot.state_file())?;
    if slot == Slot::Claude {
        remove(PLACE_FILE)?;
        remove(PAUSED_FILE)?;
    }
    Ok(())
}

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct Config {
    pub server: String,
    pub email: String,
    pub refresh_token: String,
    pub device_id: String,
    pub folder: PathBuf,
    pub vault_id: String,
    pub salt: String,
    pub phrase: String,
    /// Opens the phrase the server holds; derived from the password at sign-in (keybox.rs).
    #[serde(default)]
    pub keybox_key: String,
    #[serde(skip)]
    pub slot: Slot,
}

/// Windows answers with USERPROFILE: HOME is set by some shells only, so a program started at login
/// would otherwise look somewhere else than the same program typed into one of those.
pub fn user_home() -> Option<PathBuf> {
    let name = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(name).map(PathBuf::from)
}

pub fn home() -> PathBuf {
    if let Some(dir) = std::env::var_os("TABULA_MEMORY_SYNC_HOME") {
        return dir.into();
    }
    user_home()
        .unwrap_or_default()
        .join(".config")
        .join("tabula-memory-sync")
}

pub fn load() -> Result<Config, String> {
    match std::fs::read(home().join("config.json")) {
        Ok(bytes) => {
            let mut config: Config =
                serde_json::from_slice(&bytes).map_err(|e| format!("config.json: {e}"))?;
            // Stored that way by earlier versions.
            config.folder = plain(config.folder);
            Ok(config)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
        Err(e) => Err(format!("config.json: {e}")),
    }
}

/// `canonicalize` without the `\\?\` form Windows answers with: it is what people are shown.
/// (The standard library adds it back by itself where a path is too long.)
pub fn canonical(path: &std::path::Path) -> Result<PathBuf, String> {
    std::fs::canonicalize(path)
        .map(plain)
        .map_err(|e| format!("{}: {e}", path.display()))
}

fn plain(path: PathBuf) -> PathBuf {
    let Some(rest) = path.to_str().and_then(|p| p.strip_prefix(r"\\?\")) else {
        return path;
    };
    match rest.strip_prefix(r"UNC\") {
        Some(share) => PathBuf::from(format!(r"\\{share}")),
        None => PathBuf::from(rest),
    }
}

pub fn save(name: &str, value: &impl Serialize) -> Result<(), String> {
    let dir = home();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!(".{name}.{}.tmp", random_hex(4)));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    std::io::Write::write_all(&mut options.open(&tmp).map_err(|e| e.to_string())?, &bytes)
        .map_err(|e| e.to_string())?;
    std::fs::rename(tmp, dir.join(name)).map_err(|e| e.to_string())
}

pub fn random_hex(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    getrandom::getrandom(&mut buffer).expect("the system has no randomness");
    buffer.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verbatim_prefix_is_not_shown() {
        let p = |s: &str| plain(PathBuf::from(s));
        assert_eq!(
            p(r"\\?\C:\Users\a\notes"),
            PathBuf::from(r"C:\Users\a\notes")
        );
        assert_eq!(p(r"\\?\UNC\nas\share\x"), PathBuf::from(r"\\nas\share\x"));
        assert_eq!(p("/home/a/notes"), PathBuf::from("/home/a/notes"));
    }
}

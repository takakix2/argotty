//! Keeps one folder of Markdown in step (docs/PROTOCOL.md). Nothing here prints or prompts: a
//! front end (the command in main.rs, later a window) calls these and is told what happens through [`Event`].

mod auth;
pub mod claude;
mod config;
mod folder;
mod keybox;
mod server;
mod service;
mod sync;
mod watch;
mod wire;

use base64::Engine;
use serde::Serialize;
use server::{Server, Vault};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc};

pub use auth::SignIn;
pub use config::{user_home, Slot};
pub use service::{Installed, Service};
pub use sync::{Difference, Report};

pub const DEFAULT_SERVER: &str = "https://sync.tabula.navii.online";

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
pub enum Stage {
    Receiving,
    Sending,
}

#[derive(Debug, Clone, Serialize)]
pub enum Event {
    Progress {
        stage: Stage,
        done: usize,
        total: usize,
    },
    /// A round finished.
    Synced(Report),
    /// The notice connection dropped; rounds go on.
    Offline(String),
    /// A round did not finish.
    Failed(String),
}

/// Held while something writes the record, so two processes never do at once.
pub struct Lock {
    _file: std::fs::File,
}

fn try_lock(slot: Slot) -> Result<Option<Lock>, String> {
    let dir = config::home();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = std::fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(slot.lock_file()))
        .map_err(|e| e.to_string())?;
    Ok(fs2::FileExt::try_lock_exclusive(&file)
        .ok()
        .map(|()| Lock { _file: file }))
}

fn lock(slot: Slot) -> Result<Lock, String> {
    try_lock(slot)?.ok_or_else(|| "`run` is already keeping this folder in step (to stop it: `service uninstall`, or Ctrl+C where it runs)".into())
}

pub fn signed_in_as() -> Result<Option<String>, String> {
    let config = config::load()?;
    // The local end-to-end run brings its own token.
    let test = std::env::var_os("TABULA_MEMORY_SYNC_ID_TOKEN").is_some();
    Ok((!config.refresh_token.is_empty() || test).then_some(config.email))
}

pub fn login(email: &str, password: &str, create: bool) -> Result<SignIn, String> {
    // Longer than Firebase asks: the password also locks the recovery phrase.
    if create && password.chars().count() < 12 {
        return Err("WEAK_PASSWORD".into());
    }
    let signed = auth::sign_in(email, &keybox::sign_in_secret(email, password), create)?;
    if let SignIn::Done(refresh) = &signed {
        let mut config = config::load()?;
        config.refresh_token = refresh.clone();
        config.email = email.to_string();
        config.keybox_key = keybox::key(email, password);
        config::save("config.json", &config)?;
    }
    Ok(signed)
}

/// Once, for an account made while Firebase was given the password itself: replaces it there with
/// the derived value. Every machine has to sign in again afterwards. Also the way back after
/// Firebase's own password reset, which sets the password as typed.
pub fn upgrade_password(email: &str, password: &str) -> Result<(), String> {
    auth::change_password(email, password, &keybox::sign_in_secret(email, password))
}

/// Mails a link for choosing a new password.
pub fn forgot_password(email: &str) -> Result<(), String> {
    auth::send_reset(email)
}

/// Forgets the sign-in, the recovery phrase and the record of what was synced. Files stay.
/// Fails while `run` holds the folder; an installed service is removed first.
pub fn logout() -> Result<(), String> {
    if service::state(false) != Service::NotInstalled {
        service::uninstall(&config::home())?;
    }
    let _locks = lock_all()?;
    forget()
}

/// [`logout`] for an app whose sign-in comes and goes: Claude's memory can go on where it stopped
/// (`claude_resume`) once the same account is back. Another account in between changes nothing of that.
pub fn pause() -> Result<(), String> {
    if service::state(false) != Service::NotInstalled {
        service::uninstall(&config::home())?;
    }
    let _locks = lock_all()?;
    let config = config::load_slot(Slot::Claude)?;
    if !config.vault_id.is_empty() {
        config::pause_claude(&config)?;
    }
    forget()
}

/// The account Claude's memory waits for.
pub fn paused() -> Result<Option<String>, String> {
    if configured_folder(Slot::Claude)?.is_some() {
        return Ok(None);
    }
    Ok(config::paused()?.map(|paused| paused.email))
}

/// This account is gone and will not resume. What waits for another one stays.
pub fn forget_paused(email: &str) -> Result<(), String> {
    match paused()? {
        Some(waiting) if waiting.eq_ignore_ascii_case(email) => config::forget_slot(Slot::Claude),
        _ => Ok(()),
    }
}

/// After `login`: goes on where `pause` stopped. Only ever joins what the account already holds: a new
/// vault is for the person to ask for.
pub fn claude_resume() -> Result<(), String> {
    let paused = config::paused()?.ok_or("nothing was paused")?;
    if !config::load()?.email.eq_ignore_ascii_case(&paused.email) {
        return Err("paused for another account".into());
    }
    let mut setup = setup(Slot::Claude, &paused.folder, &paused.server)?;
    if setup.needs_phrase() || !setup.joining() {
        return Err("CANNOT_RESUME".into());
    }
    setup.join_saved()
}

/// Deletes what the server holds for this account, then the account itself, then forgets it here.
/// The files on every machine stay.
pub fn delete_account(password: &str) -> Result<(), String> {
    let config = config::load()?;
    // The local end-to-end run brings its own token.
    let test = std::env::var("TABULA_MEMORY_SYNC_ID_TOKEN").ok();
    let (id_token, confirmed) = match &test {
        Some(token) => (token.clone(), true),
        None => auth::confirm(
            &config.email,
            &keybox::sign_in_secret(&config.email, password),
        )?,
    };
    if service::state(false) != Service::NotInstalled {
        service::uninstall(&config::home())?;
    }
    let _locks = lock_all()?;
    if confirmed {
        let url = match config.server.is_empty() {
            true => DEFAULT_SERVER,
            false => &config.server,
        };
        let device_id = match config.device_id.is_empty() {
            true => config::random_hex(12),
            false => config.device_id.clone(),
        };
        server::delete_account(url, &id_token, &device_id)?;
    }
    if test.is_none() {
        auth::delete_user(&id_token)?;
    }
    forget()
}

/// For an app that deletes the account itself: deletes what the server holds, with the ID token of
/// a sign-in just made, and forgets it here. The sign-in stays for the app to delete.
pub fn delete_server_data(id_token: &str) -> Result<(), String> {
    let device_id = match config::load()?.device_id {
        id if id.is_empty() => config::random_hex(12),
        id => id,
    };
    server::delete_account(DEFAULT_SERVER, id_token, &device_id)?;
    let _locks = lock_all()?;
    forget()
}

/// A worker or service just stopped may still hold a folder for a moment.
fn lock_once_free(slot: Slot) -> Result<Lock, String> {
    for _ in 0..20 {
        if let Some(lock) = try_lock(slot)? {
            return Ok(lock);
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    lock(slot)
}

fn lock_all() -> Result<[Lock; 2], String> {
    Ok([lock_once_free(Slot::Own)?, lock_once_free(Slot::Claude)?])
}

fn forget() -> Result<(), String> {
    let device_id = config::load()?.device_id;
    config::forget_slot(Slot::Own)?;
    // What waits for another account is not this one's to remove.
    if config::paused()?.is_none() {
        config::forget_slot(Slot::Claude)?;
    }
    config::save(
        "config.json",
        &config::Config {
            device_id,
            ..Default::default()
        },
    )
}

pub fn configured_folder(slot: Slot) -> Result<Option<PathBuf>, String> {
    let config = config::load_slot(slot)?;
    Ok((!config.vault_id.is_empty()).then_some(config.folder))
}

/// The two folders never hold one another: the files would be kept twice.
fn apart(slot: Slot, folder: &Path) -> Result<(), String> {
    for other in Slot::ALL.into_iter().filter(|other| *other != slot) {
        if let Some(taken) = configured_folder(other)? {
            if folder.starts_with(&taken) || taken.starts_with(folder) {
                return Err(format!(
                    "もう一方の同期フォルダと重なっています: {}",
                    taken.display()
                ));
            }
        }
    }
    Ok(())
}

/// Gathers the chosen projects' memory into one folder (claude.rs) and returns it.
pub fn claude_link(ids: &[String]) -> Result<PathBuf, String> {
    let shared = claude::projects()?.folder;
    apart(
        Slot::Claude,
        &config::canonical(&shared).unwrap_or(shared.clone()),
    )?;
    claude::link(ids)
}

/// Stops keeping Claude's memory in step. The files and the links stay.
pub fn claude_stop() -> Result<(), String> {
    let _lock = lock_once_free(Slot::Claude)?;
    config::forget_slot(Slot::Claude)
}

/// Between signing in and the first round: which folder, and a new vault or the account's one.
pub struct Setup {
    server: Server,
    vaults: Vec<Vault>,
    /// The account's recovery phrase, where this machine or the server's copy has it.
    saved: Option<String>,
    _lock: Lock,
}

pub fn setup(slot: Slot, folder: &Path, url: &str) -> Result<Setup, String> {
    let lock = lock(slot)?;
    let mut config = config::load_slot(slot)?;
    if !config.vault_id.is_empty() {
        return Err(format!("already set up for {}", config.folder.display()));
    }
    config.folder = config::canonical(folder)?;
    apart(slot, &config.folder)?;
    config.server = url.trim_end_matches('/').to_string();
    if config.device_id.is_empty() {
        config.device_id = config::random_hex(12);
    }
    let here = config.phrase.clone();
    let server = Server::new(config);
    let vaults = server.vaults()?;
    let opens_one = |phrase: &String| vaults.iter().any(|vault| label(vault, phrase).is_some());
    let saved = match Some(here).filter(|phrase| !phrase.is_empty()) {
        Some(phrase) if vaults.is_empty() || opens_one(&phrase) => Some(phrase),
        _ if vaults.is_empty() => None,
        _ => keybox::fetch(&server)?.filter(opens_one),
    };
    Ok(Setup {
        server,
        vaults,
        saved,
        _lock: lock,
    })
}

impl Setup {
    /// This folder's vault, as far as the phrase tells.
    fn vault(&self, phrase: &str) -> Option<&Vault> {
        let name = self.server.config.slot.label().as_bytes();
        self.vaults
            .iter()
            .find(|vault| label(vault, phrase).as_deref() == Some(name))
    }

    /// The account already holds this folder's vault (or may: the phrase is not known).
    pub fn joining(&self) -> bool {
        match &self.saved {
            Some(phrase) => self.vault(phrase).is_some(),
            None => !self.vaults.is_empty(),
        }
    }

    /// Its recovery phrase has to be typed: the server holds none this password opens.
    pub fn needs_phrase(&self) -> bool {
        self.saved.is_none() && !self.vaults.is_empty()
    }

    /// The account has no phrase yet: `create` will make one.
    pub fn first(&self) -> bool {
        self.saved.is_none() && self.vaults.is_empty()
    }

    /// Joins with the phrase the account already has here or on the server.
    pub fn join_saved(&mut self) -> Result<(), String> {
        let phrase = self.saved.clone().ok_or("enter the recovery phrase")?;
        self.join(&phrase).map(drop)
    }

    /// A new vault for this folder. Returns the phrase: the account's, or one made now, which then
    /// exists nowhere else but this machine.
    pub fn create(mut self) -> Result<String, String> {
        self.still_apart()?;
        let phrase = self.saved.clone().unwrap_or_else(|| config::random_hex(16));
        self.put(&phrase)?;
        Ok(phrase)
    }

    /// `false`: not the account's phrase; nothing was written.
    pub fn join(&mut self, phrase: &str) -> Result<bool, String> {
        // Before anything is written: a wrong phrase must not send a second copy of every file.
        if !self
            .vaults
            .iter()
            .any(|vault| label(vault, phrase).is_some())
        {
            return Ok(false);
        }
        self.still_apart()?;
        match self.vault(phrase) {
            Some(vault) => {
                let (vault_id, salt) = (vault.vault_id.clone(), vault.salt.clone());
                self.keep(vault_id, salt, phrase.to_string())?;
            }
            None => self.put(phrase)?,
        }
        Ok(true)
    }

    /// Again before anything is written: the other folder may have been set up since `setup`.
    fn still_apart(&self) -> Result<(), String> {
        apart(self.server.config.slot, &self.server.config.folder)
    }

    fn put(&mut self, phrase: &str) -> Result<(), String> {
        let (vault_id, salt) = (config::random_hex(16), config::random_hex(16));
        let keys = sync::Keys::of(phrase, &vault_id, &salt);
        let name = self.server.config.slot.label().as_bytes();
        let sealed =
            base64::engine::general_purpose::STANDARD.encode(wire::encrypt(&keys.content, name)?);
        self.server.put_vault(&vault_id, &salt, &sealed)?;
        self.keep(vault_id, salt, phrase.to_string())
    }

    fn keep(&mut self, vault_id: String, salt: String, phrase: String) -> Result<(), String> {
        // Read again for the refresh token, which a request above may have replaced.
        let refresh = config::load()?.refresh_token;
        let config = &mut self.server.config;
        (
            config.vault_id,
            config.salt,
            config.phrase,
            config.refresh_token,
        ) = (vault_id, salt, phrase, refresh);
        config::save_slot(config)
    }
}

/// The vault's sealed label, if this is its phrase.
fn label(vault: &Vault, phrase: &str) -> Option<Vec<u8>> {
    let keys = sync::Keys::of(phrase, &vault.vault_id, &vault.salt);
    let sealed = base64::engine::general_purpose::STANDARD
        .decode(&vault.label)
        .ok()?;
    wire::decrypt(&keys.content, &sealed).ok()
}

fn ready(slot: Slot) -> Result<(Server, sync::Keys), String> {
    let config = config::load_slot(slot)?;
    if config.vault_id.is_empty() {
        return Err("run `setup` first".into());
    }
    let keys = sync::Keys::of(&config.phrase, &config.vault_id, &config.salt);
    Ok((Server::new(config), keys))
}

pub fn sync_once(allow_mass_delete: bool, on: &mut dyn FnMut(Event)) -> Result<Report, String> {
    let _lock = lock(Slot::Own)?;
    let (server, keys) = ready(Slot::Own)?;
    keybox::deposit(&server)?;
    sync::round(&server, &keys, allow_mass_delete, on)
}

/// Keeps in step until it fails, or until `stop` is set.
pub fn run(slot: Slot, stop: Arc<AtomicBool>, on: &mut dyn FnMut(Event)) -> Result<(), String> {
    let _lock = lock(slot)?;
    let (server, keys) = ready(slot)?;
    keybox::deposit(&server)?;
    server.declare_kind()?;
    let folder = server.config.folder.clone();
    let index = || {
        if slot == Slot::Claude {
            claude::index(&folder).err()
        } else {
            None
        }
    };
    let mut problem = index();
    watch::run(server, keys, stop, &mut |event| {
        if let Event::Synced(report) = &event {
            if slot == Slot::Claude && !report.removed.is_empty() {
                problem = claude::unindex(&folder, &report.removed).err();
            }
            if report.received > 0 {
                problem = index().or(problem.take());
            }
        }
        if let Some(problem) = problem.take() {
            on(Event::Failed(problem));
        }
        on(event);
    })
}

#[derive(Debug, Serialize)]
pub struct Status {
    pub email: String,
    pub folder: PathBuf,
    pub server: String,
    pub files: usize,
    /// Unix seconds; 0: no round has finished yet.
    pub last_sync: u64,
    pub to_send: usize,
    pub to_delete: usize,
    pub conflicts: usize,
    /// Another process (`run`, or a round) is at work.
    pub busy: bool,
    /// Whether it starts by itself at login.
    pub service: Service,
}

/// From this machine only; the server is not asked. `None`: not set up.
pub fn status(slot: Slot) -> Result<Option<Status>, String> {
    let config = config::load_slot(slot)?;
    if config.vault_id.is_empty() {
        return Ok(None);
    }
    let busy = try_lock(slot)?.is_none();
    let state = sync::load_state(slot, &config.vault_id)?;
    let keys = sync::Keys::of(&config.phrase, &config.vault_id, &config.salt);
    let found = sync::compare(&config.folder, &keys, &state)?;
    Ok(Some(Status {
        files: state.files.values().filter(|r| r.sha.is_some()).count(),
        last_sync: state.last_sync,
        to_send: found.changed + found.only_here,
        to_delete: found.missing,
        conflicts: count_files(&config.folder.join(wire::CONFLICTS_DIR)),
        busy,
        service: match slot {
            Slot::Own => service::state(busy),
            Slot::Claude => Service::NotInstalled,
        },
        email: config.email,
        folder: config.folder,
        server: config.server,
    }))
}

fn count_files(dir: &Path) -> usize {
    let Ok(items) = std::fs::read_dir(dir) else {
        return 0;
    };
    items
        .flatten()
        .map(|item| match item.file_type() {
            Ok(kind) if kind.is_dir() => count_files(&item.path()),
            _ => 1,
        })
        .sum()
}

/// Makes `run` start at login, and now.
pub fn install_service() -> Result<Installed, String> {
    if configured_folder(Slot::Own)?.is_none() {
        return Err("run `setup` first".into());
    }
    if std::env::var_os("TABULA_MEMORY_SYNC_HOME").is_some() {
        return Err("unset TABULA_MEMORY_SYNC_HOME first: the service would not see it".into());
    }
    service::install(config::home())
}

pub fn launch_service() -> Result<(), String> {
    service::launch()
}

pub fn supervise_service() -> Result<(), String> {
    service::supervise(&config::home())
}

pub fn uninstall_service() -> Result<(), String> {
    if std::env::var_os("TABULA_MEMORY_SYNC_HOME").is_some() {
        return Err(
            "unset TABULA_MEMORY_SYNC_HOME first: the service uses the usual settings".into(),
        );
    }
    service::uninstall(&config::home())
}

/// Which side wins where a new folder differs from what was synced.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Keep {
    /// The folder: its differences are sent, and what it lacks is deleted everywhere.
    Folder,
    /// The synced files: they are received over the folder's (which are set aside as conflicts);
    /// what only the folder has is sent. Nothing is deleted.
    Synced,
}

fn new_folder(config: &config::Config, folder: &Path) -> Result<PathBuf, String> {
    if config.vault_id.is_empty() {
        return Err("run `setup` first".into());
    }
    let folder = config::canonical(folder)?;
    if folder == config.folder {
        return Err(format!("{} is already the folder", folder.display()));
    }
    apart(Slot::Own, &folder)?;
    Ok(folder)
}

/// What another folder holds, compared with what was last synced. Changes nothing.
pub fn compare_folder(folder: &Path) -> Result<Difference, String> {
    let config = config::load()?;
    let folder = new_folder(&config, folder)?;
    let keys = sync::Keys::of(&config.phrase, &config.vault_id, &config.salt);
    let state = sync::load_state(Slot::Own, &config.vault_id)?;
    sync::compare(&folder, &keys, &state)
}

/// Keeps `folder` in step from now on. An installed service is stopped for the change and started again.
pub fn change_folder(folder: &Path, keep: Keep) -> Result<PathBuf, String> {
    let folder = new_folder(&config::load()?, folder)?;
    let restart = service::state(false) != Service::NotInstalled;
    if restart {
        service::uninstall(&config::home())?;
    }
    let changed = || {
        let _lock = lock(Slot::Own)?;
        let mut config = config::load()?;
        if keep == Keep::Synced {
            // The record first: cut off here, the old folder merely receives everything again.
            let fresh = sync::State {
                vault_id: config.vault_id.clone(),
                ..Default::default()
            };
            config::save("state.json", &fresh)?;
        }
        config.folder = folder.clone();
        config::save("config.json", &config)
    };
    // Just stopped, it may still hold the lock for a moment.
    let mut result = changed();
    for _ in 0..20 {
        if result.is_ok() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
        result = changed();
    }
    if restart {
        service::install(config::home())?;
    }
    result.map(|()| folder)
}

/// Shown again for the next machine.
pub fn recovery_phrase() -> Result<String, String> {
    Ok(config::load()?.phrase)
}

/// Versions set aside, relative to the folder.
pub fn conflicts(slot: Slot) -> Result<Vec<String>, String> {
    fn walk(dir: &Path, prefix: &str, out: &mut Vec<String>) {
        let Ok(items) = std::fs::read_dir(dir) else {
            return;
        };
        for item in items.flatten() {
            let name = format!("{prefix}{}", item.file_name().to_string_lossy());
            match item.file_type() {
                Ok(kind) if kind.is_dir() => walk(&item.path(), &format!("{name}/"), out),
                _ => out.push(name),
            }
        }
    }
    let mut out = Vec::new();
    if let Some(folder) = configured_folder(slot)? {
        walk(&folder.join(wire::CONFLICTS_DIR), "", &mut out);
    }
    out.sort();
    Ok(out)
}

pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// `f` over `items` on up to `at_once` threads; results in the order of `items`.
/// `each` runs on the caller's thread as each one finishes.
fn parallel<T: Sync, R: Send>(
    items: &[T],
    at_once: usize,
    f: impl Fn(&T) -> R + Sync,
    mut each: impl FnMut(),
) -> Vec<R> {
    let next = AtomicUsize::new(0);
    let mut results: Vec<Option<R>> = items.iter().map(|_| None).collect();
    std::thread::scope(|scope| {
        let (send, receive) = mpsc::channel();
        for _ in 0..at_once.min(items.len()) {
            let (send, next, f) = (send.clone(), &next, &f);
            scope.spawn(move || loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(item) = items.get(i) else { break };
                if send.send((i, f(item))).is_err() {
                    break;
                }
            });
        }
        drop(send);
        for (i, result) in receive {
            results[i] = Some(result);
            each();
        }
    });
    results
        .into_iter()
        .map(|r| r.expect("every item was run"))
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn parallel_keeps_the_order() {
        let items: Vec<u64> = (0..50).collect();
        let mut seen = 0;
        let doubled = super::parallel(
            &items,
            8,
            |n| {
                std::thread::sleep(std::time::Duration::from_millis(50 - n));
                n * 2
            },
            || seen += 1,
        );
        assert_eq!(doubled, items.iter().map(|n| n * 2).collect::<Vec<_>>());
        assert_eq!(seen, 50);
    }
}

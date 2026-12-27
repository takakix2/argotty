//! Claude Code keeps each project's memory in `~/.claude/projects/<name>/memory`, and the name is made
//! from the project's path, so it differs between machines. One folder of this machine's choosing holds
//! the notes, and each project that is to share them gets a link to it in that place.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::{config, folder};

#[derive(Debug, Serialize)]
pub struct Projects {
    /// The one folder: where existing links already lead, or `~/Claude_memory/memory`.
    pub folder: PathBuf,
    pub projects: Vec<Project>,
}

#[derive(Debug, Serialize)]
pub struct Project {
    pub id: String,
    /// The project's name without this machine's home directory in it.
    pub name: String,
    pub notes: usize,
    pub state: State,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Separate,
    /// Already leads to the one folder.
    Linked,
    /// A link to somewhere else: someone's own arrangement, left alone.
    Elsewhere,
}

struct Places {
    home: PathBuf,
    claude: PathBuf,
}

impl Places {
    fn of_this_machine() -> Result<Self, String> {
        let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
            .map(PathBuf::from)
            .ok_or("no home directory")?;
        let claude =
            std::env::var_os("CLAUDE_CONFIG_DIR").map_or_else(|| home.join(".claude"), Into::into);
        Ok(Self { home, claude })
    }

    fn ids(&self) -> Vec<String> {
        let Ok(items) = std::fs::read_dir(self.claude.join("projects")) else {
            return Vec::new();
        };
        items
            .flatten()
            .filter(|item| item.path().is_dir())
            .filter_map(|item| item.file_name().into_string().ok())
            .collect()
    }

    fn memory(&self, id: &str) -> PathBuf {
        self.claude.join("projects").join(id).join("memory")
    }

    fn shared(&self) -> PathBuf {
        let mut ids = self.ids();
        ids.sort();
        ids.iter()
            .map(|id| self.memory(id))
            .filter(|path| is_link(path))
            .find_map(|path| config::canonical(&path).ok())
            .unwrap_or_else(|| self.home.join("Claude_memory").join("memory"))
    }

    fn state(&self, id: &str, shared: &Path) -> State {
        let memory = self.memory(id);
        if !is_link(&memory) {
            State::Separate
        } else if same(&memory, shared) {
            State::Linked
        } else {
            State::Elsewhere
        }
    }

    fn name(&self, id: &str) -> String {
        let home = encoded(&self.home);
        match id.strip_prefix(&home) {
            Some("") => "ホームフォルダ".into(),
            Some(rest) => rest.trim_start_matches('-').to_string(),
            None => id.to_string(),
        }
    }

    fn projects(&self) -> Projects {
        let folder = self.shared();
        let mut projects: Vec<Project> = self
            .ids()
            .into_iter()
            .map(|id| Project {
                name: self.name(&id),
                notes: folder::scan(&self.memory(&id)).map_or(0, |found| found.len()),
                state: self.state(&id, &folder),
                id,
            })
            .collect();
        projects.sort_by(|a, b| b.notes.cmp(&a.notes).then_with(|| a.name.cmp(&b.name)));
        Projects { folder, projects }
    }

    fn link(&self, ids: &[String], stamp: &str) -> Result<PathBuf, String> {
        let shared = self.shared();
        std::fs::create_dir_all(&shared).map_err(|e| e.to_string())?;
        let known = self.ids();
        for id in ids {
            if !known.contains(id) {
                return Err(format!("no such project: {id}"));
            }
            match self.state(id, &shared) {
                State::Linked => continue,
                State::Elsewhere => {
                    return Err(format!("{} は別の場所にリンクされています", self.name(id)))
                }
                State::Separate => {}
            }
            let memory = self.memory(id);
            let aside = memory.with_file_name(format!("memory.before-sync-{stamp}"));
            let had = memory.exists();
            if had {
                // Copied first and moved aside afterwards: the originals stay whole whatever fails.
                gather(&memory, &shared, &self.name(id)).map_err(|e| e.to_string())?;
                std::fs::rename(&memory, &aside).map_err(|e| e.to_string())?;
            }
            if let Err(e) = make_link(&shared, &memory) {
                if had {
                    let _ = std::fs::rename(&aside, &memory);
                }
                return Err(format!("{}: {e}", memory.display()));
            }
        }
        config::canonical(&shared)
    }
}

pub fn projects() -> Result<Projects, String> {
    Ok(Places::of_this_machine()?.projects())
}

/// Returns the one folder, which is what to keep in step.
pub fn link(ids: &[String]) -> Result<PathBuf, String> {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    Places::of_this_machine()?.link(ids, &stamp)
}

/// Claude finds a note through `MEMORY.md`, which is not synced: a line is added for every note no
/// `MEMORY*.md` mentions, so that one written on another machine can be found. Returns how many.
pub fn index(folder: &Path) -> Result<usize, String> {
    let found = folder::scan(folder)?;
    // `scan` leaves the index files out.
    let mut mentioned = String::new();
    for item in std::fs::read_dir(folder)
        .map_err(|e| e.to_string())?
        .flatten()
    {
        if folder::ignored(&item.file_name().to_string_lossy()) {
            mentioned += &std::fs::read_to_string(item.path()).unwrap_or_default();
        }
    }
    let lines: Vec<String> = found
        .keys()
        .filter(|rel| !mentioned.contains(&format!("({rel})")))
        .map(|rel| {
            entry(
                rel,
                &std::fs::read_to_string(folder.join(rel)).unwrap_or_default(),
            )
        })
        .collect();
    if lines.is_empty() {
        return Ok(0);
    }
    let path = folder.join("MEMORY.md");
    let mut text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.to_string()),
    };
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    for line in &lines {
        text += line;
        text.push('\n');
    }
    folder::write(&path, text.as_bytes())?;
    Ok(lines.len())
}

/// Takes the line of each removed note out of `MEMORY.md`: only a line that lists that one note
/// (`- [title](file.md) …`). Lines that list several, and links to notes that never were, stay.
pub fn unindex(folder: &Path, removed: &[String]) -> Result<(), String> {
    let path = folder.join("MEMORY.md");
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    let lists_removed = |line: &str| {
        line.starts_with("- [")
            && line.matches("](").count() == 1
            && removed
                .iter()
                .any(|rel| line.contains(&format!("]({rel})")))
    };
    let kept: String = text
        .split_inclusive('\n')
        .filter(|line| !lists_removed(line))
        .collect();
    if kept != text {
        folder::write(&path, kept.as_bytes())?;
    }
    Ok(())
}

/// The note's line in the index, from its frontmatter.
fn entry(rel: &str, note: &str) -> String {
    let header = note
        .strip_prefix("---")
        .and_then(|rest| rest.split_once("\n---"))
        .map_or("", |(header, _)| header);
    let field = |key: &str| {
        header
            .lines()
            .find_map(|line| line.strip_prefix(key)?.strip_prefix(':'))
            .map(|value| value.trim().trim_matches(['"', '\'']).to_string())
            .filter(|value| !value.is_empty())
    };
    let title = field("name").unwrap_or_else(|| rel.trim_end_matches(".md").to_string());
    match field("description") {
        Some(about) => format!("- [{title}]({rel}) — {about}"),
        None => format!("- [{title}]({rel})"),
    }
}

/// Copies into the one folder. A file that differs from one already there is kept beside it under the
/// project's name; the index of the folder stays, and a first one is taken over.
fn gather(from: &Path, to: &Path, from_name: &str) -> std::io::Result<()> {
    for item in std::fs::read_dir(from)? {
        let item = item?;
        let kind = item.file_type()?;
        let (source, mut target) = (item.path(), to.join(item.file_name()));
        if kind.is_dir() {
            std::fs::create_dir_all(&target)?;
            gather(&source, &target, from_name)?;
        } else if kind.is_file() {
            if target.exists() {
                let index = folder::ignored(&item.file_name().to_string_lossy());
                if index || std::fs::read(&source)? == std::fs::read(&target)? {
                    continue;
                }
                target = beside(&target, from_name);
            }
            std::fs::copy(&source, &target)?;
        }
    }
    Ok(())
}

fn beside(target: &Path, from_name: &str) -> PathBuf {
    let part = |p: Option<&std::ffi::OsStr>| p.unwrap_or_default().to_string_lossy().into_owned();
    let (stem, ext) = (part(target.file_stem()), part(target.extension()));
    let label: String = from_name
        .chars()
        .map(|c| if "/\\:*?\"<>|".contains(c) { '-' } else { c })
        .collect();
    let mut taken = BTreeSet::new();
    (1..)
        .map(|n| {
            let number = if n == 1 {
                String::new()
            } else {
                format!(" {n}")
            };
            target.with_file_name(format!("{stem} ({label}{number}).{ext}"))
        })
        .find(|path| !path.exists() && taken.insert(path.clone()))
        .expect("some number is free")
}

/// As Claude Code names a project's directory: everything but ASCII letters and digits becomes `-`.
fn encoded(path: &Path) -> String {
    path.to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

fn is_link(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.is_symlink())
}

fn same(a: &Path, b: &Path) -> bool {
    matches!((config::canonical(a), config::canonical(b)), (Ok(a), Ok(b)) if a == b)
}

#[cfg(unix)]
fn make_link(to: &Path, at: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(to, at)
}

/// A junction: unlike a symlink it needs no special rights.
#[cfg(windows)]
fn make_link(to: &Path, at: &Path) -> std::io::Result<()> {
    junction::create(to, at)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn read(path: &Path) -> String {
        std::fs::read_to_string(path).unwrap()
    }

    #[test]
    fn projects_come_to_share_one_folder() {
        let home = std::env::temp_dir().join(format!("tms-claude-{}", config::random_hex(6)));
        let places = Places {
            claude: home.join(".claude"),
            home: home.clone(),
        };
        let (work, other) = (
            format!("{}-dev", encoded(&home)),
            format!("{}-other", encoded(&home)),
        );
        let note = "---\nname: a\ndescription: \"about a\"\n---\nbody\n";
        put(&places.memory(&work).join("a.md"), note);
        put(&places.memory(&work).join("same.md"), "same");
        put(
            &places.memory(&work).join("MEMORY.md"),
            "- [a](a.md) — mine\n",
        );
        put(&places.memory(&other).join("a.md"), "another a");
        put(&places.memory(&other).join("same.md"), "same");
        put(&places.memory(&other).join("MEMORY.md"), "- [x](x.md)\n");

        let before = places.projects();
        assert_eq!(before.projects.iter().map(|p| p.notes).sum::<usize>(), 4);
        assert_eq!(before.projects[0].name, "dev");

        let shared = places.link(&[work.clone(), other.clone()], "t").unwrap();
        assert_eq!(read(&shared.join("a.md")), note);
        assert_eq!(read(&shared.join("a (other).md")), "another a");
        assert!(!shared.join("same (other).md").exists());
        assert_eq!(read(&shared.join("MEMORY.md")), "- [a](a.md) — mine\n");
        // Both read the same files now, and what they had is still there.
        assert_eq!(read(&places.memory(&other).join("a.md")), note);
        let aside = places.memory(&other).with_file_name("memory.before-sync-t");
        assert_eq!(read(&aside.join("a.md")), "another a");
        assert!(places
            .projects()
            .projects
            .iter()
            .all(|p| p.state == State::Linked));
        // Again: nothing to do.
        places.link(&[work, other], "u").unwrap();
        assert!(!aside.with_file_name("memory.before-sync-u").exists());

        // The note that came in without a line gets one, once.
        assert_eq!(index(&shared).unwrap(), 2);
        assert_eq!(index(&shared).unwrap(), 0);
        let listed = read(&shared.join("MEMORY.md"));
        assert!(listed.contains("- [a (other)](a (other).md)\n"), "{listed}");
        assert!(listed.starts_with("- [a](a.md) — mine\n"));
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_removed_note_loses_its_own_line_only() {
        let folder = std::env::temp_dir().join(format!("tms-unindex-{}", config::random_hex(6)));
        let index = folder.join("MEMORY.md");
        put(
            &index,
            "# x\r\n- [a](a.md) — gone\r\n- [a](a.md)・[b](b.md)\n- [c](c.md) — not written yet\n- [d](sub/a.md)\n",
        );
        unindex(&folder, &["a.md".into()]).unwrap();
        assert_eq!(
            read(&index),
            "# x\r\n- [a](a.md)・[b](b.md)\n- [c](c.md) — not written yet\n- [d](sub/a.md)\n"
        );
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_line_comes_from_the_frontmatter() {
        assert_eq!(
            entry("x.md", "---\nname: x-y\ndescription: \"why\"\n---\n"),
            "- [x-y](x.md) — why"
        );
        assert_eq!(entry("sub/x.md", "no header"), "- [sub/x](sub/x.md)");
    }
}

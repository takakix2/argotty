//! How to use Argotty's board and space, written into a repository for the agents that work there.
//!
//! The guide is the one copy of its text: `argotty-board guide` / `argotty-space guide` print it, the app
//! writes it into a repository's `AGENTS.md` (or `CLAUDE.md`), and a boot hook can print it with the CLI. Written
//! once, it cannot drift between them. It travels with a clone, so every machine and every agent (not only the one
//! whose home has a hook) reads it.
//!
//! English: it lands in repositories of any language, and agents read English.
//! Fenced by markers, so it is added once: a file that already has the start marker is left alone.
//!
//! Read by the `argotty-board` and `argotty-space` CLIs with `#[path]` — keep it free of `tauri` and the config.

use std::path::{Path, PathBuf};

/// One guide: its fenced section and the start marker that says it is already there.
#[derive(Debug, PartialEq, Eq)]
pub struct Guide {
    /// What the page asks for (`"board"` / `"space"`), and what a refusal names.
    pub name: &'static str,
    /// The start marker. The rest of that line says how to take the block out.
    pub start: &'static str,
    pub end: &'static str,
    /// The section, markers included. `\n` line ends; [`with_guide`] follows the file's own.
    pub text: &'static str,
}

pub const ARGOTTY: Guide = Guide {
    name: "argotty",
    start: "<!-- argotty:guide",
    end: "<!-- /argotty:guide -->",
    text: "<!-- argotty:guide — added by Argotty; delete through the closing marker to take it out -->
## Argotty

When you run inside an Argotty pane, two things beside the pane are yours to use: the board (`$ARGOTTY_PANE` is
set) and the space (`$ARGOTTY_SPACE` is set). Outside Argotty, skip this section.

### The board

The board beside the pane shows your pane's section of `~/.argo/BOARD.md`. Output scrolls away; the board stays where the person can see it.

- At each phase of long work, write what you are doing now, what comes next and what you need from the person:
  `argotty-board set` replaces your section with stdin (state, not a log). `get` prints it, `clear` empties it.
- Put a command for the person to run in a fenced `sh` block: the board gives it a Copy button.
- A fenced `mermaid` block is drawn as a diagram, in the colours of the terminal. The board is narrow: prefer
  `flowchart TD` and short labels. A diagram that loads outside images or styles is left as text.
- Show a picture you made (a screenshot, a render) instead of only naming its file: `![what it is](/full/path.png)`,
  with the path in `<...>` if it has spaces. PNG, JPEG, WebP or GIF on this computer; nothing is loaded from the web.
- Never ask for a key or token in the chat: run `argotty-board take --ask \"<which key>\" --into <path>` (or
  `--stdout | <command>`) and ask the person to paste it on the board. The value never goes into the board file.

### The space

Assets that do not belong in git (screenshots, store images, mockups) live in the Argotty space: a folder Argotty
keeps the same on all of the person's devices, usually with one folder per app. Inside an Argotty pane its full
path is `$ARGOTTY_SPACE`.

- When the person says an asset is in the space, find it with `argotty-space ls` before searching elsewhere, and
  never make a new one in its place.
- A file listed as `not downloaded` is not on this device yet, and not in the folder either: run
  `argotty-space get <path>`. It waits until Argotty fetches it and prints the full path. Then read it.
- To hand a file to the person's other devices: `argotty-space put <file> --as <folder>/<name>`. Do not rename or
  remove what is already there unless asked: a change reaches every device.
- Never put keys, tokens or other secrets in the space.
- Colour schemes for Argotty are `$ARGOTTY_SPACE/argotty/themes/<name>.toml` (`background`, `foreground`,
  `cursor-color` and a `[palette]` of `black` ... `bright-white`). Argotty repaints as soon as one is written.
  Name it without spaces (`SolarizedDark.toml`, not `Solarized Dark.toml`): the name is typed in shells.
- Screen effects and live backgrounds are `$ARGOTTY_SPACE/argotty/effects/<name>.toml` (name in lower case,
  digits and `-`): `type` is `effect` or `backdrop` (a quoted string), plus values only, no code or CSS. An effect takes
  `scanline`, `scanlineSize`, `mask`, `maskSize`, `vignette`, `tint`, `tintColor`; a backdrop takes `shape`
  (`petal`, `dot`, `streak`), `color`, `count`, `size`, `duration`, `drift`, `spin`, `opacity`, and can bring a
  picture: `image` (a file name in `$ARGOTTY_SPACE/argotty/backgrounds/`) and `dim` (0 to 1, darkens the picture
  only). The person chooses it in Settings.
- Profiles are `$ARGOTTY_SPACE/argotty/profiles/<name>.toml` (an `[appearance]` table). Each computer picks
  one in Settings; a change to the picked one shows at once.
<!-- /argotty:guide -->",
};

/// The guide a page asks for by name.
pub fn by_name(name: &str) -> Option<&'static Guide> {
    [&ARGOTTY].into_iter().find(|g| g.name == name)
}

/// Whether the text already carries the guide.
pub fn has_guide(guide: &Guide, text: &str) -> bool {
    text.contains(guide.start)
}

/// Where a guide goes in a repository: `AGENTS.md` if it exists, else `CLAUDE.md` if it exists, else a new
/// `AGENTS.md`. The flag says whether the file exists.
pub fn target(root: &Path) -> (PathBuf, bool) {
    let agents = root.join("AGENTS.md");
    if agents.is_file() {
        return (agents, true);
    }
    let claude = root.join("CLAUDE.md");
    if claude.is_file() {
        return (claude, true);
    }
    (agents, false)
}

/// The text with the guide appended after one blank line, in the file's own line ends (CRLF stays CRLF).
pub fn with_guide(guide: &Guide, text: &str) -> String {
    let crlf = text.contains("\r\n");
    let section = if crlf { guide.text.replace('\n', "\r\n") } else { guide.text.to_string() };
    let nl = if crlf { "\r\n" } else { "\n" };
    let body = text.trim_end_matches(['\r', '\n']);
    if body.is_empty() {
        format!("{section}{nl}")
    } else {
        format!("{body}{nl}{nl}{section}{nl}")
    }
}

/// What writing would do, for the person to see first.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub file: String,
    pub exists: bool,
    pub has_guide: bool,
    pub section: String,
}

pub fn plan(guide: &Guide, root: &Path) -> Result<Plan, String> {
    let (file, exists) = target(root);
    let has = exists && has_guide(guide, &read(&file)?);
    Ok(Plan { file: file.display().to_string(), exists, has_guide: has, section: guide.text.to_string() })
}

/// Appends the guide to the target file (atomically). Refuses when it is already there, so it is never added twice.
pub fn write(guide: &Guide, root: &Path) -> Result<PathBuf, String> {
    let (file, exists) = target(root);
    let text = if exists { read(&file)? } else { String::new() };
    if has_guide(guide, &text) {
        return Err(format!("{} already has the {} section", file.display(), guide.name));
    }
    crate::atomic_io::write_atomic(&file, with_guide(guide, &text).as_bytes())
        .map_err(|e| format!("{}: {e}", file.display()))?;
    Ok(file)
}

fn read(file: &Path) -> Result<String, String> {
    std::fs::read_to_string(file).map_err(|e| format!("{}: {e}", file.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("argotty-repo-guide-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn each_guide_is_fenced_and_english() {
        for g in [&ARGOTTY] {
            assert!(g.text.starts_with(g.start), "{}", g.name);
            assert!(g.text.ends_with(g.end), "{}", g.name);
            assert!(g.text.chars().all(|c| c.is_ascii() || c == '—'), "the {} section is English", g.name);
            assert_eq!(by_name(g.name), Some(g));
        }
        assert!(ARGOTTY.text.contains("argotty-board set"));
        assert!(ARGOTTY.text.contains("take --ask"));
        assert!(ARGOTTY.text.contains("$ARGOTTY_SPACE"));
        assert!(ARGOTTY.text.contains("argotty-space get"));
        assert!(ARGOTTY.text.contains("### The board") && ARGOTTY.text.contains("### The space"));
        assert_eq!(by_name("nope"), None);
    }

    /// The space's guide quotes the word `ls` prints for a file that is not here; if `ls` changes it, this goes red.
    #[test]
    fn the_space_guide_says_what_ls_prints() {
        let ls = include_str!("../board-cli/src/space_main.rs");
        assert!(ls.contains("(not downloaded: argotty-space get"));
        assert!(ARGOTTY.text.contains("`not downloaded`"));
    }

    #[test]
    fn agents_md_comes_first_then_claude_md_then_a_new_agents_md() {
        let r = temp_root("target");
        assert_eq!(target(&r), (r.join("AGENTS.md"), false));
        std::fs::write(r.join("CLAUDE.md"), "x").unwrap();
        assert_eq!(target(&r), (r.join("CLAUDE.md"), true));
        std::fs::write(r.join("AGENTS.md"), "y").unwrap();
        assert_eq!(target(&r), (r.join("AGENTS.md"), true));
    }

    #[test]
    fn appending_keeps_the_text_and_its_line_ends() {
        let g = ARGOTTY.text;
        assert_eq!(with_guide(&ARGOTTY, ""), format!("{g}\n"));
        assert_eq!(with_guide(&ARGOTTY, "# Repo\n\nText\n\n\n"), format!("# Repo\n\nText\n\n{g}\n"));
        let crlf = with_guide(&ARGOTTY, "# Repo\r\n");
        assert!(crlf.starts_with("# Repo\r\n\r\n<!-- argotty:guide"));
        assert!(!crlf.replace("\r\n", "").contains('\n'), "every line end is CRLF");
    }

    #[test]
    fn it_is_written_once() {
        let r = temp_root("once");
        std::fs::write(r.join("CLAUDE.md"), "# Repo\n").unwrap();
        assert!(!plan(&ARGOTTY, &r).unwrap().has_guide);
        assert_eq!(write(&ARGOTTY, &r).unwrap(), r.join("CLAUDE.md"));
        let after = std::fs::read_to_string(r.join("CLAUDE.md")).unwrap();
        assert_eq!(after, format!("# Repo\n\n{}\n", ARGOTTY.text));
        assert!(plan(&ARGOTTY, &r).unwrap().has_guide);
        assert!(write(&ARGOTTY, &r).unwrap_err().contains("already has the argotty section"));
        assert_eq!(std::fs::read_to_string(r.join("CLAUDE.md")).unwrap(), after, "the refusal changed nothing");
    }

    #[test]
    fn a_repository_without_either_file_gets_a_new_agents_md() {
        let r = temp_root("new");
        assert_eq!(write(&ARGOTTY, &r).unwrap(), r.join("AGENTS.md"));
        assert_eq!(std::fs::read_to_string(r.join("AGENTS.md")).unwrap(), format!("{}\n", ARGOTTY.text));
    }
}

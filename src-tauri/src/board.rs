//! The board: one file, `~/.argo/BOARD.md`, with a section for every pane. The sidebar shows the section
//! of the pane it follows (`src/board.ts`; sections and headings are handled in `src/boardDoc.ts`).
//!
//! - Nothing is placed in a repository.
//! - Argotty keeps the section headings (number and location); people and agents write the content. The
//!   `<!-- pane:<id> -->` at the end of a heading ties a section to its pane.
//! - Each pane's shell gets `ARGOTTY_PANE` (that id) and `ARGOTTY_BOARD` (the file), see `pty.rs`.
//!
//! Writes can collide, so `board_save` returns `conflict` without writing when the file changed since it
//! was read, and the page retries.
//!
//! Pane ids (`shell-N`) are unique only within one process, so each running instance takes a seat
//! ([`slot`]: a lock on the lowest free `~/.argo/.board-slot-<k>.lock`, held until exit). Markers from
//! seat 2 on are `shell-N@k` ([`pane_marker`]), and an instance only edits its own. After a crash the next
//! instance inherits the seat and cleans up.
//!
//! [`render`] shows raw HTML as text and turns an image into a marker with its path; the page draws only
//! local files (`board_image.rs`) and opens only `http(s)` links.
//!
//! File IO and seats are in `board_store.rs`, which the CLI also uses.
use std::fs::File;
use std::path::PathBuf;
use std::sync::OnceLock;

use pulldown_cmark::{html, Event, Options, Parser, Tag, TagEnd};

pub use crate::board_store::pane_marker;
use crate::board_store::{load_from, save_to, stamp_of, take_slot, BoardDoc, BOARD_FILE};

/// `~/.argo/BOARD.md` (next to `config.toml`).
pub fn board_file() -> Option<PathBuf> {
    crate::config::argo_config_dir().map(|d| d.join(BOARD_FILE))
}

static SLOT: OnceLock<(u32, Option<File>)> = OnceLock::new();

/// This instance's seat (taken when first asked for, held until the process ends).
pub fn slot() -> u32 {
    SLOT.get_or_init(|| match crate::config::argo_config_dir() {
        Some(dir) => take_slot(&dir),
        None => (1, None),
    })
    .0
}

#[tauri::command]
pub fn board_slot() -> u32 {
    slot()
}

/// Markdown to HTML. Raw HTML is turned into text. An image becomes
/// `<span class="board-image" data-path="…">alt text</span>`; the page (`boardImage.ts`) turns it into a
/// picture, and it stays text if it cannot be shown.
pub fn render(markdown: &str) -> String {
    let options = Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    let events = Parser::new_ext(markdown, options).filter_map(|event| match event {
        // push_html escapes `Event::Text`, so tags have no effect.
        Event::Html(raw) | Event::InlineHtml(raw) => {
            // Section markers (`<!-- pane:… -->`) are hidden; other raw HTML is shown as text.
            if raw.trim_start().starts_with("<!--") && raw.trim_end().ends_with("-->") {
                None
            } else {
                Some(Event::Text(raw))
            }
        }
        Event::Start(Tag::HtmlBlock) | Event::End(TagEnd::HtmlBlock) => None,
        Event::Start(Tag::Image { dest_url, .. }) => {
            let path = dest_url.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;").replace('>', "&gt;");
            Some(Event::InlineHtml(format!("<span class=\"board-image\" data-path=\"{path}\">").into()))
        }
        Event::End(TagEnd::Image) => Some(Event::InlineHtml("</span>".into())),
        other => Some(other),
    });
    let mut out = String::new();
    html::push_html(&mut out, events);
    out
}

#[tauri::command]
pub async fn board_load() -> Option<BoardDoc> {
    let path = board_file()?;
    tauri::async_runtime::spawn_blocking(move || load_from(&path))
        .await
        .ok()
}

#[tauri::command]
pub async fn board_save(text: String, expect: String) -> Result<String, String> {
    let path = board_file().ok_or("no home")?;
    tauri::async_runtime::spawn_blocking(move || save_to(&path, &text, &expect))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn board_stamp() -> String {
    let Some(path) = board_file() else {
        return String::new();
    };
    tauri::async_runtime::spawn_blocking(move || stamp_of(&path))
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub fn board_render(markdown: String) -> String {
    render(&markdown)
}

/// The bytes of one board image (`board_image.rs`), or a reason word (`remote` / `relative` / `missing` / …).
#[tauri::command]
pub async fn board_image(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let file = crate::board_image::resolve(&path, crate::config::home_dir().as_deref())?;
        crate::board_image::read(&file)
    })
    .await
    .map_err(|e| e.to_string())?
    .map(tauri::ipc::Response::new)
    .map_err(str::to_owned)
}

/// Stamps of the images shown (the page redraws when they change). Unreadable spellings give an empty string.
#[tauri::command]
pub async fn board_image_stamps(paths: Vec<String>) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = crate::config::home_dir();
        let of = |p: &String| crate::board_image::resolve(p, home.as_deref()).map(|f| crate::board_image::stamp(&f));
        paths.iter().map(|p| of(p).unwrap_or_default()).collect()
    })
    .await
    .unwrap_or_default()
}

/// The handoff folder (`~/.argo/handoff/`, `board_handoff.rs`).
fn handoff_dir() -> Option<PathBuf> {
    board_file().map(|f| crate::board_handoff::dir_for_board(&f))
}

/// The pane's handoff state (asked / pasted / taken). The secret itself is not returned.
#[tauri::command]
pub fn board_handoff_state(pane: String) -> crate::board_handoff::HandoffState {
    handoff_dir().map(|d| crate::board_handoff::state(&d, &pane)).unwrap_or_default()
}

/// Stores the secret pasted into the box (`not-asked` if nothing was requested).
#[tauri::command]
pub fn board_handoff_put(pane: String, value: String) -> Result<(), String> {
    crate::board_handoff::put(&handoff_dir().ok_or("no home")?, &pane, &value)
}

/// The person declined.
#[tauri::command]
pub fn board_handoff_decline(pane: String) -> Result<(), String> {
    crate::board_handoff::decline(&handoff_dir().ok_or("no home")?, &pane)
}

fn guide(name: &str) -> Result<&'static crate::repo_guide::Guide, String> {
    crate::repo_guide::by_name(name).ok_or_else(|| format!("no guide named {name}"))
}

/// What writing the board / space usage into a repository would put where (`repo_guide.rs`). `guide` is
/// `"board"` / `"space"`. `None` if the pane is outside a repository.
/// This is for showing the person before writing; it writes nothing.
#[tauri::command]
pub async fn repo_guide_plan(guide: String, cwd: String) -> Result<Option<crate::repo_guide::Plan>, String> {
    let g = self::guide(&guide)?;
    tauri::async_runtime::spawn_blocking(move || match crate::git_view::repo_root(&cwd) {
        Some(root) => crate::repo_guide::plan(g, std::path::Path::new(&root)).map(Some),
        None => Ok(None),
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Writes after the person has seen it and pressed the button. Refuses if already present (no
/// duplicates). Returns the file written.
#[tauri::command]
pub async fn repo_guide_write(guide: String, cwd: String) -> Result<String, String> {
    let g = self::guide(&guide)?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = crate::git_view::repo_root(&cwd).ok_or("not in a git repository")?;
        crate::repo_guide::write(g, std::path::Path::new(&root)).map(|p| p.display().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Raw HTML comes out as text (tags have no effect).
    #[test]
    fn raw_html_is_shown_as_text() {
        let out = render("hi <script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n");
        assert!(!out.contains("<script>"), "{out}");
        assert!(!out.contains("<img"), "{out}");
        assert!(out.contains("&lt;script&gt;"), "{out}");
    }

    /// Section markers are hidden (HTML comments only).
    #[test]
    fn the_pane_marker_is_hidden() {
        let out = render("## ② ~/dev <!-- pane:shell-3 -->\n\nbody\n");
        assert!(!out.contains("pane:shell-3"), "{out}");
        assert!(out.contains("② ~/dev"), "{out}");
    }

    /// The board's head (`DEFAULT_HEAD` in `boardDoc.ts`: a one-line comment at the start) shows nothing.
    #[test]
    fn a_one_line_comment_block_renders_nothing() {
        let out = render("<!-- argotty board: an agent writes in pane:$ARGOTTY_PANE -->\n\n## ① ~ <!-- pane:shell-1 -->\n");
        assert!(!out.contains("argotty board"), "{out}");
        assert!(out.contains("① ~"), "{out}");
    }

    /// The real head (`DEFAULT_HEAD`, a long single line describing the CLI) shows nothing either. With a
    /// newline in it pulldown-cmark would pass it line by line, no line would both start with `<!--` and
    /// end with `-->`, and it would appear as text. A `-->` in the middle does not break it, since only the
    /// line's ends are checked.
    #[test]
    fn the_real_default_head_renders_nothing() {
        let out = render(crate::board_doc::DEFAULT_HEAD);
        assert_eq!(out.trim(), "", "{out}");
    }

    /// Images are not turned into `<img>` (the WebView would fetch them itself): only a path marker and the alt text.
    #[test]
    fn images_become_a_marked_text() {
        let out = render("![a *cat*](/tmp/a.png)");
        assert!(!out.contains("<img"), "{out}");
        assert!(out.contains("<span class=\"board-image\" data-path=\"/tmp/a.png\">a <em>cat</em></span>"), "{out}");
    }

    /// An image path cannot break out of its attribute or tag.
    #[test]
    fn an_image_path_cannot_leave_its_attribute() {
        let out = render("![x](</a\"><script>alert(1)</script>.png>)\n\n![y](</b\" onclick=\"z>)\n");
        assert!(!out.contains("<script>"), "{out}");
        assert!(!out.contains("\" onclick=\""), "{out}");
    }

    #[test]
    fn tables_and_task_lists() {
        let out = render("| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n- [ ] todo\n");
        assert!(out.contains("<table>"), "{out}");
        assert!(out.contains("type=\"checkbox\""), "{out}");
    }
}

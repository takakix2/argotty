//! Splits the board into sections and reads or writes only the caller's own (the counterpart of
//! `src/boardDoc.ts`).
//!
//! The format is implemented twice (the app maintains headings in TypeScript; the CLI gets and sets
//! sections here), so both `cargo test` and `bun test` read `tests/fixtures/board/`.
//!
//! This side does not compose headings: an appended section's heading is only the marker, filled in by the
//! app later. Rules:
//! - never write to a closed section (ids are reused, so an old section must not be revived);
//! - never accept a heading-shaped line in a body (it could forge another pane's section);
//! - cap a body at 64 KiB.
//!
//! No dependencies on the rest of the crate, since the CLI includes this file.

/// Maximum body size (bytes).
pub const MAX_BODY: usize = 64 * 1024;

/// Head of a new board. Same text as `DEFAULT_HEAD` in `src/boardDoc.ts` (tied by `tests/fixtures/board/default-head.md`).
pub const DEFAULT_HEAD: &str = "<!-- argotty board: one section per pane below; argotty keeps the headings. Write in your own pane's section with argotty-board, not by editing this file: `argotty-board set` replaces it with stdin (state, not a log), `get` prints it, `clear` empties it. A command for the person to run goes in a ```sh block; the board gives it a Copy button. -->\n";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Section {
    pub id: String,
    pub closed: bool,
    /// Visible part of the heading (without `## ` and the marker).
    pub title: String,
    /// From the line after the heading up to the next section (as is).
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Board {
    pub head: String,
    pub sections: Vec<Section>,
}

/// Why `set` refuses. The text shows in a terminal, so it is English.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SetError {
    /// The section with that id is closed (there is no open one).
    Closed,
    /// The body contains a heading-shaped line (its line number, 1-based).
    HeadingInBody(usize),
    /// The body exceeds the limit (bytes).
    TooLarge(usize),
}

impl std::fmt::Display for SetError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Closed => write!(f, "the section for this pane is closed (its pane has gone); not writing"),
            Self::HeadingInBody(line) => write!(
                f,
                "line {line} looks like a section heading (`## … <!-- pane:… -->`); a body cannot contain one"
            ),
            Self::TooLarge(len) => write!(f, "the body is {len} bytes; the limit is {MAX_BODY}"),
        }
    }
}

impl std::error::Error for SetError {}

/// `(title, id, closed)` if the line is a heading.
/// Must give the same answer as `HEADING` in `boardDoc.ts` (`/^## (.*?)\s*<!--\s*pane:(\S+?)(\s+closed)?\s*-->\s*$/`).
/// Parsed by hand to avoid a regex crate: `(.*?)` is non-greedy, so take the first matching `<!--` from the left.
pub fn parse_heading(line: &str) -> Option<(String, String, bool)> {
    let rest = line.strip_prefix("## ")?;
    let rest = rest.trim_end();
    let inner_end = rest.len().checked_sub(3)?;
    if !rest.ends_with("-->") {
        return None;
    }
    let mut from = 0;
    while let Some(off) = rest[from..inner_end].find("<!--") {
        let open = from + off;
        if let Some((id, closed)) = marker_of(&rest[open + 4..inner_end]) {
            return Some((rest[..open].trim_end().to_string(), id, closed));
        }
        from = open + 1;
    }
    None
}

/// If the comment content is `pane:<id>` or `pane:<id> closed`, the id and whether it is closed.
fn marker_of(comment: &str) -> Option<(String, bool)> {
    let after = comment.trim().strip_prefix("pane:")?;
    let mut words = after.split_whitespace();
    let id = words.next()?;
    // no whitespace right after `pane:` (`\S+?`)
    if after.starts_with(char::is_whitespace) {
        return None;
    }
    match (words.next(), words.next()) {
        (None, _) => Some((id.to_string(), false)),
        (Some("closed"), None) => Some((id.to_string(), true)),
        _ => None,
    }
}

pub fn parse(text: &str) -> Board {
    let mut head: Vec<&str> = Vec::new();
    let mut sections: Vec<Section> = Vec::new();
    let mut body: Vec<&str> = Vec::new();
    let mut cur: Option<Section> = None;
    for line in text.split('\n') {
        if let Some((title, id, closed)) = parse_heading(line) {
            if let Some(mut s) = cur.take() {
                s.body = body.join("\n");
                sections.push(s);
            }
            cur = Some(Section { id, closed, title, body: String::new() });
            body.clear();
        } else if cur.is_some() {
            body.push(line);
        } else {
            head.push(line);
        }
    }
    if let Some(mut s) = cur {
        s.body = body.join("\n");
        sections.push(s);
    }
    Board { head: head.join("\n"), sections }
}

fn heading_of(s: &Section) -> String {
    format!("## {} <!-- pane:{}{} -->", s.title, s.id, if s.closed { " closed" } else { "" })
}

/// Same shape as `printBoard` in `boardDoc.ts` (head, then sections joined with `\n`, always ending in a newline).
pub fn print(b: &Board) -> String {
    let mut parts = vec![b.head.clone()];
    parts.extend(b.sections.iter().map(|s| format!("{}\n{}", heading_of(s), s.body)));
    let mut out = parts.join("\n");
    if !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

/// Body of the open section `id` (surrounding blank lines dropped, trailing newline if not empty). Empty if missing or closed.
pub fn get_section(text: &str, id: &str) -> String {
    let board = parse(text);
    let Some(s) = board.sections.iter().find(|s| s.id == id && !s.closed) else {
        return String::new();
    };
    let body = s.body.trim_matches('\n');
    if body.is_empty() {
        String::new()
    } else {
        format!("{body}\n")
    }
}

/// Text with the body of section `id` replaced by `body`. A missing section is appended (marker-only heading, fixed by the next upkeep).
/// An empty file gets the head ([`DEFAULT_HEAD`]), as `syncBoard` does.
pub fn set_section(text: &str, id: &str, body: &str) -> Result<String, SetError> {
    if body.len() > MAX_BODY {
        return Err(SetError::TooLarge(body.len()));
    }
    if let Some(i) = body.split('\n').position(|l| parse_heading(l).is_some()) {
        return Err(SetError::HeadingInBody(i + 1));
    }
    let content = body.trim_end_matches('\n');
    let stored = format!("{content}\n");
    let mut board = parse(if text.trim().is_empty() { DEFAULT_HEAD } else { text });
    if let Some(s) = board.sections.iter_mut().find(|s| s.id == id && !s.closed) {
        s.body = stored;
    } else if board.sections.iter().any(|s| s.id == id) {
        return Err(SetError::Closed);
    } else {
        board.sections.push(Section { id: id.to_string(), closed: false, title: id.to_string(), body: stored });
    }
    Ok(print(&board))
}

/// Text with the body of the open section `id` emptied (heading kept). `None` if there is no open section (nothing to write).
/// Closed sections are untouched; unlike `set` it does not refuse, since emptying cannot revive an old section.
pub fn clear_section(text: &str, id: &str) -> Option<String> {
    let mut board = parse(text);
    let s = board.sections.iter_mut().find(|s| s.id == id && !s.closed)?;
    s.body = "\n".to_string();
    Some(print(&board))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::path::{Path, PathBuf};

    /// `tests/fixtures/board/`. Tests run from both the app (`src-tauri/`) and the CLI (`src-tauri/board-cli/`, which reads
    /// this file with `#[path]`), so search upward from the package.
    fn fixture_root() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .map(|d| d.join("tests/fixtures/board"))
            .find(|d| d.is_dir())
            .expect("tests/fixtures/board above the package")
    }

    fn fixtures(kind: &str) -> PathBuf {
        fixture_root().join(kind)
    }

    /// Fixture names and files (`.md` + `.json` pairs, or `.json` only). Zero is a failure (not reading must not pass).
    fn cases(kind: &str, ext: &str) -> Vec<(String, PathBuf)> {
        let dir = fixtures(kind);
        let mut out: Vec<_> = std::fs::read_dir(&dir)
            .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|x| x == ext))
            .map(|p| (p.file_stem().unwrap().to_string_lossy().into_owned(), p))
            .collect();
        out.sort();
        assert!(!out.is_empty(), "no {ext} fixtures in {}", dir.display());
        out
    }

    fn board_json(b: &Board) -> Value {
        serde_json::json!({
            "head": b.head,
            "sections": b.sections.iter().map(|s| serde_json::json!({
                "id": s.id, "closed": s.closed, "title": s.title, "body": s.body,
            })).collect::<Vec<_>>(),
        })
    }

    /// Shared fixtures: parsing `parse/<name>.md` gives `parse/<name>.json` (TS `parseBoard` reads the same files).
    #[test]
    fn parse_matches_the_shared_fixtures() {
        for (name, md) in cases("parse", "md") {
            let text = std::fs::read_to_string(&md).unwrap();
            let mut expected: Value =
                serde_json::from_str(&std::fs::read_to_string(md.with_extension("json")).unwrap()).unwrap();
            // `roundTrips: false` instructs the fixture and is not part of the answer
            let round_trips = expected.as_object_mut().unwrap().remove("roundTrips") != Some(Value::Bool(false));
            assert_eq!(board_json(&parse(&text)), expected, "parse/{name}");
            // Text with no upkeep applied parses and prints back unchanged (head and headings intact).
            if round_trips {
                let printed = print(&parse(&text));
                let original = if text.ends_with('\n') { text.clone() } else { format!("{text}\n") };
                assert_eq!(printed, original, "parse/{name} round trip");
            }
        }
    }

    /// Shared fixtures: writing `body` into section `id` of `before` in `set/<name>.json` gives `after` (or `error`).
    /// TS reads `after` and checks it sees the same body (the app can read what Rust wrote).
    #[test]
    fn set_matches_the_shared_fixtures() {
        for (name, path) in cases("set", "json") {
            let case: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            let s = |k: &str| case[k].as_str().unwrap_or_else(|| panic!("set/{name}: no {k}")).to_string();
            let got = set_section(&s("before"), &s("id"), &s("body"));
            match case.get("error").and_then(Value::as_str) {
                Some(kind) => {
                    let err = got.expect_err(&format!("set/{name} should be refused"));
                    let actual = match err {
                        SetError::Closed => "closed",
                        SetError::HeadingInBody(_) => "heading-in-body",
                        SetError::TooLarge(_) => "too-large",
                    };
                    assert_eq!(actual, kind, "set/{name}");
                }
                None => {
                    let after = got.unwrap_or_else(|e| panic!("set/{name}: {e}"));
                    assert_eq!(after, s("after"), "set/{name}");
                    assert_eq!(get_section(&after, &s("id")), s("get"), "set/{name} get");
                }
            }
        }
    }

    /// `DEFAULT_HEAD` is the same text as in TS (both read `default-head.md`).
    #[test]
    fn the_default_head_matches_the_shared_fixture() {
        let path = fixture_root().join("default-head.md");
        assert_eq!(DEFAULT_HEAD, std::fs::read_to_string(path).unwrap());
    }

    #[test]
    fn a_body_over_the_limit_is_refused() {
        let big = "x".repeat(MAX_BODY + 1);
        assert_eq!(set_section("", "shell-1", &big), Err(SetError::TooLarge(MAX_BODY + 1)));
        assert!(set_section("", "shell-1", &"x".repeat(MAX_BODY)).is_ok());
    }

    #[test]
    fn the_refusals_say_why_in_english() {
        assert!(SetError::HeadingInBody(3).to_string().starts_with("line 3 "));
        assert!(SetError::Closed.to_string().contains("closed"));
    }

    #[test]
    fn clear_empties_only_the_open_section_and_keeps_its_heading() {
        let text = "h\n\n## ① ~ <!-- pane:shell-1 -->\nmine\n\n## ② ~ <!-- pane:shell-2 -->\ntheirs\n";
        let out = clear_section(text, "shell-1").expect("an open section");
        assert!(out.contains("## ① ~ <!-- pane:shell-1 -->"), "{out}");
        assert_eq!(get_section(&out, "shell-1"), "");
        assert_eq!(get_section(&out, "shell-2"), "theirs\n");
    }

    #[test]
    fn clear_has_nothing_to_do_without_an_open_section() {
        assert_eq!(clear_section("", "shell-1"), None);
        assert_eq!(clear_section("## ✕ ~ <!-- pane:shell-1 closed -->\nold\n", "shell-1"), None);
    }
}

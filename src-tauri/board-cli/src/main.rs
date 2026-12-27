//! `argotty-board`: the board's command line, for an agent in an Argotty pane.
//!
//! ```sh
//! argotty-board get     # this pane's section to stdout (empty when there is none)
//! argotty-board set     # replace this pane's section with stdin
//! argotty-board clear   # empty this pane's section (its heading stays)
//! argotty-board path    # the file in use
//! argotty-board guide   # how to use the board, for a repository's AGENTS.md / CLAUDE.md
//! argotty-board take --ask "API token" --into ~/.config/x/token   # ask the person to paste a key
//! ```
//!
//! `take` hands a secret to an agent: `--ask` shows a paste box on the board, and the value goes to
//! `--into <path>` (mode 0600) or to `--stdout`, for a pipe. One of the two is required, so a key is never
//! printed by accident. It waits `--wait <secs>` (600 with `--ask`). See `board_handoff.rs`.
//!
//! `set` replaces the whole section: keep current state there, not a log.
//!
//! The pane comes from `--pane` or `$ARGOTTY_PANE`; the file from `--file`, `$ARGOTTY_BOARD` or
//! `~/.argo/BOARD.md`. Exit status: 0 done, 1 refused or failed, 2 usage.
//!
//! The format, locking and writing are the app's own sources, included with `#[path]`.
#[path = "../../src/atomic_io.rs"]
#[allow(dead_code)]
mod atomic_io;
#[path = "../../src/board_doc.rs"]
#[allow(dead_code)]
mod board_doc;
#[path = "../../src/board_store.rs"]
#[allow(dead_code)]
mod board_store;
#[path = "../../src/repo_guide.rs"]
#[allow(dead_code)]
mod repo_guide;
#[path = "../../src/board_handoff.rs"]
#[allow(dead_code)]
mod board_handoff;

use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::ExitCode;

const USAGE: &str = "usage: argotty-board <get|set|clear|path|take|guide> [--pane <id>] [--file <path>]
  get    print this pane's section (nothing when it has none)
  set    replace this pane's section with stdin (state, not a log: the whole section is replaced)
  clear  empty this pane's section (its heading stays; nothing to do when it has none)
  path   print the board file in use
  guide  print how to use the board (the section Argotty adds to a repository's AGENTS.md / CLAUDE.md)
  take   receive a secret the person pastes on the board: take (--into <path> | --stdout) [--ask <label>] [--wait <secs>]
         --ask shows a paste box with that label; --into writes the value to <path> (owner-only); --stdout prints it
         for a pipe. It waits up to --wait seconds (600 with --ask) and exits 1 if the person declines or nothing comes.
  --pane defaults to $ARGOTTY_PANE, --file to $ARGOTTY_BOARD, then ~/.argo/BOARD.md";

enum Command {
    Get,
    Set,
    Clear,
    Path,
    Take,
    Guide,
}

enum Sink {
    Into(PathBuf),
    Stdout,
}

#[derive(Default)]
struct TakeArgs {
    sink: Option<Sink>,
    ask: Option<String>,
    wait: Option<u64>,
}

struct Args {
    command: Command,
    pane: Option<String>,
    file: Option<PathBuf>,
    take: TakeArgs,
}

/// `--ask` with no `--wait`: long enough to open a dashboard and copy a key.
const DEFAULT_WAIT_SECS: u64 = 600;
const POLL: std::time::Duration = std::time::Duration::from_millis(250);

fn parse_args(mut args: impl Iterator<Item = String>) -> Result<Args, String> {
    let command = match args.next().as_deref() {
        Some("get") => Command::Get,
        Some("set") => Command::Set,
        Some("clear") => Command::Clear,
        Some("path") => Command::Path,
        Some("take") => Command::Take,
        Some("guide") => Command::Guide,
        Some("-h" | "--help" | "help") => return Err(String::new()),
        Some(other) => return Err(format!("unknown command: {other}")),
        None => return Err("no command".into()),
    };
    let (mut pane, mut file, mut take) = (None, None, TakeArgs::default());
    let is_take = matches!(command, Command::Take);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--pane" => pane = Some(args.next().ok_or("--pane needs a value")?),
            "--file" => file = Some(PathBuf::from(args.next().ok_or("--file needs a value")?)),
            "--into" if is_take => {
                if take.sink.is_some() {
                    return Err("give one of --into / --stdout".into());
                }
                take.sink = Some(Sink::Into(PathBuf::from(args.next().ok_or("--into needs a path")?)));
            }
            "--stdout" if is_take => {
                if take.sink.is_some() {
                    return Err("give one of --into / --stdout".into());
                }
                take.sink = Some(Sink::Stdout);
            }
            "--ask" if is_take => take.ask = Some(args.next().ok_or("--ask needs a label")?),
            "--wait" if is_take => {
                let v = args.next().ok_or("--wait needs seconds")?;
                take.wait = Some(v.parse().map_err(|_| format!("--wait takes whole seconds, not {v:?}"))?);
            }
            other => return Err(format!("unknown argument: {other}")),
        }
    }
    if is_take && take.sink.is_none() {
        return Err("take needs --into <path> or --stdout (it never prints a secret by itself)".into());
    }
    Ok(Args { command, pane, file, take })
}

/// `$HOME`, then `%USERPROFILE%` (a Windows process started from Explorer has no `HOME`).
fn home() -> Option<PathBuf> {
    ["HOME", "USERPROFILE"]
        .iter()
        .find_map(|k| std::env::var_os(k).filter(|v| !v.is_empty()))
        .map(PathBuf::from)
}

fn board_file(flag: Option<PathBuf>) -> Option<PathBuf> {
    flag.or_else(|| std::env::var_os("ARGOTTY_BOARD").filter(|v| !v.is_empty()).map(PathBuf::from))
        .or_else(|| home().map(|h| h.join(".argo").join(board_store::BOARD_FILE)))
}

fn pane(flag: Option<String>) -> Option<String> {
    flag.or_else(|| std::env::var("ARGOTTY_PANE").ok()).filter(|p| !p.is_empty())
}

fn fail(code: u8, message: &str) -> ExitCode {
    let _ = writeln!(std::io::stderr(), "argotty-board: {message}");
    ExitCode::from(code)
}

fn main() -> ExitCode {
    let args = match parse_args(std::env::args().skip(1)) {
        Ok(a) => a,
        Err(e) if e.is_empty() => {
            println!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        Err(e) => return fail(2, &format!("{e}\n{USAGE}")),
    };
    let Some(file) = board_file(args.file) else {
        return fail(1, "cannot find the home directory; pass --file");
    };
    match args.command {
        Command::Guide => {
            println!("{}", repo_guide::ARGOTTY.text);
            ExitCode::SUCCESS
        }
        Command::Path => {
            println!("{}", file.display());
            ExitCode::SUCCESS
        }
        Command::Get => {
            let Some(id) = pane(args.pane) else {
                return fail(2, "which pane? run it inside an Argotty pane ($ARGOTTY_PANE) or pass --pane");
            };
            let text = match std::fs::read_to_string(&file) {
                Ok(t) => t,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
                Err(e) => return fail(1, &format!("{}: {e}", file.display())),
            };
            print!("{}", board_doc::get_section(&text, &id));
            ExitCode::SUCCESS
        }
        Command::Clear => {
            let Some(id) = pane(args.pane) else {
                return fail(2, "which pane? run it inside an Argotty pane ($ARGOTTY_PANE) or pass --pane");
            };
            match board_store::clear_section_in_file(&file, &id) {
                Ok(_) => ExitCode::SUCCESS,
                Err(e) => fail(1, &e),
            }
        }
        Command::Take => {
            let Some(id) = pane(args.pane) else {
                return fail(2, "which pane? run it inside an Argotty pane ($ARGOTTY_PANE) or pass --pane");
            };
            take(&board_handoff::dir_for_board(&file), &id, args.take)
        }
        Command::Set => {
            let Some(id) = pane(args.pane) else {
                return fail(2, "which pane? run it inside an Argotty pane ($ARGOTTY_PANE) or pass --pane");
            };
            // Read one byte past the limit, so an endless stream is refused rather than held in memory.
            let mut raw = Vec::new();
            if let Err(e) = std::io::stdin().take(board_doc::MAX_BODY as u64 + 1).read_to_end(&mut raw) {
                return fail(1, &format!("reading stdin: {e}"));
            }
            let Ok(body) = String::from_utf8(raw) else {
                return fail(1, "stdin is not UTF-8");
            };
            match board_store::set_section_in_file(&file, &id, &body) {
                Ok(_) => ExitCode::SUCCESS,
                Err(e) => fail(1, &e),
            }
        }
    }
}

/// `~/` at the front of `--into` (an agent may quote the path, so the shell did not expand it).
fn expand_home(p: PathBuf) -> PathBuf {
    match p.strip_prefix("~") {
        Ok(rest) if p.starts_with("~") => home().map_or(p.clone(), |h| h.join(rest)),
        _ => p,
    }
}

fn take(dir: &std::path::Path, id: &str, args: TakeArgs) -> ExitCode {
    let wait = args.wait.unwrap_or(if args.ask.is_some() { DEFAULT_WAIT_SECS } else { 0 });
    if let Some(label) = &args.ask {
        if let Err(e) = board_handoff::ask(dir, id, label) {
            return fail(1, &e);
        }
        let _ = writeln!(std::io::stderr(), "argotty-board: waiting for the person to paste on the board ({wait}s)");
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(wait);
    let value = loop {
        match board_handoff::take(dir, id) {
            Ok(board_handoff::Taken::Value(v)) => break v,
            Ok(board_handoff::Taken::Declined) => return fail(1, "cancelled on the board: nothing was received; do not ask again unless the person says so"),
            Ok(board_handoff::Taken::Nothing) if std::time::Instant::now() < deadline => std::thread::sleep(POLL),
            Ok(board_handoff::Taken::Nothing) => {
                if args.ask.is_some() {
                    let _ = board_handoff::cancel(dir, id);
                }
                // A timeout is not a refusal (the person may have stepped away): asking again later is fine.
                if wait == 0 {
                    return fail(1, "nothing has been pasted");
                }
                return fail(1, &format!("nothing was pasted within {wait}s; the box was taken away (ask again when the person is back)"));
            }
            Err(e) => return fail(1, &e),
        }
    };
    match args.sink.expect("checked in parse_args") {
        Sink::Stdout => {
            let mut out = std::io::stdout();
            if out.write_all(value.as_bytes()).and_then(|()| out.flush()).is_err() {
                return fail(1, "could not write to stdout");
            }
            let _ = writeln!(std::io::stderr(), "argotty-board: received ({} bytes)", value.len());
        }
        Sink::Into(path) => {
            let path = expand_home(path);
            if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
                if let Err(e) = std::fs::create_dir_all(parent) {
                    return fail(1, &format!("{}: {e}", parent.display()));
                }
            }
            if let Err(e) = board_handoff::write_private(&path, value.as_bytes()) {
                return fail(1, &e);
            }
            let _ = writeln!(std::io::stderr(), "argotty-board: received ({} bytes), written to {}", value.len(), path.display());
        }
    }
    ExitCode::SUCCESS
}

//! The command: prompts and printing over the library.

use navii_sync::{self as app, Event, Keep, Report, Service, SignIn, Stage};
use std::io::{IsTerminal, Write};
use std::path::PathBuf;

const USAGE: &str = "usage:
  navii-sync setup [<folder>] [--create] [--server <url>]
                                                                   sign in and choose the folder
  navii-sync status                                        where things stand
  navii-sync sync [--allow-mass-delete]                    one round
  navii-sync run                                           keep in step
  navii-sync login <email> [--create]                      sign in again
  navii-sync upgrade-password <email>                      once, for an older account
  navii-sync logout                                        forget this machine's sign-in; files stay
  navii-sync delete-account                                remove the account and what the server holds
  navii-sync service install | uninstall                   start `run` at login
  navii-sync folder [<folder>]                             show it; or compare another one
  navii-sync folder <folder> --keep-folder | --keep-synced change to it

  --create makes a new account.";

fn upgrade_password(email: &str) -> Result<(), String> {
    let password = rpassword::prompt_password("Password: ").map_err(|e| e.to_string())?;
    app::upgrade_password(email, &password)?;
    println!("Done. Sign out and in again on every machine.");
    Ok(())
}

fn line(prompt: &str) -> Result<String, String> {
    print!("{prompt}");
    std::io::stdout().flush().map_err(|e| e.to_string())?;
    let mut line = String::new();
    if std::io::stdin()
        .read_line(&mut line)
        .map_err(|e| e.to_string())?
        == 0
    {
        return Err("no input".into());
    }
    Ok(line.trim().to_string())
}

fn login(email: &str, mut create: bool) -> Result<(), String> {
    let password = rpassword::prompt_password("Password: ").map_err(|e| e.to_string())?;
    while let SignIn::Unconfirmed = app::login(email, &password, create)? {
        create = false;
        line(&format!(
            "A confirmation mail was sent to {email}. Open its link, then press Enter: "
        ))?;
    }
    println!("Signed in as {email}");
    Ok(())
}

fn expand(path: &str) -> PathBuf {
    match (
        path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")),
        app::user_home(),
    ) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => path.into(),
    }
}

fn setup(mut args: &[&str]) -> Result<(), String> {
    let (mut folder, mut server, mut create) = (None, app::DEFAULT_SERVER, false);
    while let Some((first, rest)) = args.split_first() {
        args = rest;
        match *first {
            "--create" => create = true,
            "--server" => {
                let (url, rest) = args.split_first().ok_or(USAGE)?;
                (server, args) = (url, rest);
            }
            other if folder.is_none() && !other.starts_with('-') => folder = Some(expand(other)),
            _ => return Err(USAGE.into()),
        }
    }
    if let Some(done) = app::configured_folder(app::Slot::Own)? {
        return Err(format!("already set up for {}", done.display()));
    }
    if app::signed_in_as()?.is_none() {
        let email = line("Email: ")?;
        login(&email, create)?;
    }
    let folder = match folder {
        Some(folder) => folder,
        None => expand(&line("Folder to keep in step: ")?),
    };
    let mut setup = app::setup(app::Slot::Own, &folder, server)?;
    if setup.joining() && !setup.needs_phrase() {
        setup.join_saved()?;
    } else if setup.joining() {
        loop {
            let phrase = match std::env::var("TABULA_MEMORY_SYNC_PHRASE") {
                Ok(phrase) => phrase,
                Err(_) => {
                    rpassword::prompt_password("Recovery phrase: ").map_err(|e| e.to_string())?
                }
            };
            if setup.join(phrase.trim())? {
                break;
            }
            if std::env::var_os("TABULA_MEMORY_SYNC_PHRASE").is_some() {
                return Err("wrong recovery phrase".into());
            }
            println!("That is not the phrase of this vault. Try again (Ctrl+C to stop).");
        }
    } else {
        let phrase = setup.create()?;
        println!("\nYour recovery phrase. Keep it: it is the way back if the password is lost and no machine is left.\n\n  {phrase}\n");
    }
    println!("Ready. Next: `navii-sync sync`, or `run` to keep in step.");
    Ok(())
}

/// Progress on one line in a terminal; a line every 100 files otherwise (a log).
struct Screen {
    terminal: bool,
    open: bool,
}

impl Screen {
    fn new() -> Self {
        Screen {
            terminal: std::io::stderr().is_terminal(),
            open: false,
        }
    }

    fn end_line(&mut self) {
        if std::mem::take(&mut self.open) {
            eprintln!();
        }
    }

    /// The time, when the output is a log rather than a person's terminal.
    fn stamp(&self) -> String {
        match self.terminal {
            true => String::new(),
            false => chrono::Local::now().format("%F %T ").to_string(),
        }
    }

    fn show(&mut self, event: Event) {
        match event {
            Event::Progress { stage, done, total } => {
                let word = if stage == Stage::Sending {
                    "Sending"
                } else {
                    "Receiving"
                };
                if self.terminal {
                    eprint!("\r{word} {done}/{total}   ");
                    self.open = true;
                    if done == total {
                        self.end_line();
                    }
                } else if done == total || done % 100 == 0 {
                    eprintln!("{word} {done}/{total}");
                }
            }
            Event::Synced(report) => {
                self.end_line();
                if !is_quiet(&report) {
                    print!("{}", self.stamp());
                    print_report(&report);
                }
            }
            Event::Offline(message) | Event::Failed(message) => {
                self.end_line();
                eprintln!("{}{message}", self.stamp());
            }
        }
    }
}

fn is_quiet(report: &Report) -> bool {
    report.received + report.sent + report.deleted == 0
        && report.conflicts.is_empty()
        && report.problems.is_empty()
}

fn print_report(report: &Report) {
    println!(
        "received {}, sent {}, deleted {}",
        report.received, report.sent, report.deleted
    );
    for path in &report.conflicts {
        println!("conflict: your version is kept in {path}");
    }
    for problem in &report.problems {
        println!("not synced: {problem}");
    }
}

fn ago(at: u64) -> String {
    let seconds = app::now().saturating_sub(at);
    match seconds {
        _ if at == 0 => "never".into(),
        0..=59 => "less than a minute ago".into(),
        60..=3599 => format!("{} min ago", seconds / 60),
        3600..=86399 => format!("{} h ago", seconds / 3600),
        _ => format!("{} days ago", seconds / 86400),
    }
}

fn status() -> Result<(), String> {
    let Some(s) = app::status(app::Slot::Own)? else {
        println!("Not set up. Run: navii-sync setup");
        return Ok(());
    };
    println!("account    {}", s.email);
    println!("folder     {}", s.folder.display());
    println!("server     {}", s.server);
    println!("files      {}", s.files);
    println!("last sync  {}", ago(s.last_sync));
    match (s.to_send, s.to_delete) {
        (0, 0) => println!("waiting    nothing to send"),
        (send, delete) => println!("waiting    {send} to send, {delete} to delete"),
    }
    if s.conflicts > 0 {
        println!(
            "conflicts  {} kept in {}",
            s.conflicts,
            s.folder.join(".tabula/conflicts").display()
        );
    }
    println!("running    {}", if s.busy { "yes" } else { "no" });
    let at_login = match s.service {
        Service::NotInstalled => "no (`service install`)",
        Service::Stopped => "yes, but not running now",
        Service::Running => "yes",
    };
    println!("at login   {at_login}");
    Ok(())
}

fn folder(args: &[&str]) -> Result<(), String> {
    match args {
        [] => match app::configured_folder(app::Slot::Own)? {
            Some(folder) => println!("{}", folder.display()),
            None => println!("Not set up. Run: navii-sync setup"),
        },
        [path] => {
            let found = app::compare_folder(&expand(path))?;
            println!("Compared with what was last synced:");
            println!("  same        {}", found.same);
            println!("  different   {}", found.changed);
            println!("  only there  {}", found.only_here);
            println!("  missing     {}", found.missing);
            println!("\nNothing was changed. To change over, say which side wins:\n");
            println!("  folder {path} --keep-folder   send the {} different, DELETE the {} missing everywhere", found.changed, found.missing);
            println!("  folder {path} --keep-synced   receive over the different ones (yours kept as conflicts), delete nothing");
        }
        [path, keep @ ("--keep-folder" | "--keep-synced")] => {
            let keep = if *keep == "--keep-folder" {
                Keep::Folder
            } else {
                Keep::Synced
            };
            let now = app::change_folder(&expand(path), keep)?;
            println!("Now keeping {} in step.", now.display());
            println!("Make sure no other sync handles that folder.");
            match app::status(app::Slot::Own)?.map(|s| s.service) {
                Some(Service::Running) => println!("The service is running on it."),
                _ => println!("Next: `navii-sync sync` or `run`."),
            }
        }
        _ => return Err(USAGE.into()),
    }
    Ok(())
}

fn delete_account() -> Result<(), String> {
    let email = app::signed_in_as()?.ok_or("not signed in")?;
    println!("This deletes {email} and everything the server holds for it. It cannot be undone.");
    println!("The files on your machines stay.");
    if line("Type `delete` to go on: ")? != "delete" {
        return Err("nothing was deleted".into());
    }
    let password = rpassword::prompt_password("Password: ").map_err(|e| e.to_string())?;
    app::delete_account(&password)?;
    println!("The account is deleted.");
    Ok(())
}

fn run(args: &[&str]) -> Result<(), String> {
    let mut screen = Screen::new();
    match args {
        ["setup", rest @ ..] => setup(rest),
        ["login", email, rest @ ..] => login(email, rest == ["--create"]),
        ["status"] => status(),
        ["upgrade-password", email] => upgrade_password(email),
        ["logout"] => {
            app::logout()?;
            println!("Signed out. The files stay.");
            Ok(())
        }
        ["delete-account"] => delete_account(),
        ["folder", rest @ ..] => folder(rest),
        ["service", "install"] => {
            let done = app::install_service()?;
            println!(
                "Starts at login, and is running now.\nprogram  {}\nlog      {}",
                done.binary.display(),
                done.log
            );
            Ok(())
        }
        // Windows only: what the login entry starts, and the watcher it leaves behind.
        ["service", "launch"] => app::launch_service(),
        ["service", "supervise"] => app::supervise_service(),
        ["service", "uninstall"] => {
            app::uninstall_service()?;
            println!("No longer starts at login.");
            Ok(())
        }
        ["sync", rest @ ..] => {
            let allow = match rest {
                [] => false,
                ["--allow-mass-delete"] => true,
                _ => return Err(USAGE.into()),
            };
            let report = app::sync_once(allow, &mut |event| screen.show(event));
            screen.end_line();
            let report = report?;
            print_report(&report);
            match report.problems.is_empty() {
                true => Ok(()),
                false => Err("some files were not synced".into()),
            }
        }
        ["run"] => app::run(app::Slot::Own, Default::default(), &mut |event| {
            screen.show(event)
        }),
        _ => Err(USAGE.into()),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    if let Err(e) = run(&args) {
        eprintln!("{e}");
        std::process::exit(1);
    }
}

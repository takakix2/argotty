//! Starting the PTY and the loop that carries its input, output and exit.

use super::*;

/// Sleeps until `at`; `None` never completes (the `select!` branch stays idle).
pub(super) async fn sleep_until_or_never(at: Option<tokio::time::Instant>) {
    match at {
        Some(at) => tokio::time::sleep_until(at).await,
        None => std::future::pending().await,
    }
}

/// A started PTY. It does not know about Tauri, so that tests can use it directly.
pub(super) struct LocalPty {
    pub(super) master: Box<dyn MasterPty + Send>,
    pub(super) reader: Box<dyn Read + Send>,
    pub(super) writer: Box<dyn Write + Send>,
    pub(super) child: Box<dyn Child + Send + Sync>,
}

/// Opens a PTY and starts `program args…` in it.
pub(super) fn spawn_local_pty(
    program: &str,
    args: &[&str],
    cwd: Option<&str>,
    env: &[(String, String)],
    unset: &[String],
    cols: u16,
    rows: u16,
) -> Result<LocalPty, String> {
    let pair = native_pty_system()
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("openpty failed: {e}"))?;

    let mut cmd = CommandBuilder::new(program);
    cmd.args(args);
    if let Some(dir) = cwd {
        cmd.cwd(dir);
    }
    // Removals first, so that a variable also given in `env` keeps the given value.
    for k in unset {
        cmd.env_remove(k);
    }
    cmd.env("TERM", "xterm-256color");
    // Identify the terminal, as other terminals do, for programs that adapt to it.
    cmd.env("TERM_PROGRAM", "argotty");
    cmd.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
    // The caller's env comes after TERM, so it can override.
    for (k, v) in env {
        cmd.env(k, v);
    }

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("failed to spawn {program}: {e}"))?;
    // Close the slave so that the master's reader closes when the child exits.
    drop(pair.slave);

    let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    Ok(LocalPty {
        master: pair.master,
        reader,
        writer,
        child,
    })
}

/// Reads the blocking reader on its own thread into a tokio channel.
/// On EOF or error the sender is dropped, and the I/O loop receives `None`.
pub(super) fn spawn_reader_thread(mut reader: Box<dyn Read + Send>, output_tx: mpsc::Sender<Vec<u8>>) {
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if output_tx.blocking_send(buf[..n].to_vec()).is_err() {
                        break; // the receiver is gone
                    }
                }
            }
        }
    });
}

#[derive(Clone, serde::Serialize)]
pub(super) struct ExitPayload {
    pub(super) graceful: bool,
}

/// What the I/O loop reports. The app uses [`TauriEvents`]; the tests use channels.
/// The loop is kept apart from `AppHandle` so that its ending can be tested.
pub(crate) trait SessionEvents: Send + Sync + 'static {
    /// Text for the terminal (`term-output-{id}`).
    fn output(&self, text: String);
    /// The foreground process changed (`pty-foreground-{id}`).
    fn foreground(&self, name: String);
    /// The pane's directory changed (`pty-cwd-{id}`, for the tab name). Never sent on Windows.
    fn cwd(&self, path: String);
    /// The child exited (`pty-exited-{id}`).
    fn exited(&self, graceful: bool);
}

/// The app's implementation: Tauri events.
pub(super) struct TauriEvents {
    pub(super) app: tauri::AppHandle,
    pub(super) output: String,
    pub(super) foreground: String,
    pub(super) cwd: String,
    pub(super) exit: String,
}

impl TauriEvents {
    pub(super) fn new(app: tauri::AppHandle, session_id: &str) -> Self {
        Self {
            app,
            output: format!("term-output-{session_id}"),
            // Sent only when the foreground process changes (`foreground_name`).
            foreground: format!("pty-foreground-{session_id}"),
            cwd: format!("pty-cwd-{session_id}"),
            exit: format!("pty-exited-{session_id}"),
        }
    }
}

impl SessionEvents for TauriEvents {
    fn output(&self, text: String) {
        let _ = self.app.emit(&self.output, text);
    }
    fn foreground(&self, name: String) {
        let _ = self.app.emit(&self.foreground, name);
    }
    fn cwd(&self, path: String) {
        let _ = self.app.emit(&self.cwd, path);
    }
    fn exited(&self, graceful: bool) {
        let _ = self.app.emit(&self.exit, ExitPayload { graceful });
    }
}

/// How long to keep draining output after the child has exited.
///
/// On Unix the reader's EOF ends the drain first. Windows ConPTY sends no EOF until the pseudo
/// console is closed, so the deadline ends it and the master is then closed.
pub(super) const EXIT_DRAIN: std::time::Duration = std::time::Duration::from_millis(250);

/// Sends the bytes read to the terminal, split at character boundaries.
pub(super) fn emit_output(
    events: &impl SessionEvents,
    carry: &mut crate::terminal_io::Utf8Carry,
    bytes: &[u8],
) {
    let complete = carry.feed(bytes);
    if !complete.is_empty() {
        events.output(String::from_utf8_lossy(&complete).into_owned());
    }
}

/// Drains the remaining output after the child has exited, for up to [`EXIT_DRAIN`] or until EOF.
pub(super) async fn drain_after_exit(
    output_rx: &mut mpsc::Receiver<Vec<u8>>,
    events: &impl SessionEvents,
    carry: &mut crate::terminal_io::Utf8Carry,
) {
    let deadline = tokio::time::Instant::now() + EXIT_DRAIN;
    // `Ok(None)` is EOF (where Unix ends); `Err` is the deadline (where ConPTY ends).
    while let Ok(Some(bytes)) = tokio::time::timeout_at(deadline, output_rx.recv()).await {
        emit_output(events, carry, &bytes);
    }
}

/// The two-way I/O loop of a session. Returns the loop's task (awaited by tests only).
///
/// # It ends on whichever comes first
///
/// - EOF from the reader (Unix: the slave closes when the child exits)
/// - the child's `wait` returning (awaited alongside, with `spawn_blocking`)
///
/// EOF alone is not enough: ConPTY sends none until the pseudo console is closed, so waiting for
/// EOF before dropping the master would never finish. Waiting for the child separately lets the
/// loop drain for [`EXIT_DRAIN`] and leave.
#[allow(clippy::too_many_arguments)]
pub(super) fn run_io_loop(
    master: Box<dyn MasterPty + Send>,
    mut writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
    mut rx: mpsc::Receiver<PtyInput>,
    mut output_rx: mpsc::Receiver<Vec<u8>>,
    events: impl SessionEvents,
    session_id: String,
    generation: u64,
    sessions: Arc<Mutex<HashMap<String, LocalSession>>>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        // Holds a character split by a read until the rest arrives.
        let mut carry = crate::terminal_io::Utf8Carry::default();
        // Closed from our side (`pty_close`, or the same id opened again): the exit is not reported,
        // because the frontend has already dropped the pane or moved on to a new session.
        let mut closed_here = false;
        // When to check the foreground process next (set by output), and the name last reported.
        let mut foreground_check: Option<tokio::time::Instant> = None;
        let mut last_foreground: Option<String> = None;
        // The directory last reported (tab name). A prompt follows `cd`, so the same check covers it.
        let mut last_cwd: Option<std::path::PathBuf> = None;
        // The child is awaited separately from the reader's EOF (see above). `wait` blocks, so it
        // runs off the tokio workers. The killer and the pid are taken first, as `child` moves away.
        let child_pid = child.process_id();
        let mut killer = child.clone_killer();
        let mut child_done = tokio::task::spawn_blocking({
            let mut child = child;
            move || child.wait()
        });
        let mut status: Option<std::io::Result<portable_pty::ExitStatus>> = None;
        loop {
            // The deadline is copied first: a branch below writes to `foreground_check`.
            let foreground_deadline = foreground_check;
            tokio::select! {
                cmd = rx.recv() => match cmd {
                    Some(PtyInput::Data(text)) => {
                        if writer.write_all(text.as_bytes()).is_err() {
                            break;
                        }
                        let _ = writer.flush();
                    }
                    Some(PtyInput::Resize { cols, rows }) => {
                        let _ = master.resize(PtySize {
                            rows,
                            cols,
                            pixel_width: 0,
                            pixel_height: 0,
                        });
                    }
                    Some(PtyInput::Cwd(reply)) => {
                        let _ = reply.send(pane_cwd(master.as_ref(), child_pid));
                    }
                    // `None`: removed from the table (the id was opened again). Do not leave the child behind.
                    Some(PtyInput::Close) | None => {
                        let _ = killer.kill();
                        closed_here = true;
                        break;
                    }
                },
                out = output_rx.recv() => match out {
                    Some(bytes) => {
                        emit_output(&events, &mut carry, &bytes);
                        // A change of foreground comes with output (a prompt, a redraw). The wait counts from the
                        // first output and is not extended, so the name updates even under a constant stream.
                        foreground_check
                            .get_or_insert_with(|| tokio::time::Instant::now() + FOREGROUND_CHECK_DELAY);
                    }
                    None => break, // the reader closed: the child is gone
                },
                () = sleep_until_or_never(foreground_deadline) => {
                    foreground_check = None;
                    let now = foreground_name(master.as_ref());
                    if now != last_foreground {
                        events.foreground(now.clone().unwrap_or_default());
                        last_foreground = now;
                    }
                    // Nothing is sent when it cannot be read: "unknown" must not replace the last directory.
                    if let Some(cwd) = pane_cwd(master.as_ref(), child_pid) {
                        if last_cwd.as_ref() != Some(&cwd) {
                            events.cwd(cwd.to_string_lossy().into_owned());
                            last_cwd = Some(cwd);
                        }
                    }
                }
                // The child exited (with or without EOF): drain what is left and leave.
                // A completed JoinHandle must not be polled again, hence the guard on `status`.
                done = &mut child_done, if status.is_none() => {
                    status = Some(done.map_err(std::io::Error::other).and_then(|r| r));
                    drain_after_exit(&mut output_rx, &events, &mut carry).await;
                    break;
                }
            }
        }

        drop(writer);
        // Left by EOF or Close: wait for the child here, so that no zombie remains.
        let status = match status {
            Some(s) => s,
            None => child_done
                .await
                .map_err(std::io::Error::other)
                .and_then(|r| r),
        };
        // This also closes ConPTY: its host process exits and the reader thread ends.
        drop(master);
        {
            let mut table = sessions.lock().await;
            if table
                .get(&session_id)
                .is_some_and(|s| s.generation == generation)
            {
                table.remove(&session_id);
            }
        }
        if closed_here {
            return;
        }
        // One line in the journal when something else ended the shell with a signal (oomd stops a
        // pane's scope with SIGKILL) — the window stays, so nothing else records which pane.
        if let Ok(s) = &status {
            if let Some(signal) = s.signal() {
                eprintln!(
                    "[argotty] pane: shell pid={} ended by signal: {signal}",
                    child_pid.map_or_else(|| "?".to_string(), |pid| pid.to_string())
                );
            }
        }
        // Do not finish while still holding part of a character.
        if carry.take_leftover() {
            events.output("\u{FFFD}".to_string());
        }
        events.output("\r\n\x1b[33m[process exited]\x1b[0m\r\n".to_string());
        let graceful = matches!(status, Ok(s) if s.success());
        events.exited(graceful);
    })
}

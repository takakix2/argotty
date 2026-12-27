//! `run`: send a few seconds after the folder goes quiet, receive when the server says a number moved.

use crate::folder;
use crate::server::Server;
use crate::sync::{self, Keys};
use crate::Event;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tungstenite::client::IntoClientRequest;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::Message;

const LOOK: Duration = Duration::from_secs(2);
const ANYWAY: Duration = Duration::from_secs(5 * 60);

/// One connection, until it fails. Only numbers arrive, so any message just means "go and look".
fn listen(
    url: &str,
    token: &str,
    device_id: &str,
    wake: &Sender<Option<String>>,
    stop: &AtomicBool,
) -> Result<(), String> {
    let mut request = url
        .replacen("http", "ws", 1)
        .into_client_request()
        .map_err(|e| e.to_string())?;
    let headers = request.headers_mut();
    headers.insert(
        "Authorization",
        format!("Bearer {token}").parse().map_err(|_| "token")?,
    );
    headers.insert("X-Device-Id", device_id.parse().map_err(|_| "device id")?);
    let (mut socket, _) = tungstenite::connect(request).map_err(|e| e.to_string())?;
    let timeout = Some(Duration::from_secs(30));
    match socket.get_mut() {
        MaybeTlsStream::Plain(s) => s.set_read_timeout(timeout),
        MaybeTlsStream::Rustls(s) => s.get_mut().set_read_timeout(timeout),
        _ => Ok(()),
    }
    .map_err(|e| e.to_string())?;
    let mut unanswered = 0;
    loop {
        if stop.load(Ordering::Relaxed) {
            return Ok(());
        }
        match socket.read() {
            Ok(Message::Text(text)) => {
                unanswered = 0;
                if text != "pong" {
                    let _ = wake.send(None);
                }
            }
            Ok(Message::Close(_)) => return Err("closed by the server".into()),
            Ok(_) => {}
            Err(tungstenite::Error::Io(e))
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                unanswered += 1;
                if unanswered > 3 {
                    return Err("no answer".into());
                }
                socket
                    .send(Message::Text("ping".into()))
                    .map_err(|e| e.to_string())?;
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

pub fn run(
    server: Server,
    keys: Keys,
    stop: Arc<AtomicBool>,
    on: &mut dyn FnMut(Event),
) -> Result<(), String> {
    let root = server.config.folder.clone();
    let url = format!("{}/v1/socket", server.config.server);
    let device_id = server.config.device_id.clone();
    let (wake, woken) = channel::<Option<String>>();
    let (give_token, tokens) = channel::<String>();
    let stopped = stop.clone();
    std::thread::spawn(move || {
        // Nothing to connect with until the main loop has a token.
        let Ok(mut token) = tokens.recv() else { return };
        while !stopped.load(Ordering::Relaxed) {
            // The latest token the main loop handed over.
            while let Ok(next) = tokens.try_recv() {
                token = next;
            }
            if let Err(e) = listen(&url, &token, &device_id, &wake, &stopped) {
                let _ = wake.send(Some(e));
            }
            std::thread::sleep(Duration::from_secs(10));
        }
    });

    let mut seen = folder::Scan::new();
    let mut synced: Option<folder::Scan> = None;
    let mut due = true;
    let mut last = Instant::now();
    let mut complained = String::new();
    while !stop.load(Ordering::Relaxed) {
        if let Ok(token) = server.id_token() {
            let _ = give_token.send(token);
        }
        match woken.recv_timeout(LOOK) {
            Ok(None) => due = true,
            Ok(Some(problem)) => {
                if problem != complained {
                    on(Event::Offline(format!("notices: {problem} (retrying; the folder is still checked every 5 minutes)")));
                    complained = problem;
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return Err("the listener stopped".into()),
        }
        let now = match folder::scan(&root) {
            Ok(now) => now,
            Err(e) => {
                on(Event::Failed(e));
                continue;
            }
        };
        // Changed since the last round, and unchanged since the last look: the writer is done.
        let settled = now == seen;
        if settled && synced.as_ref() != Some(&now) {
            due = true;
        }
        seen = now;
        if !(due && settled) && last.elapsed() < ANYWAY {
            continue;
        }
        match sync::round(&server, &keys, false, on) {
            Ok(report) => {
                on(Event::Synced(report));
                due = false;
                // What we wrote ourselves is already synced; anything else shows up on the next look.
                synced = folder::scan(&root).ok();
                seen = synced.clone().unwrap_or_default();
            }
            Err(e) => {
                on(Event::Failed(e));
                due = false;
                synced = Some(seen.clone());
            }
        }
        last = Instant::now();
    }
    // What was written since the last round leaves before this one ends.
    if let (Ok(now), Some(synced)) = (folder::scan(&root), &synced) {
        if now != *synced {
            let report = sync::round(&server, &keys, false, on)?;
            on(Event::Synced(report));
        }
    }
    Ok(())
}

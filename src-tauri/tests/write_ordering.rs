//! Why writes to the PTY must be serialized in the frontend (`src/transportWrite.ts`).
//!
//! `pty_write` is an async Tauri command, so each call runs as its own task:
//!
//! ```ignore
//! #[tauri::command]
//! pub async fn pty_write(...) -> Result<(), String> {
//!     let tx = sender_for(&pty_manager, &session_id).await...;  // waits for a lock
//!     tx.send(PtyInput::Data(data)).await...
//! }
//! ```
//!
//! Chunks sent close together can therefore arrive in any order, even on a runtime with one worker:
//!
//! ```text
//! [0, 1, 2, 3, 4, 5, 6, 39, 7, 8, 9, 10, ...]
//! ```
//!
//! The test reproduces that shape, not the application code: it spawns tasks with the primitive Tauri
//! uses (`async_runtime::spawn`) taking one lock. Reordering is probabilistic, so it is measured over many
//! rounds, in its own test binary to keep other tests' load out of the timing.

use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::Mutex;

const CHUNKS: usize = 64;
const ROUNDS: usize = 200;

type Sessions = Arc<Mutex<HashMap<String, FakeSession>>>;

struct FakeSession {
    /// Stands for the session's input channel in `pty.rs`.
    writer: Mutex<Vec<usize>>,
}

fn new_sessions() -> Sessions {
    Arc::new(Mutex::new(HashMap::from([(
        "s1".to_string(),
        FakeSession { writer: Mutex::new(Vec::new()) },
    )])))
}

/// Writes one chunk in the same shape as `pty_write`.
async fn write_chunk(sessions: Sessions, seq: usize) {
    let guard = sessions.lock().await;
    let session = guard.get("s1").expect("session");
    let mut wr = session.writer.lock().await;
    // The real `pty_write` also has an await point before the data is queued (`tx.send(..).await`),
    // so the model yields once.
    tokio::task::yield_now().await;
    wr.push(seq);
}

async fn observed_order(sessions: &Sessions) -> Vec<usize> {
    let guard = sessions.lock().await;
    let order = guard.get("s1").unwrap().writer.lock().await.clone();
    order
}

/// Spawns in send order and checks whether the written order matches.
async fn spawned_round_kept_order() -> bool {
    let sessions = new_sessions();
    let mut handles = Vec::with_capacity(CHUNKS);
    for seq in 0..CHUNKS {
        // This stands for the frontend calling `invoke` in send order. The order on the JS side is not
        // disturbed (`invoke(...)` is evaluated synchronously before the await); it can only break after this.
        handles.push(tokio::spawn(write_chunk(Arc::clone(&sessions), seq)));
    }
    for h in handles {
        h.await.expect("task");
    }
    observed_order(&sessions).await.into_iter().eq(0..CHUNKS)
}

/// Awaits one at a time in send order without spawning (the serialized form).
async fn serial_round_kept_order() -> bool {
    let sessions = new_sessions();
    for seq in 0..CHUNKS {
        write_chunk(Arc::clone(&sessions), seq).await;
    }
    observed_order(&sessions).await.into_iter().eq(0..CHUNKS)
}

fn count_reordered(workers: usize, round: fn() -> BoxFuture) -> usize {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(workers)
        .enable_all()
        .build()
        .expect("runtime");
    (0..ROUNDS).filter(|_| !rt.block_on(round())).count()
}

type BoxFuture = std::pin::Pin<Box<dyn std::future::Future<Output = bool> + Send>>;

fn spawned() -> BoxFuture {
    Box::pin(spawned_round_kept_order())
}
fn serial() -> BoxFuture {
    Box::pin(serial_round_kept_order())
}

/// Negative control (checks the instrument itself): awaiting in order without spawning must record the
/// send order. If this fails, the numbers below measure a flaw in the model, not reordering.
///
/// A control of "one worker keeps the order" does not hold (it reorders in most rounds): the variable is
/// spawn, not the number of threads.
#[test]
fn serial_writes_keep_send_order() {
    for workers in [1usize, 4] {
        let reordered = count_reordered(workers, serial);
        println!("[serial / {workers} worker(s)] reordered {reordered} / {ROUNDS}");
        assert_eq!(
            reordered, 0,
            "awaited one by one and still reordered: this is not measuring scheduling, \
             so none of the numbers from this model are valid."
        );
    }
}

/// The main case: spawning in send order does not preserve arrival order.
#[test]
fn spawned_writes_do_not_preserve_send_order() {
    let mut total = 0usize;
    for workers in [1usize, 4] {
        let reordered = count_reordered(workers, spawned);
        println!(
            "[spawn / {workers} worker(s)] {CHUNKS} chunks x {ROUNDS} rounds: \
             reordered {reordered} ({:.1}%)",
            reordered as f64 * 100.0 / ROUNDS as f64,
        );
        total += reordered;
    }

    // This does not fix "reordering happens" as a specification; it records that this shape does not
    // guarantee order. 0 means the net stopped catching it, not that it became safe.
    assert!(
        total > 0,
        "spawning never reordered anything: ordering is not guaranteed, more likely this machine \
         does not hit it. Check CHUNKS/ROUNDS."
    );
}

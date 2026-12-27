//! Gives each pane's shell its own systemd scope (Linux).
//!
//! Otherwise everything typed into any pane is in the app's scope, and when `systemd-oomd` picks that
//! cgroup, one heavy build takes the window and every other pane with it.
//!
//! Right after a shell starts, the user's systemd manager is asked over D-Bus to move it into a transient
//! scope, like GNOME Terminal's `vte-spawn-*.scope`. This is best effort: without a user bus or systemd,
//! or on refusal, the pane stays where it is after one warning, and it never fails to start.
//!
//! Processes forked in the few milliseconds before the move stay in the app's scope; these are short-lived
//! startup helpers, and VTE has the same window.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use zbus::blocking::Connection;
use zbus::zvariant::Value;

/// One connection to the session bus for the whole process. `None` once connecting has failed:
/// later panes do not try again.
static BUS: OnceLock<Option<Connection>> = OnceLock::new();
/// Warn once per process, not once per pane.
static WARNED: AtomicBool = AtomicBool::new(false);

/// `app-argotty-pane-<pid>-<generation>.scope`. The `app-` prefix follows the XDG naming the desktop
/// uses for app scopes; pids are reused, so the session's generation keeps the name unique.
fn unit_name(pid: u32, generation: u64) -> String {
    format!("app-argotty-pane-{pid}-{generation}.scope")
}

/// The transient unit's properties.
fn properties(pid: u32, shell: &str) -> Vec<(&'static str, Value<'static>)> {
    vec![
        ("PIDs", Value::from(vec![pid])),
        (
            "Description",
            Value::from(format!("Argotty pane ({shell})")),
        ),
        // An empty scope and a failed one (oomd killed it) are both collected, not left listed.
        ("CollectMode", Value::from("inactive-or-failed")),
        ("Slice", Value::from("app.slice")),
    ]
}

fn warn_once(what: &str) {
    if !WARNED.swap(true, Ordering::Relaxed) {
        eprintln!("[argotty] pane scope: {what} (panes stay in the app's scope)");
    }
}

/// Moves `pid` into a scope of its own. Blocking (one D-Bus round trip): call it off the async
/// workers. Never fails the caller.
pub fn place(pid: u32, generation: u64, shell: &str) {
    let bus = BUS.get_or_init(|| match Connection::session() {
        Ok(conn) => Some(conn),
        Err(e) => {
            warn_once(&format!("no session bus: {e}"));
            None
        }
    });
    let Some(bus) = bus else { return };
    let name = unit_name(pid, generation);
    let aux: Vec<(&str, Vec<(&str, Value)>)> = Vec::new();
    if let Err(e) = bus.call_method(
        Some("org.freedesktop.systemd1"),
        "/org/freedesktop/systemd1",
        Some("org.freedesktop.systemd1.Manager"),
        "StartTransientUnit",
        &(name.as_str(), "fail", properties(pid, shell), aux),
    ) {
        warn_once(&format!("StartTransientUnit {name}: {e}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_unit_name_is_an_app_scope_unique_per_session() {
        assert_eq!(unit_name(4242, 7), "app-argotty-pane-4242-7.scope");
        assert_ne!(unit_name(4242, 7), unit_name(4242, 8));
    }

    #[test]
    fn the_properties_move_the_pid_and_collect_failed_scopes() {
        let props = properties(4242, "hsh");
        let get = |k: &str| props.iter().find(|(n, _)| *n == k).map(|(_, v)| v.clone());
        assert_eq!(get("PIDs"), Some(Value::from(vec![4242u32])));
        assert_eq!(get("CollectMode"), Some(Value::from("inactive-or-failed")));
        assert_eq!(get("Slice"), Some(Value::from("app.slice")));
        assert_eq!(
            get("Description"),
            Some(Value::from("Argotty pane (hsh)".to_string()))
        );
    }
}

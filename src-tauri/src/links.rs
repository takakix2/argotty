//! Opening a link in the person's browser (the board, the licence list).
//!
//! One door for every link, in Rust: only `http(s)` goes out, and inside an AppImage the browser is
//! started with the host's environment (`appimage.rs`) — through the opener plugin it would inherit
//! the mount's libraries and fail before opening anything.

/// Only links to the web: no `file:`, no `javascript:`, no custom schemes that start local apps.
fn is_web_link(url: &str) -> bool {
    let lower = url.trim_start().to_ascii_lowercase();
    lower.starts_with("https://") || lower.starts_with("http://")
}

#[tauri::command]
pub fn open_link(app: tauri::AppHandle, url: String) -> Result<(), String> {
    if !is_web_link(&url) {
        return Err(format!("not an http(s) link: {url}"));
    }
    #[cfg(target_os = "linux")]
    if let Some(result) = crate::appimage::open_with_host_apps(&url) {
        return result;
    }
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::is_web_link;

    #[test]
    fn only_web_links_go_out() {
        assert!(is_web_link("https://example.com/a"));
        assert!(is_web_link("HTTP://example.com"));
        for not in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "vscode://x",
            "ftp://h",
            "/etc",
            "",
            "httpx://h",
        ] {
            assert!(!is_web_link(not), "{not}");
        }
    }
}

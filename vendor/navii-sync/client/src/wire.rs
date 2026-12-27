//! What goes to the server: the envelope of one file, how it is sealed, and how keys are derived.
//! Stored data depends on every byte of this; the tests hold values written by the first version.

use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::path::Path;

/// AES-256-GCM; the nonce leads the blob.
const NONCE_LEN: usize = 12;

/// Where the losing side of a conflict is kept, inside the synced folder.
pub const CONFLICTS_DIR: &str = ".tabula/conflicts";

#[derive(Serialize, Deserialize)]
pub struct Envelope {
    pub v: u8,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_b64: Option<String>,
    /// A deletion; `mtime_ms` is then when it was noticed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub deleted: bool,
    pub mtime_ms: u64,
}

pub fn encrypt(key: &[u8; 32], plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(key));
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let sealed = cipher
        .encrypt(&nonce, plaintext)
        .map_err(|e| format!("Encrypt failed: {e}"))?;
    let mut blob = Vec::with_capacity(NONCE_LEN + sealed.len());
    blob.extend_from_slice(&nonce);
    blob.extend_from_slice(&sealed);
    Ok(blob)
}

pub fn decrypt(key: &[u8; 32], blob: &[u8]) -> Result<Vec<u8>, String> {
    if blob.len() <= NONCE_LEN {
        return Err("Blob too short".into());
    }
    Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(key))
        .decrypt(Nonce::from_slice(&blob[..NONCE_LEN]), &blob[NONCE_LEN..])
        .map_err(|e| format!("Decrypt failed (wrong passphrase?): {e}"))
}

/// Argon2id with `salt` of at least 8 bytes (shorter is a programming error).
pub fn derive_key(passphrase: &str, salt: &str) -> [u8; 32] {
    let mut out = [0u8; 32];
    argon2::Argon2::default()
        .hash_password_into(passphrase.as_bytes(), salt.as_bytes(), &mut out)
        .expect("argon2id key derivation");
    out
}

/// The form that is uploaded and compared: Markdown with CRLF made LF, anything else as it is.
pub fn wire_content<'a>(path: &str, bytes: &'a [u8]) -> Cow<'a, [u8]> {
    let markdown = path
        .rsplit_once('.')
        .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("md"));
    if !markdown || !bytes.windows(2).any(|w| w == b"\r\n") {
        return Cow::Borrowed(bytes);
    }
    let mut out = Vec::with_capacity(bytes.len());
    let mut rest = bytes.iter().peekable();
    while let Some(&byte) = rest.next() {
        if byte != b'\r' || rest.peek() != Some(&&b'\n') {
            out.push(byte);
        }
    }
    Cow::Owned(out)
}

pub fn content_sha(path: &str, bytes: &[u8]) -> String {
    Sha256::digest(wire_content(path, bytes))
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// `notes/idea.md` → `.tabula/conflicts/notes/idea.sync-conflict-<host>-<time>.md`: unique, so copies
/// do not collide, and it keeps the folders.
pub fn conflict_copy_path(path: &str) -> String {
    let host: String = gethostname::gethostname()
        .to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let time = chrono::Local::now().format("%Y%m%dT%H%M%S");
    let of = Path::new(path);
    let stem = of
        .file_stem()
        .map_or_else(|| path.into(), |s| s.to_string_lossy());
    let suffix = of
        .extension()
        .map_or_else(String::new, |e| format!(".{}", e.to_string_lossy()));
    let name = format!("{stem}.sync-conflict-{host}-{time}{suffix}");
    match of.parent().filter(|dir| !dir.as_os_str().is_empty()) {
        Some(dir) => format!(
            "{CONFLICTS_DIR}/{}/{name}",
            dir.to_string_lossy().replace('\\', "/")
        ),
        None => format!("{CONFLICTS_DIR}/{name}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0123456789abcdef0123456789abcdef";

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn unhex(text: &str) -> Vec<u8> {
        (0..text.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap())
            .collect()
    }

    #[test]
    fn stored_data_still_reads() {
        let key = derive_key("phrase", ID);
        assert_eq!(
            hex(&key),
            "c060242b5238defc9cf6d0daa09b2f634100c0d939c52c58636ab71cc0ca0486"
        );
        assert_eq!(
            hex(&derive_key("phrase", "path:00112233")),
            "9170a601ff6152bf44fb3fbdf37a155036bff922121e7096920fa5f376f9e74d"
        );
        let sealed = unhex("a6ec05c5792798bfdd5a923cecda3e371f60632ac52fc3091af03d21d5965c70a03a");
        assert_eq!(decrypt(&key, &sealed).unwrap(), "記憶".as_bytes());
        assert_eq!(decrypt(&key, &encrypt(&key, b"x").unwrap()).unwrap(), b"x");
    }

    #[test]
    fn envelope_and_fingerprint_are_unchanged() {
        assert_eq!(
            content_sha("a.md", b"x\r\ny\rz\r\n"),
            "82dbb55cb9cdf4640e4bb169ca325d0bea4ef459c46623fff6dcc30cc20997f8"
        );
        let mut envelope = Envelope {
            v: 2,
            path: "d/a.md".into(),
            content_b64: Some("eA==".into()),
            deleted: false,
            mtime_ms: 5,
        };
        assert_eq!(
            serde_json::to_string(&envelope).unwrap(),
            r#"{"v":2,"path":"d/a.md","content_b64":"eA==","mtime_ms":5}"#
        );
        (envelope.content_b64, envelope.deleted) = (None, true);
        assert_eq!(
            serde_json::to_string(&envelope).unwrap(),
            r#"{"v":2,"path":"d/a.md","deleted":true,"mtime_ms":5}"#
        );
    }

    #[test]
    fn conflict_copy_keeps_folder_and_extension() {
        let copy = conflict_copy_path("notes/idea.md");
        assert!(copy.starts_with(".tabula/conflicts/notes/idea.sync-conflict-"));
        assert!(copy.ends_with(".md"));
    }
}

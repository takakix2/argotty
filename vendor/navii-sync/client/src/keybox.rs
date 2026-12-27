//! What is made of the account password, on this machine. It never leaves: Firebase is given one value
//! derived from it to sign in with, and another, never sent anywhere, locks the recovery phrase that
//! the server keeps, so that a new machine only signs in.

use crate::server::Server;
use crate::wire;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use hmac::{Hmac, Mac};
use sha2::Sha256;

fn raw(email: &str, password: &str) -> [u8; 32] {
    let owner = format!("keybox:{}", email.trim().to_lowercase());
    wire::derive_key(password, &owner)
}

/// What Firebase knows as the password. One way from the key below, which cannot be had from it.
pub fn sign_in_secret(email: &str, password: &str) -> String {
    let mut mac =
        Hmac::<Sha256>::new_from_slice(&raw(email, password)).expect("any length is a key");
    mac.update(b"sign-in");
    B64.encode(mac.finalize().into_bytes())
}

/// What a machine keeps after signing in, instead of the password.
pub fn key(email: &str, password: &str) -> String {
    B64.encode(raw(email, password))
}

fn decode(key: &str) -> Option<[u8; 32]> {
    B64.decode(key).ok()?.try_into().ok()
}

fn seal(key: &[u8; 32], phrase: &str) -> Result<String, String> {
    Ok(B64.encode(wire::encrypt(key, phrase.as_bytes())?))
}

/// `None`: locked with another password, or not readable.
fn open(key: &[u8; 32], sealed: &str) -> Option<String> {
    let bytes = wire::decrypt(key, &B64.decode(sealed).ok()?).ok()?;
    String::from_utf8(bytes).ok()
}

/// The phrase the server holds, if this machine's key opens it.
pub fn fetch(server: &Server) -> Result<Option<String>, String> {
    let Some(key) = decode(&server.config.keybox_key) else {
        return Ok(None);
    };
    Ok(server.keybox()?.and_then(|sealed| open(&key, &sealed)))
}

/// Puts this machine's phrase there, unless it is already. After a password change this is what
/// locks it again.
pub fn deposit(server: &Server) -> Result<(), String> {
    let Some(key) = decode(&server.config.keybox_key) else {
        return Ok(());
    };
    if fetch(server)?.as_deref() == Some(server.config.phrase.as_str()) {
        return Ok(());
    }
    server.put_keybox(&seal(&key, &server.config.phrase)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The reset page (server/web/derive.ts) computes the same; its test holds this value too.
    #[test]
    fn the_sign_in_value_is_fixed() {
        assert_eq!(
            sign_in_secret("Me@Example.com", "correct horse battery"),
            "LrCKCs7JItQnFoMmDwgEX9yI4qg+qfjUgK9M+99Hygw="
        );
    }

    #[test]
    fn firebase_is_given_neither_the_password_nor_the_key() {
        let secret = sign_in_secret("me@example.com", "correct horse battery");
        assert_eq!(
            secret,
            sign_in_secret("ME@example.com", "correct horse battery")
        );
        assert_ne!(secret, "correct horse battery");
        assert_ne!(secret, key("me@example.com", "correct horse battery"));
        assert_ne!(
            secret,
            sign_in_secret("me@example.com", "correct horse batterz")
        );
    }

    #[test]
    fn only_the_same_account_and_password_open_it() {
        let key = raw("Me@Example.com ", "correct horse");
        let sealed = seal(&key, "0123abcd").unwrap();
        let open_with = |email, password| open(&raw(email, password), &sealed);
        assert_eq!(
            open_with("me@example.com", "correct horse").as_deref(),
            Some("0123abcd")
        );
        assert_eq!(open_with("me@example.com", "wrong horse"), None);
        assert_eq!(open_with("you@example.com", "correct horse"), None);
    }
}

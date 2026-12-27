//! Firebase Authentication over REST: no SDK and no window.

use crate::config;
use serde_json::{json, Value};

/// The web API key of argotty's Firebase project (argotty-76521). A public identifier, not a secret.
const API_KEY: &str = "AIzaSyA5Wl1qN5NcCJ5f_tFKGCOWqEeMSHsR0qI";
const ACCOUNTS: &str = "https://identitytoolkit.googleapis.com/v1/accounts";

fn post(url: &str, body: Value) -> Result<Value, String> {
    let res = reqwest::blocking::Client::new()
        .post(url)
        .json(&body)
        .send()
        .map_err(|e| e.to_string())?;
    let ok = res.status().is_success();
    let value: Value = res.json().map_err(|e| e.to_string())?;
    if ok {
        Ok(value)
    } else {
        Err(value["error"]["message"]
            .as_str()
            .unwrap_or("sign-in failed")
            .to_string())
    }
}

pub enum SignIn {
    /// The refresh token to keep.
    Done(String),
    /// A confirmation mail was (re)sent; sign in again once its link has been opened.
    Unconfirmed,
}

/// `signInWithPassword`, or `signUp` when `create`.
pub fn sign_in(email: &str, password: &str, create: bool) -> Result<SignIn, String> {
    let action = if create {
        "signUp"
    } else {
        "signInWithPassword"
    };
    let body = json!({ "email": email, "password": password, "returnSecureToken": true });
    let signed = post(&format!("{ACCOUNTS}:{action}?key={API_KEY}"), body)?;
    let id_token = signed["idToken"].as_str().ok_or("no idToken")?;
    let looked = post(
        &format!("{ACCOUNTS}:lookup?key={API_KEY}"),
        json!({ "idToken": id_token }),
    )?;
    if looked["users"][0]["emailVerified"] != Value::Bool(true) {
        post(
            &format!("{ACCOUNTS}:sendOobCode?key={API_KEY}"),
            json!({ "requestType": "VERIFY_EMAIL", "idToken": id_token }),
        )?;
        return Ok(SignIn::Unconfirmed);
    }
    Ok(SignIn::Done(
        signed["refreshToken"]
            .as_str()
            .ok_or("no refreshToken")?
            .to_string(),
    ))
}

/// The ID token, renewed before it runs out.
pub struct Token {
    refresh: String,
    cached: Option<(String, std::time::Instant)>,
}

impl Token {
    pub fn new(refresh: String) -> Self {
        Token {
            refresh,
            cached: None,
        }
    }

    pub fn get(&mut self) -> Result<String, String> {
        // For the local end-to-end run, whose server trusts its own test key.
        if let Ok(token) = std::env::var("TABULA_MEMORY_SYNC_ID_TOKEN") {
            return Ok(token);
        }
        if let Some((token, at)) = &self.cached {
            if at.elapsed().as_secs() < 50 * 60 {
                return Ok(token.clone());
            }
        }
        if self.refresh.is_empty() {
            return Err("not signed in: run `login`".into());
        }
        let body = json!({ "grant_type": "refresh_token", "refresh_token": self.refresh });
        let renewed = post(
            &format!("https://securetoken.googleapis.com/v1/token?key={API_KEY}"),
            body,
        )?;
        let token = renewed["id_token"]
            .as_str()
            .ok_or("no id_token")?
            .to_string();
        if let Some(next) = renewed["refresh_token"].as_str() {
            if next != self.refresh {
                self.refresh = next.to_string();
                let mut config = config::load()?;
                config.refresh_token = next.to_string();
                config::save("config.json", &config)?;
            }
        }
        // `elapsed` does not run while a machine sleeps; a 401 drops the cache (server.rs).
        self.cached = Some((token.clone(), std::time::Instant::now()));
        Ok(token)
    }

    pub fn forget(&mut self) {
        self.cached = None;
    }
}

/// Checks the password again, for deleting the account: an ID token the server sees as fresh, and
/// whether the address is confirmed (only then can the server hold anything).
pub fn confirm(email: &str, password: &str) -> Result<(String, bool), String> {
    let body = json!({ "email": email, "password": password, "returnSecureToken": true });
    let signed = post(
        &format!("{ACCOUNTS}:signInWithPassword?key={API_KEY}"),
        body,
    )?;
    let id_token = signed["idToken"].as_str().ok_or("no idToken")?.to_string();
    let looked = post(
        &format!("{ACCOUNTS}:lookup?key={API_KEY}"),
        json!({ "idToken": id_token }),
    )?;
    Ok((
        id_token,
        looked["users"][0]["emailVerified"] == Value::Bool(true),
    ))
}

pub fn change_password(email: &str, old: &str, new: &str) -> Result<(), String> {
    let (id_token, _) = confirm(email, old)?;
    post(
        &format!("{ACCOUNTS}:update?key={API_KEY}"),
        json!({ "idToken": id_token, "password": new, "returnSecureToken": false }),
    )
    .map(|_| ())
}

/// Sends the mail whose link opens the reset page (server/web). Firebase answers the same
/// whether or not the address is registered.
pub fn send_reset(email: &str) -> Result<(), String> {
    post(
        &format!("{ACCOUNTS}:sendOobCode?key={API_KEY}"),
        json!({ "requestType": "PASSWORD_RESET", "email": email }),
    )
    .map(|_| ())
}

/// Removes the sign-in itself.
pub fn delete_user(id_token: &str) -> Result<(), String> {
    post(
        &format!("{ACCOUNTS}:delete?key={API_KEY}"),
        json!({ "idToken": id_token }),
    )
    .map(|_| ())
}

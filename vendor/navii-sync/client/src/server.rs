//! The calls of docs/PROTOCOL.md.

use crate::auth::Token;
use crate::config::Config;
use reqwest::blocking::{Client, RequestBuilder, Response};
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Mutex;

#[derive(Deserialize)]
pub struct Entry {
    pub path_key: String,
    pub seq: u64,
    pub blob_id: Option<String>,
    pub deleted: bool,
}

#[derive(Deserialize)]
pub struct Page {
    pub entries: Vec<Entry>,
    pub more: bool,
}

#[derive(Serialize)]
pub struct Change {
    pub path_key: String,
    pub base_seq: u64,
    pub blob_id: Option<String>,
    pub deleted: bool,
}

#[derive(Deserialize)]
pub struct Outcome {
    pub path_key: String,
    pub status: String,
    #[serde(default)]
    pub seq: u64,
}

#[derive(Deserialize)]
pub struct Vault {
    pub vault_id: String,
    pub salt: String,
    pub label: String,
    #[serde(default)]
    pub kind: Option<String>,
}

pub struct Server {
    pub config: Config,
    token: Mutex<Token>,
    client: Client,
}

impl Server {
    pub fn new(config: Config) -> Self {
        let client = Client::builder()
            .timeout(std::time::Duration::from_secs(120))
            .build()
            .expect("http client");
        let token = Mutex::new(Token::new(config.refresh_token.clone()));
        Server {
            config,
            token,
            client,
        }
    }

    pub fn id_token(&self) -> Result<String, String> {
        self.token.lock().expect("token").get()
    }

    fn send(
        &self,
        method: Method,
        path: &str,
        build: impl FnOnce(RequestBuilder) -> RequestBuilder,
    ) -> Result<Response, String> {
        let token = self.id_token()?;
        let request = self
            .client
            .request(method, format!("{}{path}", self.config.server))
            .bearer_auth(token)
            .header("X-Device-Id", &self.config.device_id);
        let res = build(request)
            .send()
            .map_err(|e| format!("cannot reach the server: {e}"))?;
        if res.status() == StatusCode::UNAUTHORIZED {
            self.token.lock().expect("token").forget();
        }
        if res.status().is_success() {
            return Ok(res);
        }
        let status = res.status();
        Err(format!(
            "{path}: HTTP {status} {}",
            res.text().unwrap_or_default()
        ))
    }

    fn json<T: serde::de::DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<T, String> {
        let res = self.send(method, path, |r| match body {
            Some(body) => r.json(&body),
            None => r,
        })?;
        res.json().map_err(|e| format!("{path}: {e}"))
    }

    pub fn vaults(&self) -> Result<Vec<Vault>, String> {
        #[derive(Deserialize)]
        struct All {
            vaults: Vec<Vault>,
        }
        Ok(self.json::<All>(Method::GET, "/v1/vaults", None)?.vaults)
    }

    pub fn put_vault(&self, vault_id: &str, salt: &str, label: &str) -> Result<(), String> {
        let body = json!({ "salt": salt, "label": label, "kind": self.config.slot.kind() });
        self.json::<Value>(Method::PUT, &format!("/v1/vaults/{vault_id}"), Some(body))
            .map(|_| ())
    }

    /// Tells the server what this vault is, if it was made before clients said so.
    pub fn declare_kind(&self) -> Result<(), String> {
        let Some(kind) = self.config.slot.kind() else {
            return Ok(());
        };
        let vaults = self.vaults()?;
        match vaults.iter().find(|v| v.vault_id == self.config.vault_id) {
            Some(vault) if vault.kind.as_deref() != Some(kind) => {
                self.put_vault(&vault.vault_id, &vault.salt, &vault.label)
            }
            _ => Ok(()),
        }
    }

    pub fn keybox(&self) -> Result<Option<String>, String> {
        #[derive(Deserialize)]
        struct Held {
            value: Option<String>,
        }
        Ok(self.json::<Held>(Method::GET, "/v1/key", None)?.value)
    }

    pub fn put_keybox(&self, value: &str) -> Result<(), String> {
        self.json::<Value>(Method::PUT, "/v1/key", Some(json!({ "value": value })))
            .map(|_| ())
    }

    pub fn changes(&self, since: u64) -> Result<Page, String> {
        let path = format!("/v1/vaults/{}/changes?since={since}", self.config.vault_id);
        self.json(Method::GET, &path, None)
    }

    pub fn put_blob(&self, blob_id: &str, bytes: Vec<u8>) -> Result<(), String> {
        let path = format!("/v1/vaults/{}/blobs/{blob_id}", self.config.vault_id);
        self.send(Method::PUT, &path, |r| r.body(bytes)).map(|_| ())
    }

    pub fn get_blob(&self, blob_id: &str) -> Result<Vec<u8>, String> {
        let path = format!("/v1/vaults/{}/blobs/{blob_id}", self.config.vault_id);
        let res = self.send(Method::GET, &path, |r| r)?;
        res.bytes().map(|b| b.to_vec()).map_err(|e| e.to_string())
    }

    pub fn commit(&self, changes: &[Change]) -> Result<Vec<Outcome>, String> {
        #[derive(Deserialize)]
        struct Done {
            results: Vec<Outcome>,
        }
        let path = format!("/v1/vaults/{}/commit", self.config.vault_id);
        Ok(self
            .json::<Done>(Method::POST, &path, Some(json!({ "changes": changes })))?
            .results)
    }
}

/// `id_token` must come from a password entered just now.
pub fn delete_account(server: &str, id_token: &str, device_id: &str) -> Result<(), String> {
    let res = Client::new()
        .delete(format!("{server}/v1/account"))
        .bearer_auth(id_token)
        .header("X-Device-Id", device_id)
        .send()
        .map_err(|e| format!("cannot reach the server: {e}"))?;
    let status = res.status();
    match status.is_success() {
        true => Ok(()),
        false => Err(format!(
            "/v1/account: HTTP {status} {}",
            res.text().unwrap_or_default()
        )),
    }
}

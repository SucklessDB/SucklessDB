//! What the frontend can call. Each command only finds the server and hands over.

pub mod connections;
pub mod export;
pub mod query;
pub mod rows;
pub mod settings;
pub mod structure;

use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};

use serde::Deserialize;
use specta::Type;

use crate::{
    connection_store::ConnectionStore,
    error::AppResult,
    secrets::SecretStore,
    server::{Server, Sessions},
};

/// Takes the suggested name and the extension. Waits for the user, so never call it on the main thread.
pub type AskWhereToSave = Arc<dyn Fn(&str, &str) -> Option<PathBuf> + Send + Sync>;

pub struct AppState {
    pub connections: ConnectionStore,
    pub secrets: Arc<dyn SecretStore>,
    pub sessions: Sessions,
    pub known_hosts: PathBuf,
    pub settings: PathBuf,
    pub ask_where_to_save: AskWhereToSave,
    /// Where the user chose to save the next export.
    pub export_path: Mutex<Option<PathBuf>>,
}

/// One database of one connected server.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseRef {
    pub connection: String,
    pub database: String,
}

impl AppState {
    async fn server(&self, at: &DatabaseRef) -> AppResult<Arc<Server>> {
        self.sessions.get(&at.connection).await
    }
}

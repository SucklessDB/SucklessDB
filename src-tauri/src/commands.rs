//! What the frontend can call. Each command only finds the server and hands over.

pub mod connections;
pub mod export;
pub mod query;
pub mod rows;
pub mod settings;
pub mod structure;

use std::{path::PathBuf, sync::Arc};

use serde::Deserialize;
use specta::Type;

use crate::{
    connection_store::ConnectionStore,
    error::AppResult,
    secrets::SecretStore,
    server::{Server, Sessions},
};

pub struct AppState {
    pub connections: ConnectionStore,
    pub secrets: Arc<dyn SecretStore>,
    pub sessions: Sessions,
    pub known_hosts: PathBuf,
    pub settings: PathBuf,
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

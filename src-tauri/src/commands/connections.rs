use specta::specta;
use tauri::{command, State};

use super::AppState;
use crate::{
    error::{AppError, AppResult},
    secrets::Secrets,
    server::Server,
    shared_types::connection::{ConnectionConfig, SavedConnection, SecretsInput, ServerInfo},
};

#[specta]
#[command]
pub fn list_connections(state: State<'_, AppState>) -> AppResult<Vec<SavedConnection>> {
    state.connections.list()
}

/// A saved password only goes to the server it was typed for.
fn refuse_other_server(state: &AppState, id: &str, config: &ConnectionConfig, typed: &SecretsInput) -> AppResult<()> {
    let servers = |c: &ConnectionConfig| (c.host.clone(), c.ssh.as_ref().map(|ssh| ssh.host.clone()));
    if state.connections.get(id).is_ok_and(|saved| servers(&saved) == servers(config)) {
        return Ok(());
    }
    let stored = state.secrets.load(id)?;
    let reused = |typed: &Option<String>, stored: &Option<String>| typed.is_none() && stored.is_some();
    let ssh =
        reused(&typed.ssh_password, &stored.ssh_password) || reused(&typed.ssh_passphrase, &stored.ssh_passphrase);
    if reused(&typed.password, &stored.password) || config.ssh.is_some() && ssh {
        return Err(AppError::invalid("This is another server than before. Type the password for it again."));
    }
    Ok(())
}

/// Creates a connection when `id` is null. Returns its id.
#[specta]
#[command(async)]
pub fn save_connection(
    state: State<'_, AppState>,
    id: Option<String>,
    config: ConnectionConfig,
    secrets: SecretsInput,
) -> AppResult<String> {
    if let Some(id) = &id {
        refuse_other_server(&state, id, &config, &secrets)?;
    }
    let id = id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    state.secrets.save(&id, &secrets)?;
    state.connections.put(&id, config)?;
    Ok(id)
}

#[specta]
#[command]
pub async fn delete_connection(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.sessions.remove(&id).await;
    state.connections.remove(&id)?;
    state.secrets.forget(&id)
}

/// Tries what is in the form. Secrets left out are taken from the saved connection `id`.
#[specta]
#[command]
pub async fn test_connection(
    state: State<'_, AppState>,
    id: Option<String>,
    config: ConnectionConfig,
    secrets: SecretsInput,
    trusted_host: Option<String>,
) -> AppResult<ServerInfo> {
    let stored = match id {
        Some(id) => {
            refuse_other_server(&state, &id, &config, &secrets)?;
            state.secrets.load(&id)?
        }
        None => Secrets::default(),
    };
    let secrets = stored.with_input(secrets);
    let (_, info) = Server::connect(config, secrets, state.known_hosts.clone(), trusted_host.as_deref()).await?;
    Ok(info)
}

#[specta]
#[command]
pub async fn connect(state: State<'_, AppState>, id: String, trusted_host: Option<String>) -> AppResult<ServerInfo> {
    if let Ok(server) = state.sessions.get(&id).await {
        return server.databases().await;
    }
    let (config, secrets) = (state.connections.get(&id)?, state.secrets.load(&id)?);
    let (server, info) = Server::connect(config, secrets, state.known_hosts.clone(), trusted_host.as_deref()).await?;
    state.sessions.insert(id, server).await;
    Ok(info)
}

#[specta]
#[command]
pub async fn disconnect(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.sessions.remove(&id).await;
    Ok(())
}

use specta::specta;
use tauri::{command, State};

use super::{AppState, DatabaseRef};
use crate::{error::AppResult, shared_types::rows::QueryResult};

/// Runs one statement. `run_id` is chosen by the caller, so it can cancel before the answer comes.
#[specta]
#[command]
pub async fn run_query(
    state: State<'_, AppState>,
    at: DatabaseRef,
    run_id: String,
    sql: String,
    limit: u32,
) -> AppResult<QueryResult> {
    state.server(&at).await?.run(&at.database, &run_id, &sql, limit).await
}

#[specta]
#[command]
pub async fn cancel_query(state: State<'_, AppState>, at: DatabaseRef, run_id: String) -> AppResult<()> {
    state.server(&at).await?.cancel(&run_id).await
}

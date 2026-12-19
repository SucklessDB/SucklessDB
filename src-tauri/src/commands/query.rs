use specta::specta;
use tauri::{command, State};

use super::{AppState, DatabaseRef};
use crate::{
    error::AppResult,
    shared_types::{plan::QueryPlan, rows::QueryResult},
};

/// Runs one statement. `run_id` is chosen by the caller, so it can cancel before the answer comes.
/// With `read_only` a statement that writes after all fails with the `readOnly` error.
#[specta]
#[command]
pub async fn run_query(
    state: State<'_, AppState>,
    at: DatabaseRef,
    run_id: String,
    sql: String,
    limit: u32,
    read_only: bool,
) -> AppResult<QueryResult> {
    state.server(&at).await?.run(&at.database, &run_id, &sql, limit, read_only).await
}

#[specta]
#[command]
pub async fn cancel_query(state: State<'_, AppState>, at: DatabaseRef, run_id: String) -> AppResult<()> {
    state.server(&at).await?.cancel(&run_id).await
}

/// How the server would answer a statement. With `measure` it runs, but cannot write anything.
#[specta]
#[command]
pub async fn explain_query(
    state: State<'_, AppState>,
    at: DatabaseRef,
    run_id: String,
    sql: String,
    measure: bool,
) -> AppResult<QueryPlan> {
    state.server(&at).await?.explain(&at.database, &run_id, &sql, measure).await
}

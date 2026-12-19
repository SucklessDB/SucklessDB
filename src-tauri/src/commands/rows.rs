use specta::specta;
use tauri::{command, State};

use super::{AppState, DatabaseRef};
use crate::{
    error::AppResult,
    server::{self, Place},
    shared_types::{
        change::{CopyRequest, CopySummary, TableChanges},
        rows::{RowPage, RowSelection},
    },
};

#[specta]
#[command]
pub async fn fetch_rows(
    state: State<'_, AppState>,
    at: DatabaseRef,
    selection: RowSelection,
    offset: u32,
    limit: u32,
) -> AppResult<RowPage> {
    state.server(&at).await?.rows(&at.database, &selection, offset, limit).await
}

/// Null when counting would take too long.
#[specta]
#[command]
pub async fn count_rows(
    state: State<'_, AppState>,
    at: DatabaseRef,
    selection: RowSelection,
) -> AppResult<Option<i64>> {
    state.server(&at).await?.count(&at.database, &selection).await
}

/// The statements `apply_changes` would run.
#[specta]
#[command]
pub async fn preview_changes(
    state: State<'_, AppState>,
    at: DatabaseRef,
    changes: Vec<TableChanges>,
) -> AppResult<Vec<String>> {
    state.server(&at).await?.plan_changes(&at.database, &changes).await
}

#[specta]
#[command]
pub async fn apply_changes(state: State<'_, AppState>, at: DatabaseRef, changes: Vec<TableChanges>) -> AppResult<()> {
    state.server(&at).await?.apply_changes(&at.database, &changes).await
}

/// With `write` unset only reports what would be copied.
#[specta]
#[command]
pub async fn copy_rows(
    state: State<'_, AppState>,
    from: DatabaseRef,
    to: DatabaseRef,
    request: CopyRequest,
    write: bool,
) -> AppResult<CopySummary> {
    let (source, target) = (state.server(&from).await?, state.server(&to).await?);
    let from = Place { server: &source, database: &from.database };
    let to = Place { server: &target, database: &to.database };
    server::copy_rows(from, to, &request, write).await
}

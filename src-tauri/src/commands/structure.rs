use specta::specta;
use tauri::{command, State};

use super::{AppState, DatabaseRef};
use crate::{
    error::AppResult,
    shared_types::{
        catalog::{Catalog, ObjectRef},
        change::SchemaChange,
    },
};

#[specta]
#[command]
pub async fn load_catalog(state: State<'_, AppState>, at: DatabaseRef) -> AppResult<Catalog> {
    Ok((*state.server(&at).await?.reload_catalog(&at.database).await?).clone())
}

#[specta]
#[command]
pub async fn object_definition(state: State<'_, AppState>, at: DatabaseRef, object: ObjectRef) -> AppResult<String> {
    state.server(&at).await?.definition(&at.database, &object).await
}

/// The statements `apply_schema_change` would run.
#[specta]
#[command]
pub async fn preview_schema_change(
    state: State<'_, AppState>,
    at: DatabaseRef,
    change: SchemaChange,
) -> AppResult<Vec<String>> {
    state.server(&at).await?.plan_schema_change(&at.database, &change).await
}

#[specta]
#[command]
pub async fn apply_schema_change(
    state: State<'_, AppState>,
    at: DatabaseRef,
    change: SchemaChange,
) -> AppResult<Catalog> {
    Ok((*state.server(&at).await?.apply_schema_change(&at.database, &change).await?).clone())
}

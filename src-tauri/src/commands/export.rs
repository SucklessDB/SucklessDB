use std::{fs::File, io::BufWriter};

use specta::specta;
use tauri::{command, State};

use super::{AppState, DatabaseRef};
use crate::{
    error::{AppError, AppResult},
    shared_types::export::ExportRequest,
};

/// More would not fit into the memory, and no other program would take it.
const MAX_TEXT_ROWS: u32 = 100_000;

/// For the preview and the clipboard.
#[specta]
#[command]
pub async fn export_text(state: State<'_, AppState>, at: DatabaseRef, mut request: ExportRequest) -> AppResult<String> {
    request.limit = Some(request.limit.map_or(MAX_TEXT_ROWS + 1, |limit| limit.min(MAX_TEXT_ROWS)));
    let (bytes, written) = state.server(&at).await?.export(&at.database, request, Vec::new()).await?;
    if written > MAX_TEXT_ROWS as usize {
        return Err(AppError::invalid("Only 100,000 rows can be copied at once. Save them to a file instead."));
    }
    String::from_utf8(bytes).map_err(|_| AppError::invalid("The rows are not text"))
}

/// Asks where to save and remembers the answer, so the window itself can never say where to write.
/// Returns the name of the file, or null when the user changed their mind.
#[specta]
#[command]
pub async fn choose_export_file(
    state: State<'_, AppState>,
    name: String,
    extension: String,
) -> AppResult<Option<String>> {
    let ask = state.ask_where_to_save.clone();
    let path = tauri::async_runtime::spawn_blocking(move || ask(&name, &extension))
        .await
        .map_err(|e| AppError::storage(format!("Could not ask where to save: {e}")))?;
    let name = path.as_ref().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned());
    *state.export_path.lock().unwrap_or_else(|e| e.into_inner()) = path;
    Ok(name)
}

/// Writes the file chosen by `choose_export_file`, once. Writes next to it first, so a failed export
/// never replaces a good file. Returns the row count.
#[specta]
#[command]
pub async fn export_file(state: State<'_, AppState>, at: DatabaseRef, request: ExportRequest) -> AppResult<u32> {
    let chosen = state.export_path.lock().unwrap_or_else(|e| e.into_inner()).take();
    let path = chosen.ok_or_else(|| AppError::invalid("Choose where to save first"))?;
    let server = state.server(&at).await?;
    let mut partial = path.clone().into_os_string();
    partial.push(".part");
    let out = BufWriter::new(File::create(&partial)?);
    match server.export(&at.database, request, out).await {
        Ok((_, written)) => {
            std::fs::rename(&partial, &path)?;
            Ok(written as u32)
        }
        Err(error) => {
            let _ = std::fs::remove_file(&partial);
            Err(error)
        }
    }
}

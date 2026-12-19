use std::{fs::File, io::BufWriter, path::PathBuf};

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

/// Writes next to `path` first, so a failed export never replaces a good file. Returns the row count.
#[specta]
#[command]
pub async fn export_file(
    state: State<'_, AppState>,
    at: DatabaseRef,
    request: ExportRequest,
    path: PathBuf,
) -> AppResult<u32> {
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

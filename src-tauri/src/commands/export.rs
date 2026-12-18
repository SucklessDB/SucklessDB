use std::{fs::File, io::BufWriter, path::PathBuf};

use specta::specta;
use tauri::{command, State};

use super::{AppState, DatabaseRef};
use crate::{
    error::{AppError, AppResult},
    shared_types::export::ExportRequest,
};

/// For the preview and the clipboard.
#[specta]
#[command]
pub async fn export_text(state: State<'_, AppState>, at: DatabaseRef, request: ExportRequest) -> AppResult<String> {
    let (bytes, _) = state.server(&at).await?.export(&at.database, request, Vec::new()).await?;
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

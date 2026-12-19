use std::{io::ErrorKind, path::Path};

use serde::Serialize;
use specta::{specta, Type};
use tauri::{command, State};

use super::AppState;
use crate::error::{AppError, AppResult};

/// The file the user writes settings in. Only the frontend knows what they mean.
#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SettingsFile {
    pub path: String,
    /// Null when there is no file yet.
    pub text: Option<String>,
}

#[specta]
#[command(async)]
pub fn read_settings(state: State<'_, AppState>) -> AppResult<SettingsFile> {
    let path = &state.settings;
    Ok(SettingsFile { path: path.display().to_string(), text: read(path)? })
}

#[specta]
#[command(async)]
pub fn write_settings(state: State<'_, AppState>, text: String) -> AppResult<()> {
    write(&state.settings, &text)
}

fn read(path: &Path) -> AppResult<Option<String>> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(AppError::storage(format!("Could not read {}: {error}", path.display()))),
    }
}

/// Into the file itself, because it can be a link to somebody's dotfiles.
fn write(path: &Path, text: &str) -> AppResult<()> {
    let write = || {
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder)?;
        }
        std::fs::write(path, text)
    };
    write().map_err(|e: std::io::Error| AppError::storage(format!("Could not save {}: {e}", path.display())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_the_folder_and_reads_back() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("sucklessdb/settings.json");
        assert_eq!(read(&path).unwrap(), None);
        write(&path, "{}").unwrap();
        assert_eq!(read(&path).unwrap().as_deref(), Some("{}"));
    }
}

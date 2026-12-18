use std::{path::PathBuf, sync::Mutex};

use indexmap::IndexMap;

use crate::{
    error::{AppError, AppResult},
    shared_types::connection::{ConnectionConfig, SavedConnection},
};

/// Saved connections in one JSON file, in the order they were added.
pub struct ConnectionStore {
    path: PathBuf,
    connections: Mutex<IndexMap<String, ConnectionConfig>>,
}

impl ConnectionStore {
    /// A file that cannot be read is an error, not an empty list: saving would overwrite it.
    pub fn open(path: PathBuf) -> AppResult<Self> {
        let connections = match std::fs::read(&path) {
            Ok(json) => serde_json::from_slice(&json)
                .map_err(|e| AppError::storage(format!("{} is damaged: {e}", path.display())))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => IndexMap::new(),
            Err(error) => return Err(AppError::storage(format!("Could not read {}: {error}", path.display()))),
        };
        Ok(Self { path, connections: Mutex::new(connections) })
    }

    pub fn list(&self) -> Vec<SavedConnection> {
        let saved =
            |(id, config): (&String, &ConnectionConfig)| SavedConnection { id: id.clone(), config: config.clone() };
        self.lock().iter().map(saved).collect()
    }

    pub fn get(&self, id: &str) -> AppResult<ConnectionConfig> {
        self.lock().get(id).cloned().ok_or_else(|| AppError::invalid("This connection was deleted"))
    }

    pub fn put(&self, id: &str, config: ConnectionConfig) -> AppResult<()> {
        self.change(|all| {
            all.insert(id.to_owned(), config);
        })
    }

    pub fn remove(&self, id: &str) -> AppResult<()> {
        self.change(|all| {
            all.shift_remove(id);
        })
    }

    /// Writes a new file next to the old one and swaps them, so a crash cannot leave half a file.
    fn change(&self, edit: impl FnOnce(&mut IndexMap<String, ConnectionConfig>)) -> AppResult<()> {
        let mut connections = self.lock();
        let mut next = connections.clone();
        edit(&mut next);
        let write = || -> std::io::Result<()> {
            if let Some(folder) = self.path.parent() {
                std::fs::create_dir_all(folder)?;
            }
            let temporary = self.path.with_extension("json.tmp");
            std::fs::write(&temporary, serde_json::to_vec_pretty(&next)?)?;
            std::fs::rename(&temporary, &self.path)
        };
        write().map_err(|e| AppError::storage(format!("Could not save connections: {e}")))?;
        *connections = next;
        Ok(())
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, IndexMap<String, ConnectionConfig>> {
        self.connections.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_files_from_earlier_versions() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("connections.json");
        let old = r#"{"b":{"name":"B","is_production":true,"db_type":"MySQL","host":"h","port":3306,
                           "username":"u","database_name":"d"}}"#;
        std::fs::write(&path, old).unwrap();

        let store = ConnectionStore::open(path.clone()).unwrap();
        let config = store.get("b").unwrap();
        assert!(config.is_production && config.ssh.is_none());

        store.put("a", config.clone()).unwrap();
        let ids: Vec<_> = ConnectionStore::open(path).unwrap().list().into_iter().map(|c| c.id).collect();
        assert_eq!(ids, ["b", "a"]);
    }

    #[test]
    fn refuses_a_damaged_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("connections.json");
        std::fs::write(&path, "{").unwrap();
        assert!(ConnectionStore::open(path).is_err());
    }
}

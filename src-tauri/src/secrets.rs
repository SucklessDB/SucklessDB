use std::{collections::HashMap, sync::Mutex};

use keyring::Entry;
#[cfg(target_os = "macos")]
use security_framework::{
    item::{ItemClass, ItemSearchOptions, Reference, SearchResult},
    os::macos::keychain_item::SecKeychainItem,
};

use crate::{
    error::{AppError, AppResult},
    shared_types::connection::SecretsInput,
};

/// Passwords of one connection. They never leave the backend.
#[derive(Clone, Default)]
pub struct Secrets {
    pub password: Option<String>,
    pub ssh_password: Option<String>,
    pub ssh_passphrase: Option<String>,
}

pub trait SecretStore: Send + Sync {
    fn get(&self, key: &str) -> AppResult<Option<String>>;
    fn set(&self, key: &str, value: &str) -> AppResult<()>;
    fn delete(&self, key: &str) -> AppResult<()>;
}

/// The password keeps the plain id, where earlier versions stored it.
fn keys(id: &str) -> [String; 3] {
    [id.to_owned(), format!("{id}/ssh-password"), format!("{id}/ssh-passphrase")]
}

impl dyn SecretStore {
    pub fn load(&self, id: &str) -> AppResult<Secrets> {
        let [password, ssh_password, ssh_passphrase] = keys(id);
        Ok(Secrets {
            password: self.get(&password)?,
            ssh_password: self.get(&ssh_password)?,
            ssh_passphrase: self.get(&ssh_passphrase)?,
        })
    }

    /// Writes only what was typed. An empty text removes a stored secret.
    pub fn save(&self, id: &str, input: &SecretsInput) -> AppResult<()> {
        let values = [&input.password, &input.ssh_password, &input.ssh_passphrase];
        for (key, value) in keys(id).iter().zip(values) {
            match value.as_deref() {
                None => {}
                Some("") => self.delete(key)?,
                Some(value) => self.set(key, value)?,
            }
        }
        Ok(())
    }

    pub fn forget(&self, id: &str) -> AppResult<()> {
        keys(id).iter().try_for_each(|key| self.delete(key))
    }
}

impl Secrets {
    /// What the form holds, falling back to what is stored.
    pub fn with_input(self, input: SecretsInput) -> Self {
        Self {
            password: input.password.or(self.password),
            ssh_password: input.ssh_password.or(self.ssh_password),
            ssh_passphrase: input.ssh_passphrase.or(self.ssh_passphrase),
        }
    }
}

/// macOS Keychain, Windows Credential Manager or the Secret Service.
pub struct Keychain {
    pub service: String,
}

impl Keychain {
    fn entry(&self, key: &str) -> AppResult<Entry> {
        Entry::new(&self.service, key).map_err(keychain_error)
    }

    /// The item without its password, which any build may look up.
    #[cfg(target_os = "macos")]
    fn find(&self, key: &str) -> AppResult<Option<SecKeychainItem>> {
        const NOT_FOUND: i32 = -25300;
        let found = ItemSearchOptions::new()
            .class(ItemClass::generic_password())
            .service(&self.service)
            .account(key)
            .load_refs(true)
            .search();
        match found {
            Ok(items) => Ok(items.into_iter().find_map(|item| match item {
                SearchResult::Ref(Reference::KeychainItem(item)) => Some(item),
                _ => None,
            })),
            Err(error) if error.code() == NOT_FOUND => Ok(None),
            Err(error) => Err(keychain_error(error)),
        }
    }
}

impl SecretStore for Keychain {
    fn get(&self, key: &str) -> AppResult<Option<String>> {
        match self.entry(key)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(AppError::storage(format!(
                "The system did not let the app read the saved password. Allow it when asked, \
                 or edit the connection and type the password again. ({error})"
            ))),
        }
    }

    fn set(&self, key: &str, value: &str) -> AppResult<()> {
        // macOS lets only the build that stored a password change it. A new one belongs to this build.
        #[cfg(target_os = "macos")]
        self.delete(key)?;
        self.entry(key)?.set_password(value).map_err(keychain_error)
    }

    /// `keyring` reads the password before it deletes it, which macOS refuses to other builds of the app.
    #[cfg(target_os = "macos")]
    fn delete(&self, key: &str) -> AppResult<()> {
        let Some(item) = self.find(key)? else { return Ok(()) };
        item.delete();
        // It does not say whether it worked.
        match self.find(key)? {
            None => Ok(()),
            Some(_) => Err(keychain_error("the saved password could not be deleted")),
        }
    }

    #[cfg(not(target_os = "macos"))]
    fn delete(&self, key: &str) -> AppResult<()> {
        match self.entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(keychain_error(error)),
        }
    }
}

fn keychain_error(error: impl std::fmt::Display) -> AppError {
    AppError::storage(format!("The system keychain refused: {error}"))
}

/// Forgets everything when the process ends. For tests.
#[derive(Default)]
pub struct MemorySecrets(Mutex<HashMap<String, String>>);

impl MemorySecrets {
    fn map(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl SecretStore for MemorySecrets {
    fn get(&self, key: &str) -> AppResult<Option<String>> {
        Ok(self.map().get(key).cloned())
    }

    fn set(&self, key: &str, value: &str) -> AppResult<()> {
        self.map().insert(key.to_owned(), value.to_owned());
        Ok(())
    }

    fn delete(&self, key: &str) -> AppResult<()> {
        self.map().remove(key);
        Ok(())
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::process::Command;

    use security_framework::os::macos::keychain::SecKeychain;

    use super::*;

    const SERVICE: &str = "SDB_TEST_SERVICE";

    /// A copy of this program with another signature is what a rebuilt app is to macOS.
    fn store_from_another_build(service: &str) {
        let folder = tempfile::tempdir().unwrap();
        let other = folder.path().join("other");
        std::fs::copy(std::env::current_exe().unwrap(), &other).unwrap();
        let sign = ["--force", "--sign", "-", "--identifier", "com.sucklessdb.test.other"];
        assert!(Command::new("codesign").args(sign).arg(&other).status().unwrap().success());
        let test = ["--exact", "secrets::tests::stores_when_started_as_another_build", "--ignored"];
        assert!(Command::new(&other).args(test).env(SERVICE, service).status().unwrap().success());
    }

    #[test]
    #[ignore = "a helper of the test below"]
    fn stores_when_started_as_another_build() {
        let Ok(service) = std::env::var(SERVICE) else { return };
        let keychain = Keychain { service };
        keychain.set("a", "old").unwrap();
        keychain.set("b", "old").unwrap();
    }

    #[test]
    #[ignore = "uses the real keychain"]
    fn replaces_and_deletes_passwords_of_other_builds() {
        let _no_dialogs = SecKeychain::disable_user_interaction().unwrap();
        let service = format!("com.sucklessdb.test.{}", uuid::Uuid::new_v4());
        let keychain = Keychain { service: service.clone() };

        store_from_another_build(&service);
        assert!(keychain.get("a").is_err(), "otherwise this tests nothing");
        keychain.delete("a").unwrap();
        assert_eq!(keychain.get("a").unwrap(), None);
        keychain.delete("a").unwrap();

        keychain.set("b", "new").unwrap();
        assert_eq!(keychain.get("b").unwrap().as_deref(), Some("new"));
        keychain.set("b", "newer").unwrap();
        assert_eq!(keychain.get("b").unwrap().as_deref(), Some("newer"));
        keychain.delete("b").unwrap();
    }
}

use std::{collections::HashMap, sync::Mutex};

use keyring::Entry;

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
        const NOT_FOUND: i32 = -25300;
        match security_framework::passwords::delete_generic_password(&self.service, key) {
            Err(error) if error.code() != NOT_FOUND => Err(keychain_error(error)),
            _ => Ok(()),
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

    /// Stored by another program that trusts nobody, like a password from an older build.
    fn store_elsewhere(service: &str, key: &str) {
        let arguments = ["add-generic-password", "-s", service, "-a", key, "-w", "old", "-T", ""];
        assert!(Command::new("/usr/bin/security").args(arguments).status().unwrap().success());
    }

    #[test]
    #[ignore = "uses the real keychain"]
    fn replaces_and_deletes_passwords_of_other_builds() {
        let _no_dialogs = SecKeychain::disable_user_interaction().unwrap();
        let service = format!("com.sucklessdb.test.{}", uuid::Uuid::new_v4());
        let keychain = Keychain { service: service.clone() };

        store_elsewhere(&service, "a");
        assert!(keychain.get("a").is_err(), "otherwise this tests nothing");
        keychain.delete("a").unwrap();
        assert_eq!(keychain.get("a").unwrap(), None);
        keychain.delete("a").unwrap();

        store_elsewhere(&service, "b");
        keychain.set("b", "new").unwrap();
        assert_eq!(keychain.get("b").unwrap().as_deref(), Some("new"));
        keychain.set("b", "newer").unwrap();
        assert_eq!(keychain.get("b").unwrap().as_deref(), Some("newer"));
        keychain.delete("b").unwrap();
    }
}

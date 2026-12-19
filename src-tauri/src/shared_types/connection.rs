use serde::{Deserialize, Deserializer, Serialize};
use specta::Type;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum DatabaseType {
    MySQL,
    PostgreSQL,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TlsMode {
    Disable,
    /// Encrypt when the server can, without checking its certificate.
    #[default]
    Prefer,
    /// Always encrypt, without checking the certificate.
    Require,
    /// Always encrypt and check the certificate and host name.
    Verify,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct TlsConfig {
    pub mode: TlsMode,
    /// PEM file with the authority to trust, next to the system ones.
    pub ca_file: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SshConfig {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub key_file: Option<String>,
}

/// A saved connection. Secrets live in the system keychain, never here.
/// The aliases read files written before the fields were renamed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionConfig {
    pub name: String,
    #[serde(alias = "is_production")]
    pub is_production: bool,
    #[serde(alias = "db_type")]
    pub db_type: DatabaseType,
    pub host: String,
    #[serde(deserialize_with = "number_or_text")]
    pub port: u16,
    pub username: String,
    /// Database used to reach the server. May be empty.
    #[serde(alias = "database_name")]
    pub database_name: String,
    #[serde(default)]
    pub tls: TlsConfig,
    #[serde(default)]
    pub ssh: Option<SshConfig>,
}

/// Earlier versions saved the port as it was typed.
fn number_or_text<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u16, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Port {
        Number(u16),
        Text(String),
    }
    match Port::deserialize(deserializer)? {
        Port::Number(port) => Ok(port),
        Port::Text(text) => text.trim().parse().map_err(serde::de::Error::custom),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedConnection {
    pub id: String,
    pub config: ConnectionConfig,
}

/// Secrets as typed in the form. `None` keeps what is already stored.
#[derive(Clone, Default, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct SecretsInput {
    pub password: Option<String>,
    pub ssh_password: Option<String>,
    pub ssh_passphrase: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    pub version: String,
    pub databases: Vec<String>,
}

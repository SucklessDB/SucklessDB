use serde::Serialize;
use specta::Type;

/// Everything a command can fail with. The frontend decides what to show by `kind`.
#[derive(Debug, Clone, PartialEq, Serialize, Type, thiserror::Error)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum AppError {
    /// The server could not be reached, or the connection broke.
    #[error("{message}")]
    Connection { message: String },
    /// The database refused a statement.
    #[error("{message}")]
    Query {
        message: String,
        detail: Option<String>,
        hint: Option<String>,
        /// 1-based character offset into the statement.
        position: Option<u32>,
    },
    /// A statement wanted to write where only reading was allowed.
    #[error("{message}")]
    ReadOnly { message: String },
    /// An SSH host we have not seen before. The user has to confirm the fingerprint.
    #[error("The authenticity of SSH host {host}:{port} is not confirmed")]
    UnknownHost { host: String, port: u16, fingerprint: String },
    /// A row changed or disappeared since it was read.
    #[error("{message}")]
    Conflict { message: String },
    #[error("Query cancelled")]
    Cancelled,
    #[error("{message}")]
    Invalid { message: String },
    #[error("{message}")]
    Storage { message: String },
}

impl AppError {
    pub fn connection(message: impl Into<String>) -> Self {
        Self::Connection { message: message.into() }
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::Invalid { message: message.into() }
    }

    pub fn storage(message: impl Into<String>) -> Self {
        Self::Storage { message: message.into() }
    }

    pub fn query(message: impl Into<String>) -> Self {
        Self::Query { message: message.into(), detail: None, hint: None, position: None }
    }
}

impl From<std::io::Error> for AppError {
    fn from(error: std::io::Error) -> Self {
        Self::storage(format!("Could not write the file: {error}"))
    }
}

pub type AppResult<T> = Result<T, AppError>;

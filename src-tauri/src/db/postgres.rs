use std::{net::Ipv4Addr, pin::pin, time::Duration};

use futures_util::TryStreamExt;
use postgres_native_tls::MakeTlsConnector;
use tokio_postgres::{
    config::SslMode,
    error::{ErrorPosition, SqlState},
    types::{Kind, Type},
    CancelToken, Client, Config, SimpleQueryMessage,
};

use super::{tls, Endpoint, RowSink};
use crate::{
    error::{AppError, AppResult},
    shared_types::{catalog::ValueKind, connection::TlsMode, rows::ResultColumn},
};

pub struct PgConnection {
    client: Client,
    tls: MakeTlsConnector,
}

#[derive(Clone)]
pub struct PgCancel {
    token: CancelToken,
    tls: MakeTlsConnector,
}

impl PgCancel {
    pub async fn cancel(&self) -> AppResult<()> {
        self.token.cancel_query(self.tls.clone()).await.map_err(to_error)
    }
}

impl PgConnection {
    pub async fn open(endpoint: &Endpoint, database: &str) -> AppResult<Self> {
        let config = &endpoint.config;
        let mut options = Config::new();
        options
            .host(&config.host)
            .port(endpoint.via_tunnel.unwrap_or(config.port))
            .user(&config.username)
            .password(&endpoint.password)
            .application_name("SucklessDB")
            .connect_timeout(Duration::from_secs(10))
            .keepalives_idle(Duration::from_secs(30))
            .ssl_mode(match config.tls.mode {
                TlsMode::Disable => SslMode::Disable,
                TlsMode::Prefer => SslMode::Prefer,
                TlsMode::Require | TlsMode::Verify => SslMode::Require,
            });
        if endpoint.via_tunnel.is_some() {
            options.hostaddr(Ipv4Addr::LOCALHOST.into());
        }
        let database = if database.is_empty() { &config.database_name } else { database };
        options.dbname(if database.is_empty() { "postgres" } else { database });

        let tls = MakeTlsConnector::new(tls::connector(&config.tls)?);
        let (client, driver) = options.connect(tls.clone()).await.map_err(to_error)?;
        tokio::spawn(async move {
            if let Err(error) = driver.await {
                log::warn!("PostgreSQL connection closed: {error}");
            }
        });
        // Literals are written for this setting, see `dialect`.
        client.batch_execute("set standard_conforming_strings = on").await.map_err(to_error)?;
        Ok(Self { client, tls })
    }

    pub fn cancel_handle(&self) -> PgCancel {
        PgCancel { token: self.client.cancel_token(), tls: self.tls.clone() }
    }

    /// Uses the text protocol, where the server prints every type itself.
    pub async fn stream(&mut self, sql: &str, sink: &mut dyn RowSink) -> AppResult<u64> {
        let mut messages = pin!(self.client.simple_query_raw(sql).await.map_err(to_error)?);
        let mut total = 0;
        while let Some(message) = messages.try_next().await.map_err(to_error)? {
            match message {
                SimpleQueryMessage::RowDescription(columns) => {
                    sink.columns(columns.iter().map(|c| untyped(c.name())).collect())?;
                }
                SimpleQueryMessage::Row(row) => {
                    sink.row((0..row.len()).map(|i| row.get(i).map(str::to_owned)).collect())?;
                }
                SimpleQueryMessage::CommandComplete(count) => total = count,
                _ => {}
            }
        }
        Ok(total)
    }

    /// `None` when the statement cannot be prepared: running it will tell the user why.
    pub async fn describe(&mut self, sql: &str) -> Option<Vec<ResultColumn>> {
        let statement = self.client.prepare(sql).await.ok()?;
        let columns = statement.columns().iter().map(|c| ResultColumn {
            name: c.name().to_owned(),
            type_name: c.type_().name().to_owned(),
            kind: value_kind(c.type_()),
        });
        Some(columns.collect())
    }
}

fn untyped(name: &str) -> ResultColumn {
    ResultColumn { name: name.to_owned(), type_name: String::new(), kind: ValueKind::Text }
}

fn value_kind(ty: &Type) -> ValueKind {
    match ty.kind() {
        Kind::Domain(inner) => return value_kind(inner),
        Kind::Simple => {}
        _ => return ValueKind::Text,
    }
    match ty.name() {
        "int2" | "int4" | "int8" | "float4" | "float8" | "numeric" | "oid" | "money" => ValueKind::Number,
        "bool" => ValueKind::Boolean,
        "date" | "time" | "timetz" | "timestamp" | "timestamptz" => ValueKind::Temporal,
        "json" | "jsonb" => ValueKind::Json,
        "bytea" => ValueKind::Binary,
        _ => ValueKind::Text,
    }
}

fn to_error(error: tokio_postgres::Error) -> AppError {
    let Some(db) = error.as_db_error() else {
        // The outer message is only "error connecting to server"; the source says what happened.
        let source = std::error::Error::source(&error).map(|s| format!(": {s}")).unwrap_or_default();
        return AppError::connection(format!("{error}{source}"));
    };
    if db.code() == &SqlState::QUERY_CANCELED {
        return AppError::Cancelled;
    }
    if db.code() == &SqlState::READ_ONLY_SQL_TRANSACTION {
        return AppError::ReadOnly { message: db.message().to_owned() };
    }
    // Class 28 and 3D: wrong password, unknown database. Class 57P: the server is going away.
    if ["28", "3D", "57P"].iter().any(|class| db.code().code().starts_with(class)) {
        return AppError::connection(db.message());
    }
    AppError::Query {
        message: db.message().to_owned(),
        detail: db.detail().map(str::to_owned),
        hint: db.hint().map(str::to_owned),
        position: db.position().and_then(|p| match p {
            ErrorPosition::Original(at) => Some(*at),
            ErrorPosition::Internal { .. } => None,
        }),
    }
}

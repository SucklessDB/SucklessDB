use std::{path::PathBuf, time::Duration};

use mysql_async::{
    consts::{ColumnFlags, ColumnType},
    prelude::Queryable,
    Column, Conn, Opts, OptsBuilder, SslOpts, Value,
};

use super::{Endpoint, RowSink};
use crate::{
    error::{AppError, AppResult},
    shared_types::{
        catalog::ValueKind,
        connection::TlsMode,
        rows::{Cell, ResultColumn},
    },
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// "Query execution was interrupted", sent after KILL QUERY.
const ER_QUERY_INTERRUPTED: u16 = 1317;
/// "Cannot execute statement in a READ ONLY transaction".
const ER_READ_ONLY_TRANSACTION: u16 = 1792;
/// Character set id of raw bytes.
const BINARY_CHARSET: u16 = 63;

pub struct MyConnection {
    conn: Conn,
    opts: Opts,
}

#[derive(Clone)]
pub struct MyCancel {
    opts: Opts,
    connection_id: u32,
}

impl MyCancel {
    pub async fn cancel(&self) -> AppResult<()> {
        let mut conn = connect(self.opts.clone()).await?;
        conn.query_drop(format!("kill query {}", self.connection_id)).await.map_err(to_error)?;
        conn.disconnect().await.map_err(to_error)
    }
}

impl MyConnection {
    pub async fn open(endpoint: &Endpoint, database: &str) -> AppResult<Self> {
        let config = &endpoint.config;
        let database = if database.is_empty() { &config.database_name } else { database };
        let host = if endpoint.via_tunnel.is_some() { "127.0.0.1" } else { &config.host };
        let plain = OptsBuilder::default()
            .ip_or_hostname(host)
            .tcp_port(endpoint.via_tunnel.unwrap_or(config.port))
            .user(Some(&config.username))
            .pass(Some(&endpoint.password))
            .db_name((!database.is_empty()).then_some(database))
            // Always use the address we were given, also for localhost.
            .prefer_socket(false)
            // Report rows matched, so saving an unchanged value does not look like a lost row.
            .client_found_rows(true);

        let verify = config.tls.mode == TlsMode::Verify;
        let mut ssl =
            SslOpts::default().with_danger_accept_invalid_certs(!verify).with_danger_skip_domain_validation(!verify);
        if verify {
            ssl = ssl.with_danger_tls_hostname_override(Some(config.host.clone()));
            if let Some(path) = &config.tls.ca_file {
                ssl = ssl.with_root_certs(vec![PathBuf::from(path).into()]);
            }
        }
        let encrypted: Opts = plain.clone().ssl_opts(ssl).into();

        let (conn, opts) = match config.tls.mode {
            TlsMode::Disable => {
                let opts: Opts = plain.into();
                (connect(opts.clone()).await?, opts)
            }
            TlsMode::Require | TlsMode::Verify => (connect(encrypted.clone()).await?, encrypted),
            TlsMode::Prefer => match try_connect(encrypted.clone()).await {
                Ok(conn) => (conn, encrypted),
                Err(mysql_async::Error::Driver(mysql_async::DriverError::NoClientSslFlagFromServer)) => {
                    let opts: Opts = plain.into();
                    (connect(opts.clone()).await?, opts)
                }
                Err(error) => return Err(to_error(error)),
            },
        };
        Ok(Self { conn, opts })
    }

    pub fn cancel_handle(&self) -> MyCancel {
        MyCancel { opts: self.opts.clone(), connection_id: self.conn.id() }
    }

    pub async fn stream(&mut self, sql: &str, sink: &mut dyn RowSink) -> AppResult<u64> {
        let mut result = self.conn.query_iter(sql).await.map_err(to_error)?;
        let columns = result.columns().unwrap_or_default();
        if columns.is_empty() {
            let affected = result.affected_rows();
            result.drop_result().await.map_err(to_error)?;
            return Ok(affected);
        }
        sink.columns(columns.iter().map(describe).collect())?;
        let raw: Vec<bool> = columns.iter().map(|c| value_kind(c) == ValueKind::Binary).collect();
        let mut total = 0;
        while let Some(row) = result.next().await.map_err(to_error)? {
            sink.row(row.unwrap().into_iter().zip(&raw).map(|(value, raw)| to_cell(value, *raw)).collect())?;
            total += 1;
        }
        result.drop_result().await.map_err(to_error)?;
        Ok(total)
    }
}

async fn try_connect(opts: Opts) -> mysql_async::Result<Conn> {
    tokio::time::timeout(CONNECT_TIMEOUT, Conn::new(opts))
        .await
        .unwrap_or_else(|_| Err(std::io::Error::from(std::io::ErrorKind::TimedOut).into()))
}

async fn connect(opts: Opts) -> AppResult<Conn> {
    try_connect(opts).await.map_err(to_error)
}

/// The text protocol sends every value as bytes the server printed.
fn to_cell(value: Value, raw: bool) -> Cell {
    match value {
        Value::NULL => None,
        Value::Bytes(bytes) if raw => Some(hex(&bytes)),
        Value::Bytes(bytes) => Some(String::from_utf8(bytes).unwrap_or_else(|e| hex(e.as_bytes()))),
        other => Some(other.as_sql(true).trim_matches('\'').to_owned()),
    }
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes.iter().fold(String::from("0x"), |mut out, b| {
        let _ = write!(out, "{b:02x}");
        out
    })
}

fn describe(column: &Column) -> ResultColumn {
    use ColumnType::*;
    let type_name = match column.column_type() {
        MYSQL_TYPE_TINY => "tinyint",
        MYSQL_TYPE_SHORT => "smallint",
        MYSQL_TYPE_INT24 => "mediumint",
        MYSQL_TYPE_LONG => "int",
        MYSQL_TYPE_LONGLONG => "bigint",
        MYSQL_TYPE_FLOAT => "float",
        MYSQL_TYPE_DOUBLE => "double",
        MYSQL_TYPE_DECIMAL | MYSQL_TYPE_NEWDECIMAL => "decimal",
        MYSQL_TYPE_YEAR => "year",
        MYSQL_TYPE_DATE | MYSQL_TYPE_NEWDATE => "date",
        MYSQL_TYPE_TIME | MYSQL_TYPE_TIME2 => "time",
        MYSQL_TYPE_DATETIME | MYSQL_TYPE_DATETIME2 => "datetime",
        MYSQL_TYPE_TIMESTAMP | MYSQL_TYPE_TIMESTAMP2 => "timestamp",
        MYSQL_TYPE_JSON => "json",
        MYSQL_TYPE_BIT => "bit",
        MYSQL_TYPE_GEOMETRY => "geometry",
        _ if value_kind(column) == ValueKind::Binary => "binary",
        _ if column.flags().contains(ColumnFlags::ENUM_FLAG) => "enum",
        _ => "text",
    };
    ResultColumn { name: column.name_str().into_owned(), type_name: type_name.to_owned(), kind: value_kind(column) }
}

fn value_kind(column: &Column) -> ValueKind {
    use ColumnType::*;
    match column.column_type() {
        MYSQL_TYPE_TINY
        | MYSQL_TYPE_SHORT
        | MYSQL_TYPE_INT24
        | MYSQL_TYPE_LONG
        | MYSQL_TYPE_LONGLONG
        | MYSQL_TYPE_FLOAT
        | MYSQL_TYPE_DOUBLE
        | MYSQL_TYPE_DECIMAL
        | MYSQL_TYPE_NEWDECIMAL
        | MYSQL_TYPE_YEAR => ValueKind::Number,
        MYSQL_TYPE_DATE
        | MYSQL_TYPE_NEWDATE
        | MYSQL_TYPE_TIME
        | MYSQL_TYPE_TIME2
        | MYSQL_TYPE_DATETIME
        | MYSQL_TYPE_DATETIME2
        | MYSQL_TYPE_TIMESTAMP
        | MYSQL_TYPE_TIMESTAMP2 => ValueKind::Temporal,
        MYSQL_TYPE_JSON => ValueKind::Json,
        MYSQL_TYPE_BIT | MYSQL_TYPE_GEOMETRY => ValueKind::Binary,
        _ if column.character_set() == BINARY_CHARSET => ValueKind::Binary,
        _ => ValueKind::Text,
    }
}

fn to_error(error: mysql_async::Error) -> AppError {
    match error {
        mysql_async::Error::Server(e) if e.code == ER_QUERY_INTERRUPTED => AppError::Cancelled,
        mysql_async::Error::Server(e) if e.code == ER_READ_ONLY_TRANSACTION => {
            AppError::ReadOnly { message: e.message }
        }
        // Wrong password, no access to the database, unknown database.
        mysql_async::Error::Server(e) if [1044, 1045, 1049].contains(&e.code) => AppError::connection(e.message),
        mysql_async::Error::Server(e) => AppError::query(e.message),
        mysql_async::Error::Io(mysql_async::IoError::Io(e)) if e.kind() == std::io::ErrorKind::TimedOut => {
            AppError::connection("The server did not answer in time")
        }
        // MySQL 8 hides that a user does not exist behind a login method picked at random.
        mysql_async::Error::Driver(mysql_async::DriverError::UnknownAuthPlugin { name }) => {
            AppError::connection(format!("Check the user name. The server asked for {name}, which is not supported"))
        }
        other => AppError::connection(other.to_string()),
    }
}

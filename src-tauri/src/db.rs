//! Talking to databases. `postgres` and `mysql` only move statements and text values;
//! everything that writes SQL is in the modules next to them and needs no server to test.

pub mod browse;
pub mod catalog;
pub mod changes;
pub mod copy;
pub mod ddl;
pub mod dialect;
pub mod export;
pub mod filter;
pub mod mysql;
pub mod plan;
pub mod postgres;
pub mod tls;

use crate::{
    error::{AppError, AppResult},
    shared_types::{
        connection::{ConnectionConfig, DatabaseType},
        rows::{Cell, ResultColumn, Row},
    },
};

/// Receives a result as it arrives, so an export never holds a whole table in memory.
pub trait RowSink: Send {
    fn columns(&mut self, _columns: Vec<ResultColumn>) -> AppResult<()> {
        Ok(())
    }
    fn row(&mut self, row: Row) -> AppResult<()>;
}

/// Keeps the first `limit` rows. The rest is read and dropped instead of cancelled:
/// stopping `insert … returning` or a function with side effects halfway would undo its work.
pub struct Collector {
    limit: usize,
    pub columns: Vec<ResultColumn>,
    pub rows: Vec<Row>,
}

impl Collector {
    pub fn new(limit: usize) -> Self {
        Self { limit, columns: Vec::new(), rows: Vec::new() }
    }
}

impl RowSink for Collector {
    fn columns(&mut self, columns: Vec<ResultColumn>) -> AppResult<()> {
        self.columns = columns;
        self.rows.clear();
        Ok(())
    }

    fn row(&mut self, row: Row) -> AppResult<()> {
        if self.rows.len() < self.limit {
            self.rows.push(row);
        }
        Ok(())
    }
}

/// Where to connect. With a tunnel `port` is its local end and `via_tunnel` is set;
/// the configured host name is still the one the certificate has to match.
#[derive(Clone)]
pub struct Endpoint {
    pub config: ConnectionConfig,
    pub password: String,
    pub via_tunnel: Option<u16>,
}

/// One open connection to one database.
pub struct Connection {
    driver: Driver,
    broken: bool,
}

enum Driver {
    Postgres(Box<postgres::PgConnection>),
    MySql(Box<mysql::MyConnection>),
}

/// Stops the statement a connection is running, from outside.
#[derive(Clone)]
pub enum CancelHandle {
    Postgres(Box<postgres::PgCancel>),
    MySql(Box<mysql::MyCancel>),
}

impl CancelHandle {
    pub async fn cancel(&self) -> AppResult<()> {
        match self {
            Self::Postgres(c) => c.cancel().await,
            Self::MySql(c) => c.cancel().await,
        }
    }
}

impl Connection {
    /// An empty `database` connects to the server's default one.
    pub async fn open(endpoint: &Endpoint, database: &str) -> AppResult<Self> {
        let driver = match endpoint.config.db_type {
            DatabaseType::PostgreSQL => {
                Driver::Postgres(Box::new(postgres::PgConnection::open(endpoint, database).await?))
            }
            DatabaseType::MySQL => Driver::MySql(Box::new(mysql::MyConnection::open(endpoint, database).await?)),
        };
        Ok(Self { driver, broken: false })
    }

    pub fn dialect(&self) -> DatabaseType {
        match self.driver {
            Driver::Postgres(_) => DatabaseType::PostgreSQL,
            Driver::MySql(_) => DatabaseType::MySQL,
        }
    }

    /// True once the server stopped answering. Such a connection has to be replaced.
    pub fn is_broken(&self) -> bool {
        self.broken
    }

    pub fn cancel_handle(&self) -> CancelHandle {
        match &self.driver {
            Driver::Postgres(c) => CancelHandle::Postgres(Box::new(c.cancel_handle())),
            Driver::MySql(c) => CancelHandle::MySql(Box::new(c.cancel_handle())),
        }
    }

    /// Runs `sql` and returns the number of rows returned or matched.
    pub async fn stream(&mut self, sql: &str, sink: &mut dyn RowSink) -> AppResult<u64> {
        let result = match &mut self.driver {
            Driver::Postgres(c) => c.stream(sql, sink).await,
            Driver::MySql(c) => c.stream(sql, sink).await,
        };
        self.broken |= matches!(result, Err(AppError::Connection { .. }));
        result
    }

    pub async fn execute(&mut self, sql: &str) -> AppResult<u64> {
        self.stream(sql, &mut Collector::new(0)).await
    }

    pub async fn fetch(&mut self, sql: &str) -> AppResult<Vec<Row>> {
        let mut all = Collector::new(usize::MAX);
        self.stream(sql, &mut all).await?;
        Ok(all.rows)
    }

    pub async fn fetch_value(&mut self, sql: &str) -> AppResult<Cell> {
        Ok(self.fetch(sql).await?.into_iter().next().and_then(|row| row.into_iter().next()).flatten())
    }

    /// Runs statements one by one in a transaction. `check` sees the row count of each and can
    /// refuse it; any failure rolls everything back.
    pub async fn transaction(
        &mut self,
        statements: &[String],
        check: impl Fn(usize, u64) -> AppResult<()>,
    ) -> AppResult<()> {
        self.execute("begin").await?;
        for (i, sql) in statements.iter().enumerate() {
            let result = self.execute(sql).await.and_then(|count| check(i, count));
            if let Err(error) = result {
                // The first failure is the one worth reporting. A broken connection rolls back by itself.
                let _ = self.execute("rollback").await;
                return Err(error);
            }
        }
        self.execute("commit").await?;
        Ok(())
    }

    /// Result columns of a query with their types. PostgreSQL's text protocol leaves them out,
    /// so it has to be asked; MySQL sends them with the rows.
    pub async fn describe(&mut self, sql: &str) -> Option<Vec<ResultColumn>> {
        match &mut self.driver {
            Driver::Postgres(c) => c.describe(sql).await,
            Driver::MySql(_) => None,
        }
    }
}

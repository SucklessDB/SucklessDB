//! A connected server: its tunnel, its open connections and what its databases hold.

use std::{
    collections::HashMap,
    future::Future,
    ops::{Deref, DerefMut},
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};

use tokio::{
    sync::{Mutex, OwnedMutexGuard, RwLock},
    time::timeout,
};

use crate::{
    db::{browse, catalog, changes, copy, ddl, export::Exporter, plan, CancelHandle, Collector, Connection, Endpoint},
    error::{AppError, AppResult},
    secrets::Secrets,
    shared_types::{
        catalog::{Catalog, ObjectRef, ValueKind},
        change::{CopyRequest, CopySummary, SchemaChange, TableChanges},
        connection::{ConnectionConfig, DatabaseType, ServerInfo},
        export::{ExportRequest, ExportSource},
        plan::QueryPlan,
        rows::{QueryResult, ResultColumn, Row, RowPage, RowSelection},
    },
    tunnel::Tunnel,
};

/// After this long without use a connection is checked first: laptops sleep, firewalls drop it.
const IDLE_CHECK: Duration = Duration::from_secs(30);
const PING_TIMEOUT: Duration = Duration::from_secs(3);
/// Nobody needs every database they looked at to stay connected, and servers only allow so many.
const IDLE_CLOSE: Duration = Duration::from_secs(300);
/// Counting a huge table is not worth waiting for; the estimate is shown instead.
const COUNT_TIMEOUT: Duration = Duration::from_secs(5);

/// Work that must not wait for other work gets its own connection.
#[derive(Clone, Copy)]
enum Lane {
    Browse,
    Count,
    /// Belongs to the SQL editor, so `set`, temporary tables and open transactions behave as expected.
    Query,
    /// Plans and exports. Their own transactions must not end one that is open in the SQL editor.
    Aside,
}

#[derive(Default)]
struct Slot {
    conn: Option<Connection>,
    last_used: Option<Instant>,
}

/// What is known about one database and the connections to it.
#[derive(Default)]
struct Database {
    catalog: RwLock<Option<Arc<Catalog>>>,
    /// By lane.
    slots: [Arc<Mutex<Slot>>; 4],
}

/// A database found once, for everything a command needs from it.
struct Found<'a> {
    server: &'a Server,
    name: &'a str,
    database: Arc<Database>,
}

/// A locked connection, known to work when handed out.
struct Leased(OwnedMutexGuard<Slot>);

impl Deref for Leased {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        self.0.conn.as_ref().expect("a leased slot holds a connection")
    }
}

impl DerefMut for Leased {
    fn deref_mut(&mut self) -> &mut Connection {
        self.0.conn.as_mut().expect("a leased slot holds a connection")
    }
}

impl Drop for Leased {
    fn drop(&mut self) {
        self.0.last_used = Some(Instant::now());
    }
}

pub struct Server {
    config: ConnectionConfig,
    secrets: Secrets,
    known_hosts: PathBuf,
    tunnel: Mutex<Option<Tunnel>>,
    databases: Mutex<HashMap<String, Arc<Database>>>,
    /// Statements from the SQL editor that can be cancelled, by the id the frontend gave them.
    running: Mutex<HashMap<String, Running>>,
}

struct Running {
    handle: CancelHandle,
    cancelled: bool,
}

impl Server {
    /// Connects and lists the databases. `trusted_host` is an SSH fingerprint the user confirmed.
    pub async fn connect(
        config: ConnectionConfig,
        secrets: Secrets,
        known_hosts: PathBuf,
        trusted_host: Option<&str>,
    ) -> AppResult<(Self, ServerInfo)> {
        let server = Self {
            config,
            secrets,
            known_hosts,
            tunnel: Mutex::default(),
            databases: Mutex::default(),
            running: Mutex::default(),
        };
        server.tunnel_port(trusted_host).await?;
        let info = server.databases().await?;
        Ok((server, info))
    }

    pub async fn databases(&self) -> AppResult<ServerInfo> {
        catalog::server_info(&mut *self.find("").await.lease(Lane::Browse).await?).await
    }

    /// Reads the catalog again, after it may have changed.
    pub async fn reload_catalog(&self, database: &str) -> AppResult<Arc<Catalog>> {
        self.find(database).await.reload_catalog().await
    }

    async fn find<'a>(&'a self, name: &'a str) -> Found<'a> {
        let database = self.databases.lock().await.entry(name.to_owned()).or_default().clone();
        Found { server: self, name, database }
    }

    pub async fn rows(&self, database: &str, selection: &RowSelection, offset: u32, limit: u32) -> AppResult<RowPage> {
        let database = self.find(database).await;
        let catalog = database.catalog().await?;
        let relation = catalog.relation(&selection.relation)?;
        // One more than asked for tells whether there is another page.
        let sql = browse::select(relation, selection, self.dialect(), Some((limit + 1, offset)))?;
        let mut conn = database.lease(Lane::Browse).await?;
        let started = Instant::now();
        let mut rows = conn.fetch(&sql).await?;
        let has_more = rows.len() > limit as usize;
        rows.truncate(limit as usize);
        let columns = browse::columns(relation);
        spell_booleans(&columns, &mut rows);
        Ok(RowPage { columns, rows, has_more, elapsed_ms: millis(started) })
    }

    /// `None` when counting takes too long.
    pub async fn count(&self, database: &str, selection: &RowSelection) -> AppResult<Option<i64>> {
        let database = self.find(database).await;
        let catalog = database.catalog().await?;
        let sql = browse::count(catalog.relation(&selection.relation)?, selection, self.dialect())?;
        let mut conn = database.lease(Lane::Count).await?;
        let cancel = conn.cancel_handle();
        let counting = conn.fetch_value(&sql);
        let answer = cancel_after(COUNT_TIMEOUT, &cancel, counting).await;
        match answer {
            Err(AppError::Cancelled) => Ok(None),
            answer => Ok(answer?.and_then(|n| n.parse().ok())),
        }
    }

    pub async fn definition(&self, database: &str, object: &ObjectRef) -> AppResult<String> {
        self.find(database).await.definition(object).await
    }

    /// With `read_only` a statement that writes after all, such as through a function, fails instead.
    /// That cannot be forced on a transaction the user has already opened, so opening one has to be confirmed.
    pub async fn run(
        &self,
        database: &str,
        run_id: &str,
        sql: &str,
        limit: u32,
        read_only: bool,
    ) -> AppResult<QueryResult> {
        let mut conn = self.find(database).await.lease(Lane::Query).await?;
        self.started(run_id, &conn).await;
        let result = if read_only {
            run_read_only(&mut conn, sql, limit).await
        } else {
            run_statement(&mut conn, sql, limit).await
        };
        self.ended(run_id).await;
        result
    }

    pub async fn explain(&self, database: &str, run_id: &str, sql: &str, measure: bool) -> AppResult<QueryPlan> {
        let database = self.find(database).await;
        let catalog = database.catalog().await?;
        let mut conn = database.lease(Lane::Aside).await?;
        self.started(run_id, &conn).await;
        let plan = plan::explain(&mut conn, &catalog, sql, measure).await;
        // MySQL answers with what it measured until then, as if that were everything.
        if self.ended(run_id).await {
            return Err(AppError::Cancelled);
        }
        plan
    }

    async fn started(&self, run_id: &str, conn: &Connection) {
        let running = Running { handle: conn.cancel_handle(), cancelled: false };
        self.running.lock().await.insert(run_id.to_owned(), running);
    }

    /// Says whether it was cancelled.
    async fn ended(&self, run_id: &str) -> bool {
        self.running.lock().await.remove(run_id).is_some_and(|r| r.cancelled)
    }

    /// Does nothing when the statement has already finished.
    pub async fn cancel(&self, run_id: &str) -> AppResult<()> {
        let handle = self.running.lock().await.get_mut(run_id).map(|running| {
            running.cancelled = true;
            running.handle.clone()
        });
        match handle {
            Some(handle) => handle.cancel().await,
            None => Ok(()),
        }
    }

    pub async fn plan_changes(&self, database: &str, changes: &[TableChanges]) -> AppResult<Vec<String>> {
        self.find(database).await.plan_changes(changes).await
    }

    pub async fn apply_changes(&self, database: &str, changes: &[TableChanges]) -> AppResult<()> {
        let database = self.find(database).await;
        let statements = database.plan_changes(changes).await?;
        changes::apply(&mut *database.lease(Lane::Browse).await?, &statements).await
    }

    pub async fn plan_schema_change(&self, database: &str, change: &SchemaChange) -> AppResult<Vec<String>> {
        self.find(database).await.plan_schema_change(change).await
    }

    /// PostgreSQL undoes everything when one statement fails. MySQL commits each one as it goes.
    pub async fn apply_schema_change(&self, database: &str, change: &SchemaChange) -> AppResult<Arc<Catalog>> {
        let database = self.find(database).await;
        let statements = database.plan_schema_change(change).await?;
        let replaced = match change {
            SchemaChange::SaveObject { replaces: Some(object), .. } if self.dialect() == DatabaseType::MySQL => {
                Some((object, database.definition(object).await?))
            }
            _ => None,
        };
        let applied = database.lease(Lane::Browse).await?.transaction(&statements, |_, _| Ok(())).await;
        if let (Err(_), Some((object, original))) = (&applied, replaced) {
            // MySQL has already dropped the old version, so it is put back.
            if database.definition(object).await.is_err() {
                database.lease(Lane::Browse).await?.execute(&original).await?;
            }
        }
        applied?;
        database.reload_catalog().await
    }

    /// Returns the number of rows written.
    pub async fn export<W: std::io::Write + Send>(
        &self,
        database: &str,
        request: ExportRequest,
        out: W,
    ) -> AppResult<(W, usize)> {
        let database = self.find(database).await;
        let ExportRequest { source, format, limit } = request;
        let start = |columns, relation| Exporter::start(out, format, self.dialect(), columns, relation, limit);
        match source {
            ExportSource::Table { selection } => {
                let catalog = database.catalog().await?;
                let relation = catalog.relation(&selection.relation)?;
                let sql = browse::select(relation, &selection, self.dialect(), limit.map(|rows| (rows, 0)))?;
                let mut exporter = start(browse::columns(relation), Some(relation))?;
                database.lease(Lane::Aside).await?.stream(&sql, &mut exporter).await?;
                exporter.finish()
            }
            ExportSource::Query { sql } => {
                let mut conn = database.lease(Lane::Aside).await?;
                let sql = sql.trim().trim_end_matches(';');
                // Running it again must not change anything.
                conn.execute("start transaction read only").await?;
                let exported = export_query(&mut conn, sql, limit, |columns| start(columns, None)).await;
                conn.execute("rollback").await?;
                exported?.finish()
            }
            ExportSource::Rows { columns, rows } => {
                let mut exporter = start(columns, None)?;
                rows.into_iter().try_for_each(|row| crate::db::RowSink::row(&mut exporter, row))?;
                exporter.finish()
            }
        }
    }

    fn dialect(&self) -> DatabaseType {
        self.config.db_type
    }

    /// The SQL editor's connections stay, as they can hold an open transaction or temporary tables.
    async fn close_idle(&self) {
        for database in self.databases.lock().await.values() {
            for lane in [Lane::Browse, Lane::Count, Lane::Aside] {
                let Ok(mut slot) = database.slots[lane as usize].try_lock() else { continue };
                if slot.last_used.is_some_and(|at| at.elapsed() > IDLE_CLOSE) {
                    slot.conn = None;
                }
            }
        }
    }

    /// Opens the tunnel, or opens it again after it broke.
    async fn tunnel_port(&self, trusted_host: Option<&str>) -> AppResult<Option<u16>> {
        let Some(ssh) = &self.config.ssh else { return Ok(None) };
        let mut tunnel = self.tunnel.lock().await;
        if let Some(open) = tunnel.as_ref().filter(|t| !t.is_closed()) {
            return Ok(Some(open.local_port));
        }
        let target = (self.config.host.clone(), self.config.port);
        let opened = Tunnel::open(ssh, &self.secrets, self.known_hosts.clone(), trusted_host, target).await?;
        Ok(Some(tunnel.insert(opened).local_port))
    }
}

impl Found<'_> {
    async fn catalog(&self) -> AppResult<Arc<Catalog>> {
        let known = self.database.catalog.read().await.clone();
        match known {
            Some(catalog) => Ok(catalog),
            None => self.reload_catalog().await,
        }
    }

    async fn reload_catalog(&self) -> AppResult<Arc<Catalog>> {
        let loaded = Arc::new(catalog::load(&mut *self.lease(Lane::Browse).await?, self.name).await?);
        *self.database.catalog.write().await = Some(loaded.clone());
        Ok(loaded)
    }

    async fn definition(&self, object: &ObjectRef) -> AppResult<String> {
        let catalog = self.catalog().await?;
        catalog::definition(&mut *self.lease(Lane::Browse).await?, &catalog, object).await
    }

    async fn plan_changes(&self, changes: &[TableChanges]) -> AppResult<Vec<String>> {
        changes::statements(changes, &*self.catalog().await?, self.server.dialect())
    }

    async fn plan_schema_change(&self, change: &SchemaChange) -> AppResult<Vec<String>> {
        ddl::statements(change, &*self.catalog().await?, self.server.dialect())
    }

    async fn lease(&self, lane: Lane) -> AppResult<Leased> {
        let server = self.server;
        server.close_idle().await;
        let mut slot = self.database.slots[lane as usize].clone().lock_owned().await;
        if !is_alive(&mut slot).await {
            let endpoint = Endpoint {
                config: server.config.clone(),
                password: server.secrets.password.clone().unwrap_or_default(),
                via_tunnel: server.tunnel_port(None).await?,
            };
            slot.conn = Some(Connection::open(&endpoint, self.name).await?);
        }
        Ok(Leased(slot))
    }
}

/// A server and one of its databases.
pub struct Place<'a> {
    pub server: &'a Server,
    pub database: &'a str,
}

/// Compares both databases and, when `write` is set, copies.
pub async fn copy_rows(from: Place<'_>, to: Place<'_>, request: &CopyRequest, write: bool) -> AppResult<CopySummary> {
    let (from, to) = (from.server.find(from.database).await, to.server.find(to.database).await);
    let (source, target) = (from.catalog().await?, to.catalog().await?);
    // Both sides can be the same server, but never the same connection: the lanes differ.
    let mut read = from.lease(Lane::Browse).await?;
    let mut written = to.lease(Lane::Count).await?;
    let plan = copy::plan(
        copy::Side { conn: &mut read, catalog: &source },
        copy::Side { conn: &mut written, catalog: &target },
        request,
    )
    .await?;
    if write {
        copy::run(&mut written, &plan).await?;
    }
    Ok(plan.summary)
}

async fn run_statement(conn: &mut Connection, sql: &str, limit: u32) -> AppResult<QueryResult> {
    let described = conn.describe(sql).await;
    let mut kept = Collector::new(limit as usize);
    let started = Instant::now();
    let total = conn.stream(sql, &mut kept).await?;
    let columns = described.filter(|d| d.len() == kept.columns.len()).unwrap_or(kept.columns);
    let mut rows = kept.rows;
    spell_booleans(&columns, &mut rows);
    Ok(QueryResult { columns, rows, total, elapsed_ms: millis(started) })
}

/// Puts the session back as it was, as later statements may be confirmed ones.
async fn run_read_only(conn: &mut Connection, sql: &str, limit: u32) -> AppResult<QueryResult> {
    let (ask, on, off) = match conn.dialect() {
        DatabaseType::PostgreSQL => (
            "select current_setting('default_transaction_read_only')",
            "set default_transaction_read_only = on",
            "set default_transaction_read_only = off",
        ),
        DatabaseType::MySQL => (
            // The name depends on the version.
            "show session variables where variable_name in ('transaction_read_only', 'tx_read_only')",
            "set session transaction read only",
            "set session transaction read write",
        ),
    };
    let current = conn.fetch(ask).await?.into_iter().next().and_then(|row| row.into_iter().last()).flatten();
    if current.is_some_and(|value| value.eq_ignore_ascii_case("on")) {
        return run_statement(conn, sql, limit).await;
    }
    conn.execute(on).await?;
    let result = run_statement(conn, sql, limit).await;
    // A late cancel can hit this instead of the statement, so it gets another chance.
    // A failed transaction refuses it too, but ending that one brings the old value back.
    if conn.execute(off).await.is_err() {
        let restored = conn.execute(off).await;
        if result.is_ok() {
            restored?;
        }
    }
    result
}

async fn export_query<W: std::io::Write + Send>(
    conn: &mut Connection,
    sql: &str,
    limit: Option<u32>,
    start: impl FnOnce(Vec<ResultColumn>) -> AppResult<Exporter<W>>,
) -> AppResult<Exporter<W>> {
    // MySQL allows two columns of the same name, but not in a query inside of another one.
    let is_unfit = |error: &AppError| matches!(error, AppError::Query { message, .. } if message.contains("Duplicate column name"));
    let columns = match conn.describe(sql).await {
        Some(columns) => columns,
        None => match run_statement(conn, &first_rows(sql, 0), 0).await {
            Err(error) if is_unfit(&error) => {
                let mut described = Collector::new(0);
                stream_first(conn, sql, Some(0), &mut described).await?;
                described.columns
            }
            described => described?.columns,
        },
    };
    let mut exporter = start(columns)?;
    let limited = limit.map_or_else(|| sql.to_owned(), |rows| first_rows(sql, rows));
    match conn.stream(&limited, &mut exporter).await {
        Err(error) if is_unfit(&error) => stream_first(conn, sql, limit, &mut exporter).await?,
        streamed => streamed?,
    };
    Ok(exporter)
}

/// Limits a MySQL query without changing it. One with its own `limit` keeps that.
async fn stream_first(
    conn: &mut Connection,
    sql: &str,
    limit: Option<u32>,
    sink: &mut dyn crate::db::RowSink,
) -> AppResult<u64> {
    let Some(rows) = limit else { return conn.stream(sql, sink).await };
    conn.execute(&format!("set sql_select_limit = {rows}")).await?;
    let streamed = conn.stream(sql, sink).await;
    // The connection is used again.
    let restored = conn.execute("set sql_select_limit = default").await;
    let total = streamed?;
    restored?;
    Ok(total)
}

/// What cannot be a part of another query, such as `show`, is left as it is.
fn first_rows(sql: &str, rows: u32) -> String {
    let mut bare = sql.trim_start_matches(|c: char| c.is_whitespace() || c == '(');
    while let Some((_, rest)) = bare
        .strip_prefix("--")
        .and_then(|b| b.split_once('\n'))
        .or(bare.strip_prefix("/*").and_then(|b| b.split_once("*/")))
    {
        bare = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '(');
    }
    let word = bare.split(|c: char| !c.is_alphabetic()).next().unwrap_or_default().to_lowercase();
    if ["select", "with", "values", "table"].contains(&word.as_str()) {
        // The statement can end with a comment.
        format!("select * from (\n{sql}\n) q limit {rows}")
    } else {
        sql.to_owned()
    }
}

/// PostgreSQL prints `t`, but casts to text as `true`, which is what saving compares with.
fn spell_booleans(columns: &[ResultColumn], rows: &mut [Row]) {
    for (i, _) in columns.iter().enumerate().filter(|(_, c)| c.kind == ValueKind::Boolean) {
        for cell in rows.iter_mut().filter_map(|row| row[i].as_mut()) {
            match cell.as_str() {
                "t" => *cell = "true".into(),
                "f" => *cell = "false".into(),
                _ => {}
            }
        }
    }
}

async fn is_alive(slot: &mut Slot) -> bool {
    let idle = slot.last_used.is_some_and(|at| at.elapsed() > IDLE_CHECK);
    match &mut slot.conn {
        None => false,
        Some(conn) if conn.is_broken() => false,
        Some(conn) if idle => {
            // An open transaction that failed answers with an error, but it answers.
            let pinged = timeout(PING_TIMEOUT, conn.execute("select 1")).await;
            pinged.is_ok() && !conn.is_broken()
        }
        Some(_) => true,
    }
}

/// Waits for `work` to end either way, so its connection stays usable.
async fn cancel_after<T>(limit: Duration, cancel: &CancelHandle, work: impl Future<Output = T>) -> T {
    let mut work = std::pin::pin!(work);
    match timeout(limit, &mut work).await {
        Ok(done) => done,
        Err(_) => {
            if let Err(error) = cancel.cancel().await {
                log::warn!("Could not cancel a slow query: {error}");
            }
            work.await
        }
    }
}

fn millis(since: Instant) -> f64 {
    since.elapsed().as_secs_f64() * 1000.0
}

/// Servers the user is connected to, by connection id.
#[derive(Default)]
pub struct Sessions(RwLock<HashMap<String, Arc<Server>>>);

impl Sessions {
    pub async fn get(&self, id: &str) -> AppResult<Arc<Server>> {
        self.0.read().await.get(id).cloned().ok_or_else(|| AppError::connection("Not connected"))
    }

    pub async fn insert(&self, id: String, server: Server) {
        self.0.write().await.insert(id, Arc::new(server));
    }

    pub async fn remove(&self, id: &str) {
        self.0.write().await.remove(id);
    }
}

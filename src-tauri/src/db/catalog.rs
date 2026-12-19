//! Reading what a database holds.

mod mysql;
mod postgres;

use std::collections::HashMap;

use super::Connection;
use crate::{
    error::{AppError, AppResult},
    shared_types::{
        catalog::{Catalog, ForeignKey, Index, ObjectName, ObjectRef, OnDelete, Relation},
        connection::{DatabaseType, ServerInfo},
        rows::{Cell, Row},
    },
};

pub async fn server_info(conn: &mut Connection) -> AppResult<ServerInfo> {
    let (version, databases) = match conn.dialect() {
        DatabaseType::PostgreSQL => (postgres::VERSION, postgres::DATABASES),
        DatabaseType::MySQL => (mysql::VERSION, mysql::DATABASES),
    };
    let version = conn.fetch_value(version).await?.unwrap_or_default();
    let databases = conn.fetch(databases).await?.into_iter().map(|mut row| text(&mut row, 0)).collect();
    Ok(ServerInfo { version, databases })
}

pub async fn load(conn: &mut Connection, database: &str) -> AppResult<Catalog> {
    match conn.dialect() {
        DatabaseType::PostgreSQL => postgres::load(conn).await,
        DatabaseType::MySQL => mysql::load(conn, database).await,
    }
}

/// The statement that creates an object, as the server writes it.
pub async fn definition(conn: &mut Connection, catalog: &Catalog, object: &ObjectRef) -> AppResult<String> {
    match conn.dialect() {
        DatabaseType::PostgreSQL => postgres::definition(conn, catalog, object).await,
        DatabaseType::MySQL => mysql::definition(conn, object).await,
    }
}

impl Catalog {
    pub fn relation(&self, name: &ObjectName) -> AppResult<&Relation> {
        self.relations
            .iter()
            .find(|r| &r.name == name)
            .ok_or_else(|| AppError::invalid(format!("{} no longer exists", name.name)))
    }
}

/// Takes a cell out of a row of our own queries, where null means empty.
fn text(row: &mut Row, i: usize) -> String {
    row.get_mut(i).and_then(Cell::take).unwrap_or_default()
}

fn flag(row: &Row, i: usize) -> bool {
    matches!(row.get(i).and_then(Cell::as_deref), Some("t" | "true" | "1" | "YES"))
}

/// A list the server packed as JSON.
fn list(row: &Row, i: usize) -> AppResult<Vec<String>> {
    let Some(json) = row.get(i).and_then(Cell::as_deref) else { return Ok(Vec::new()) };
    serde_json::from_str(json).map_err(|e| AppError::query(format!("Unexpected answer from the server: {e}")))
}

/// Groups rows that start with schema and name by the object they belong to.
fn by_object<T>(
    rows: Vec<Row>,
    mut read: impl FnMut(&mut Row) -> AppResult<T>,
) -> AppResult<HashMap<ObjectName, Vec<T>>> {
    let mut groups: HashMap<ObjectName, Vec<T>> = HashMap::new();
    for mut row in rows {
        let name = ObjectName::new(text(&mut row, 0), text(&mut row, 1));
        groups.entry(name).or_default().push(read(&mut row)?);
    }
    Ok(groups)
}

/// The primary key, or else a unique index whose columns cannot be null.
fn row_key(relation: &Relation) -> Vec<String> {
    let required = |index: &&Index| {
        index.unique && index.columns.iter().all(|name| relation.column(name).is_some_and(|c| !c.nullable))
    };
    let primary = relation.indexes.iter().find(|i| i.primary);
    primary.or_else(|| relation.indexes.iter().find(required)).map(|i| i.columns.clone()).unwrap_or_default()
}

fn index(row: &mut Row) -> AppResult<Index> {
    Ok(Index { columns: list(row, 3)?, unique: flag(row, 4), primary: flag(row, 5), name: text(row, 2) })
}

fn foreign_key(row: &mut Row) -> AppResult<ForeignKey> {
    Ok(ForeignKey {
        columns: list(row, 3)?,
        target_columns: list(row, 6)?,
        name: text(row, 2),
        target: ObjectName::new(text(row, 4), text(row, 5)),
        on_delete: OnDelete::read(&text(row, 7)),
    })
}

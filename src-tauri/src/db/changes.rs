//! Turning edits from the grid into statements. The user reviews exactly what will run.

use super::Connection;
use crate::{
    error::{AppError, AppResult},
    shared_types::{
        catalog::{Catalog, Relation},
        change::{RowChange, TableChanges},
        connection::DatabaseType,
    },
};

pub fn statements(changes: &[TableChanges], catalog: &Catalog, dialect: DatabaseType) -> AppResult<Vec<String>> {
    let mut all = Vec::new();
    for table in changes {
        let relation = catalog.relation(&table.relation)?;
        for row in &table.rows {
            all.push(statement(relation, row, dialect)?);
        }
    }
    Ok(all)
}

/// Every statement has to touch exactly one row, otherwise nothing is saved.
pub async fn apply(conn: &mut Connection, statements: &[String]) -> AppResult<()> {
    conn.transaction(statements, |_, count| match count {
        1 => Ok(()),
        0 => Err(AppError::Conflict {
            message: "A row was changed or deleted by someone else since you loaded it. Nothing was saved.".into(),
        }),
        n => Err(AppError::Conflict { message: format!("One change would touch {n} rows. Nothing was saved.") }),
    })
    .await
}

fn statement(relation: &Relation, change: &RowChange, dialect: DatabaseType) -> AppResult<String> {
    let table = dialect.object(&relation.name);
    let known = |name: &str| {
        relation.column(name).ok_or_else(|| AppError::invalid(format!("Column \"{name}\" no longer exists")))
    };
    match change {
        RowChange::Insert { values } if values.is_empty() => Ok(match dialect {
            DatabaseType::PostgreSQL => format!("insert into {table} default values"),
            DatabaseType::MySQL => format!("insert into {table} () values ()"),
        }),
        RowChange::Insert { values } => {
            let columns = values.iter().map(|v| known(&v.column)).collect::<AppResult<Vec<_>>>()?;
            let names: Vec<_> = columns.iter().map(|c| &c.name).collect();
            let values: Vec<_> = values.iter().zip(&columns).map(|(v, c)| dialect.value(&v.value, c.kind)).collect();
            Ok(format!("insert into {table} ({}) values ({})", dialect.quote_list(&names), values.join(", ")))
        }
        RowChange::Update { key, cells } => {
            let mut set = Vec::new();
            let mut unchanged = key_condition(relation, key, dialect)?;
            for cell in cells {
                let column = known(&cell.column)?;
                set.push(format!("{} = {}", dialect.quote(&column.name), dialect.value(&cell.new, column.kind)));
                unchanged.push(dialect.same_text(&cell.column, &cell.old));
            }
            if set.is_empty() {
                return Err(AppError::invalid("This change is empty"));
            }
            Ok(format!("update {table} set {} where {}", set.join(", "), unchanged.join(" and ")))
        }
        RowChange::Delete { key } => {
            Ok(format!("delete from {table} where {}", key_condition(relation, key, dialect)?.join(" and ")))
        }
    }
}

pub fn key_condition(relation: &Relation, key: &[String], dialect: DatabaseType) -> AppResult<Vec<String>> {
    if relation.row_key.is_empty() || relation.row_key.len() != key.len() {
        return Err(AppError::invalid(format!(
            "{} has no primary key, so its rows cannot be changed safely",
            relation.name.name
        )));
    }
    let pairs = relation.row_key.iter().zip(key);
    Ok(pairs
        .map(|(name, value)| {
            format!("{} = {}", dialect.quote(name), dialect.value(&Some(value.clone()), relation.kind_of(name)))
        })
        .collect())
}

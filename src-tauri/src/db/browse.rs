//! Reading the rows of one table or view.

use super::filter;
use crate::{
    error::{AppError, AppResult},
    shared_types::{
        catalog::{Relation, RelationKind},
        connection::DatabaseType,
        rows::{ResultColumn, RowSelection},
    },
};

pub fn columns(relation: &Relation) -> Vec<ResultColumn> {
    let column = |c: &crate::shared_types::catalog::Column| ResultColumn {
        name: c.name.clone(),
        type_name: c.type_name.clone(),
        kind: c.kind,
    };
    relation.columns.iter().map(column).collect()
}

pub fn select(relation: &Relation, selection: &RowSelection, dialect: DatabaseType) -> AppResult<String> {
    let names: Vec<_> = relation.columns.iter().map(|c| &c.name).collect();
    let mut sql = format!("select {} from {}", dialect.quote_list(&names), dialect.object(&relation.name));
    if let Some(condition) = filter::to_sql(&selection.filter, relation, dialect)? {
        sql += &format!(" where {condition}");
    }
    if let Some(order) = order_by(relation, selection, dialect)? {
        sql += &format!(" order by {order}");
    }
    Ok(sql)
}

pub fn count(relation: &Relation, selection: &RowSelection, dialect: DatabaseType) -> AppResult<String> {
    let condition = filter::to_sql(&selection.filter, relation, dialect)?;
    let condition = condition.map(|c| format!(" where {c}")).unwrap_or_default();
    Ok(format!("select count(*) from {}{condition}", dialect.object(&relation.name)))
}

/// Ends with the row key, so pages neither repeat nor skip rows that sort the same.
fn order_by(relation: &Relation, selection: &RowSelection, dialect: DatabaseType) -> AppResult<Option<String>> {
    let mut terms = Vec::new();
    if let Some(sort) = &selection.sort {
        if relation.column(&sort.column).is_none() {
            return Err(AppError::invalid(format!("Column \"{}\" does not exist", sort.column)));
        }
        terms.push(format!("{}{}", dialect.quote(&sort.column), if sort.descending { " desc" } else { "" }));
    }
    let sorted = selection.sort.as_ref().map(|s| s.column.as_str());
    terms.extend(relation.row_key.iter().filter(|k| Some(k.as_str()) != sorted).map(|k| dialect.quote(k)));
    if relation.row_key.is_empty() && relation.kind == RelationKind::Table && dialect == DatabaseType::PostgreSQL {
        terms.push("ctid".into());
    }
    Ok((!terms.is_empty()).then(|| terms.join(", ")))
}

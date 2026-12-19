//! Reading the rows of one table or view.

use super::filter;
use crate::{
    error::{AppError, AppResult},
    shared_types::{
        catalog::{Relation, RelationKind},
        connection::DatabaseType,
        rows::{ResultColumn, RowSelection, Sort},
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

/// `limit` says how many rows and how many to skip before them.
pub fn select(
    relation: &Relation,
    selection: &RowSelection,
    dialect: DatabaseType,
    limit: Option<(u32, u32)>,
) -> AppResult<String> {
    let condition = filter::to_sql(&selection.filter, relation, dialect)?;
    let order = order_by(relation, selection.sort.as_ref(), dialect)?;
    Ok(build(relation, condition, order, dialect, limit))
}

/// Rows for a condition of our own, in the order of their key.
pub fn select_where(
    relation: &Relation,
    condition: String,
    dialect: DatabaseType,
    limit: Option<(u32, u32)>,
) -> AppResult<String> {
    Ok(build(relation, Some(condition), order_by(relation, None, dialect)?, dialect, limit))
}

fn build(
    relation: &Relation,
    condition: Option<String>,
    order: Option<String>,
    dialect: DatabaseType,
    limit: Option<(u32, u32)>,
) -> String {
    let names: Vec<_> = relation.columns.iter().map(|c| &c.name).collect();
    let mut sql = format!("select {} from {}", dialect.quote_list(&names), dialect.object(&relation.name));
    if let Some(condition) = condition {
        sql += &format!(" where {condition}");
    }
    if let Some(order) = order {
        sql += &format!(" order by {order}");
    }
    if let Some((rows, skipped)) = limit {
        sql += &format!(" limit {rows} offset {skipped}");
    }
    sql
}

pub fn count(relation: &Relation, selection: &RowSelection, dialect: DatabaseType) -> AppResult<String> {
    let condition = filter::to_sql(&selection.filter, relation, dialect)?;
    let condition = condition.map(|c| format!(" where {c}")).unwrap_or_default();
    Ok(format!("select count(*) from {}{condition}", dialect.object(&relation.name)))
}

/// Ends with the row key, so pages neither repeat nor skip rows that sort the same.
fn order_by(relation: &Relation, sort: Option<&Sort>, dialect: DatabaseType) -> AppResult<Option<String>> {
    let mut terms = Vec::new();
    if let Some(sort) = sort {
        if relation.column(&sort.column).is_none() {
            return Err(AppError::invalid(format!("Column \"{}\" does not exist", sort.column)));
        }
        terms.push(format!("{}{}", dialect.quote(&sort.column), if sort.descending { " desc" } else { "" }));
    }
    let sorted = sort.map(|s| s.column.as_str());
    terms.extend(relation.row_key.iter().filter(|k| Some(k.as_str()) != sorted).map(|k| dialect.quote(k)));
    if relation.row_key.is_empty() && relation.kind == RelationKind::Table && dialect == DatabaseType::PostgreSQL {
        terms.push("ctid".into());
    }
    Ok((!terms.is_empty()).then(|| terms.join(", ")))
}

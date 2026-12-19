use serde::{Deserialize, Serialize};
use specta::Type;

use super::catalog::{ObjectName, ValueKind};

/// A value exactly as the server prints it, `None` for NULL. Keeping text end to end means
/// large numbers, timestamps and exact decimals never pass through a lossy JavaScript type.
pub type Cell = Option<String>;
pub type Row = Vec<Cell>;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ResultColumn {
    pub name: String,
    pub type_name: String,
    pub kind: ValueKind,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Sort {
    pub column: String,
    pub descending: bool,
}

/// Which rows of a table: shared by the grid, the row count and the export.
#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RowSelection {
    pub relation: ObjectName,
    /// As typed: `status = paid and total > 50`, or any text to look for.
    pub filter: String,
    pub sort: Option<Sort>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RowPage {
    pub columns: Vec<ResultColumn>,
    pub rows: Vec<Row>,
    pub has_more: bool,
    pub elapsed_ms: f64,
}

/// What one statement from the SQL editor returned.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    /// Empty when the statement returns no rows, such as an update.
    pub columns: Vec<ResultColumn>,
    pub rows: Vec<Row>,
    /// Rows returned or changed. Larger than `rows` when the result was cut.
    pub total: u64,
    pub elapsed_ms: f64,
}

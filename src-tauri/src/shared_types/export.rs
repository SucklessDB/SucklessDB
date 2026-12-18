use serde::Deserialize;
use specta::Type;

use super::rows::{ResultColumn, Row, RowSelection};

#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ExportFormat {
    Csv {
        separator: String,
        header: bool,
    },
    Sql {
        table: String,
        #[serde(rename = "createTable")]
        create_table: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ExportSource {
    /// Read again from the server, so it is not limited to what the grid has loaded.
    Table { selection: RowSelection },
    /// Run again, read-only. For results that were cut.
    Query { sql: String },
    /// Rows the frontend already has.
    Rows { columns: Vec<ResultColumn>, rows: Vec<Row> },
}

#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub source: ExportSource,
    pub format: ExportFormat,
    /// Stop after this many rows. Used by the preview.
    pub limit: Option<u32>,
}

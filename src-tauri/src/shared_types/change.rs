use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    catalog::{ObjectName, ObjectRef},
    rows::{Cell, RowSelection},
};

#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CellChange {
    pub column: String,
    /// What the user saw. Saving fails when the row no longer holds it.
    pub old: Cell,
    pub new: Cell,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NewValue {
    pub column: String,
    pub value: Cell,
}

/// An edit of one row. `key` holds the values of the relation's `row_key`, in that order.
#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RowChange {
    Update {
        key: Vec<String>,
        cells: Vec<CellChange>,
    },
    /// Columns left out get their default.
    Insert {
        values: Vec<NewValue>,
    },
    Delete {
        key: Vec<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TableChanges {
    pub relation: ObjectName,
    pub rows: Vec<RowChange>,
}

/// A column as typed in the structure editor. Type and default are SQL.
#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ColumnSpec {
    pub name: String,
    pub type_name: String,
    pub nullable: bool,
    pub default: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ForeignKeySpec {
    pub name: String,
    pub columns: Vec<String>,
    pub target: ObjectName,
    pub target_columns: Vec<String>,
    pub on_delete: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SchemaChange {
    CreateTable {
        name: ObjectName,
        columns: Vec<ColumnSpec>,
        #[serde(rename = "primaryKey")]
        primary_key: Vec<String>,
        #[serde(rename = "foreignKeys")]
        foreign_keys: Vec<ForeignKeySpec>,
    },
    RenameTable {
        table: ObjectName,
        to: String,
    },
    AddColumn {
        table: ObjectName,
        column: ColumnSpec,
    },
    AlterColumn {
        table: ObjectName,
        name: String,
        column: ColumnSpec,
    },
    DropColumn {
        table: ObjectName,
        name: String,
    },
    CreateIndex {
        table: ObjectName,
        name: String,
        columns: Vec<String>,
        unique: bool,
    },
    DropIndex {
        table: ObjectName,
        name: String,
    },
    AddForeignKey {
        table: ObjectName,
        key: ForeignKeySpec,
    },
    DropForeignKey {
        table: ObjectName,
        name: String,
    },
    DropObject {
        object: ObjectRef,
    },
    /// A view, routine or trigger written as SQL: a new one, or a new version of `replaces`.
    SaveObject {
        replaces: Option<ObjectRef>,
        sql: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum OnExisting {
    Keep,
    Overwrite,
}

/// Which rows of the source table to copy.
#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum CopyRows {
    Keys { relation: ObjectName, keys: Vec<Vec<String>> },
    Matching { selection: RowSelection },
}

#[derive(Debug, Clone, PartialEq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CopyRequest {
    pub rows: CopyRows,
    pub on_existing: OnExisting,
    /// Also copy rows the copied ones point to, when the target does not have them.
    pub include_linked: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CopyStep {
    pub relation: ObjectName,
    /// False for rows brought along because another one points to them.
    pub requested: bool,
    pub added: u32,
    /// Exists in the target with other values.
    pub different: u32,
    pub identical: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CopySummary {
    /// In the order they are written: rows others point to come first.
    pub steps: Vec<CopyStep>,
    /// Rows that will be written.
    pub writes: u32,
    /// Linked rows the target lacks. The copy is refused while there are any.
    pub missing_links: u32,
}

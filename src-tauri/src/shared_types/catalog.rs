use serde::{Deserialize, Serialize};
use specta::Type;

/// What one database holds, read in one go when it is opened.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    /// Names in this schema are shown without it.
    pub default_schema: String,
    pub relations: Vec<Relation>,
    pub routines: Vec<Routine>,
    pub triggers: Vec<Trigger>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ObjectName {
    pub schema: String,
    pub name: String,
}

impl ObjectName {
    pub fn new(schema: impl Into<String>, name: impl Into<String>) -> Self {
        Self { schema: schema.into(), name: name.into() }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RelationKind {
    Table,
    View,
    MaterializedView,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Relation {
    pub name: ObjectName,
    pub kind: RelationKind,
    /// From the server's statistics. `None` when it has never counted.
    pub estimated_rows: Option<i64>,
    pub columns: Vec<Column>,
    pub indexes: Vec<Index>,
    pub foreign_keys: Vec<ForeignKey>,
    /// Columns that identify one row: the primary key, or a unique index without nulls.
    /// Empty means rows cannot be edited.
    pub row_key: Vec<String>,
}

impl Relation {
    pub fn column(&self, name: &str) -> Option<&Column> {
        self.columns.iter().find(|c| c.name == name)
    }

    pub fn kind_of(&self, name: &str) -> ValueKind {
        self.column(name).map_or(ValueKind::Text, |c| c.kind)
    }
}

/// How a value behaves in the grid: alignment, editing and filtering.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ValueKind {
    Number,
    Boolean,
    Temporal,
    Json,
    Binary,
    Text,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    pub name: String,
    pub type_name: String,
    pub kind: ValueKind,
    pub nullable: bool,
    pub default: Option<String>,
    /// Filled in by the server: identity, auto increment or generated.
    pub generated: bool,
    /// Worked out from other columns, so it can never be written.
    #[serde(skip)]
    pub computed: bool,
    /// An identity that only accepts a value when told to.
    #[serde(skip)]
    pub identity_always: bool,
    /// Allowed values of an enum type.
    pub options: Vec<String>,
    /// SQL that has to be repeated when the column is written out again, such as
    /// `auto_increment` or a comment. Only used here.
    #[serde(skip)]
    pub carry: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Index {
    pub name: String,
    /// Column names, or expressions for functional indexes.
    pub columns: Vec<String>,
    pub unique: bool,
    pub primary: bool,
}

/// What happens to a row when the one it points to is deleted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum OnDelete {
    #[serde(rename = "no action")]
    NoAction,
    #[serde(rename = "restrict")]
    Restrict,
    #[serde(rename = "cascade")]
    Cascade,
    #[serde(rename = "set null")]
    SetNull,
    #[serde(rename = "set default")]
    SetDefault,
}

impl OnDelete {
    pub fn sql(self) -> &'static str {
        match self {
            Self::NoAction => "no action",
            Self::Restrict => "restrict",
            Self::Cascade => "cascade",
            Self::SetNull => "set null",
            Self::SetDefault => "set default",
        }
    }

    /// As the server spells it. Doing nothing is the default everywhere.
    pub fn read(text: &str) -> Self {
        let all = [Self::Restrict, Self::Cascade, Self::SetNull, Self::SetDefault];
        all.into_iter().find(|a| a.sql().eq_ignore_ascii_case(text)).unwrap_or(Self::NoAction)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ForeignKey {
    pub name: String,
    pub columns: Vec<String>,
    pub target: ObjectName,
    pub target_columns: Vec<String>,
    pub on_delete: OnDelete,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RoutineKind {
    Function,
    Procedure,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Routine {
    pub name: ObjectName,
    pub kind: RoutineKind,
    /// Argument types. Tells overloaded PostgreSQL functions apart.
    pub arguments: String,
    pub returns: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Trigger {
    pub name: String,
    pub table: ObjectName,
    /// The function it calls. PostgreSQL only.
    pub function: Option<ObjectName>,
}

/// Points at one object, for reading its definition or dropping it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ObjectRef {
    Table { name: ObjectName },
    View { name: ObjectName, materialized: bool },
    Routine { name: ObjectName, routine: RoutineKind, arguments: String },
    Trigger { name: String, table: ObjectName },
}

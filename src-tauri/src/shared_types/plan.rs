use serde::Serialize;
use specta::Type;

/// How the server answers a query, the same for every kind of server.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QueryPlan {
    /// From the last step to the first ones, each above those it takes rows from.
    pub steps: Vec<PlanStep>,
    /// The query really ran. Otherwise everything is an estimate.
    pub measured: bool,
    pub elapsed_ms: Option<f64>,
    /// What the server answered, for other tools.
    pub source: String,
}

/// Rows and times are totals of all repetitions.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlanStep {
    pub depth: u32,
    /// `Full scan`, `Index`, `Join`, or the server's own name for less common ones.
    pub name: String,
    pub target: String,
    /// The table this step reads.
    pub table: Option<String>,
    /// All of the table, or all of one of its indexes.
    pub whole_table: bool,
    /// What the index was searched for.
    pub condition: Option<String>,
    /// Checked on every row read.
    pub filter: Option<String>,
    pub expected_rows: Option<f64>,
    pub rows: Option<f64>,
    /// For a join the pairs it compared, when it had to try them out.
    pub rows_read: Option<f64>,
    pub loops: Option<f64>,
    /// Without the steps under it.
    pub own_ms: Option<f64>,
}

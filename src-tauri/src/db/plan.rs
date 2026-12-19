//! Asks the server how it answers a query, and reads the answer into steps that look the same everywhere.

mod mysql;
mod postgres;

use super::{Collector, Connection};
use crate::{
    error::{AppError, AppResult},
    shared_types::{
        catalog::{Catalog, Relation},
        connection::DatabaseType,
        plan::{PlanStep, QueryPlan},
    },
};

/// `measure` runs the query, in a transaction that cannot write anything.
pub async fn explain(conn: &mut Connection, catalog: &Catalog, sql: &str, measure: bool) -> AppResult<QueryPlan> {
    let sql = sql.trim().trim_end_matches(';');
    if !measure {
        return ask(conn, catalog, sql, false).await;
    }
    conn.execute("start transaction read only").await?;
    let plan = ask(conn, catalog, sql, true).await;
    let ended = conn.execute("rollback").await;
    let plan = plan?;
    ended?;
    Ok(plan)
}

async fn ask(conn: &mut Connection, catalog: &Catalog, sql: &str, measure: bool) -> AppResult<QueryPlan> {
    match conn.dialect() {
        DatabaseType::PostgreSQL => {
            let prefix = if measure { "explain (analyze, format json) " } else { "explain (format json) " };
            let answer = conn.fetch(&format!("{prefix}{sql}")).await.map_err(|e| without_prefix(e, prefix))?;
            postgres::read(&joined(answer), catalog)
        }
        DatabaseType::MySQL => {
            let prefix = if measure { "explain analyze" } else { "explain format=tree" };
            match conn.fetch(&format!("{prefix} {sql}")).await.map(joined) {
                Ok(tree) if mysql::is_tree(&tree) => return Ok(mysql::read_tree(&tree, catalog, sql, measure)),
                Ok(_) => {}
                // Servers older than 8.0.18 do not know the prefix. A mistake in the query fails again below.
                Err(AppError::Query { message, .. }) if message.contains("error in your SQL syntax") => {}
                Err(error) => return Err(error),
            }
            let mut table = Collector::new(usize::MAX);
            conn.stream(&format!("explain {sql}"), &mut table).await?;
            let columns: Vec<_> = table.columns.into_iter().map(|c| c.name).collect();
            Ok(mysql::read_table(&columns, &table.rows, catalog, sql))
        }
    }
}

fn joined(rows: Vec<crate::shared_types::rows::Row>) -> String {
    rows.into_iter().flatten().flatten().collect::<Vec<_>>().join("\n")
}

/// Errors point into the statement the user wrote.
fn without_prefix(error: AppError, prefix: &str) -> AppError {
    match error {
        AppError::Query { message, detail, hint, position } => {
            let position = position.and_then(|p| p.checked_sub(prefix.len() as u32)).filter(|p| *p > 0);
            AppError::Query { message, detail, hint, position }
        }
        other => other,
    }
}

/// A step with those it takes rows from.
#[derive(Debug, Default)]
struct Node {
    /// `depth` and `own_ms` are filled in once the tree is whole.
    step: PlanStep,
    ms: Option<f64>,
    children: Vec<Node>,
}

impl Node {
    /// Some steps are not timed by themselves.
    fn time(&self) -> f64 {
        self.ms.unwrap_or_else(|| self.children.iter().map(Node::time).sum())
    }
}

fn flatten(roots: Vec<Node>) -> Vec<PlanStep> {
    fn add(node: Node, depth: u32, steps: &mut Vec<PlanStep>) {
        let below: f64 = node.children.iter().map(Node::time).sum();
        let own_ms = node.ms.map(|ms| (ms - below).max(0.0));
        steps.push(PlanStep { depth, own_ms, ..node.step });
        node.children.into_iter().for_each(|child| add(child, depth + 1, steps));
    }
    let mut steps = Vec::new();
    roots.into_iter().for_each(|root| add(root, 0, &mut steps));
    steps
}

/// Plans leave the schema out, so the default one is the best guess.
fn relation<'a>(catalog: &'a Catalog, name: &str) -> Option<&'a Relation> {
    let named = || catalog.relations.iter().filter(|r| r.name.name.eq_ignore_ascii_case(name));
    named().find(|r| r.name.schema == catalog.default_schema).or_else(|| named().next())
}

/// `((a = 1) AND (b = 2))` without the outer brackets, when they belong together.
fn unwrapped(text: &str) -> &str {
    let text = text.trim();
    let Some(inner) = text.strip_prefix('(').and_then(|t| t.strip_suffix(')')) else { return text };
    let mut depth = 0;
    let mut quoted = false;
    for c in inner.chars() {
        match c {
            '\'' => quoted = !quoted,
            '(' if !quoted => depth += 1,
            ')' if !quoted => depth -= 1,
            _ => {}
        }
        if depth < 0 {
            return text;
        }
    }
    inner
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unwraps_only_a_pair() {
        assert_eq!(unwrapped("((a = 1) AND (b = ')'))"), "(a = 1) AND (b = ')')");
        assert_eq!(unwrapped("(a = 1) or (b = 2)"), "(a = 1) or (b = 2)");
        assert_eq!(unwrapped("a"), "a");
    }
}

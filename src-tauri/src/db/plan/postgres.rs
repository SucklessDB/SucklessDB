use serde_json::Value;

use super::{flatten, relation, unwrapped, Node};
use crate::{
    error::{AppError, AppResult},
    shared_types::{
        catalog::Catalog,
        plan::{PlanStep, QueryPlan},
    },
};

pub fn read(json: &str, catalog: &Catalog) -> AppResult<QueryPlan> {
    let unreadable = || AppError::invalid("The server described the plan in an unknown way");
    let answer: Value = serde_json::from_str(json).map_err(|_| unreadable())?;
    let root = answer.get(0).ok_or_else(unreadable)?;
    let plan = root.get("Plan").ok_or_else(unreadable)?;
    let elapsed_ms = root.get("Execution Time").and_then(Value::as_f64);
    Ok(QueryPlan {
        steps: flatten(nodes(plan, 1.0, catalog)),
        measured: elapsed_ms.is_some(),
        elapsed_ms,
        source: json.to_owned(),
    })
}

/// `workers` is how many processes share the step, and so its time.
fn nodes(plan: &Value, workers: f64, catalog: &Catalog) -> Vec<Node> {
    let text = |key: &str| plan.get(key).and_then(Value::as_str);
    let number = |key: &str| plan.get(key).and_then(Value::as_f64);
    let list = |key: &str| {
        let items = plan.get(key).and_then(Value::as_array);
        items.map(|all| all.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "))
    };
    let kind = text("Node Type").unwrap_or_default();
    let below = match kind {
        "Gather" | "Gather Merge" => number("Workers Launched").unwrap_or(0.0) + 1.0,
        _ => workers,
    };
    let children: Vec<Node> = plan
        .get("Plans")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .flat_map(|p| nodes(p, below, catalog))
        .collect();
    // A part of the join above it.
    if kind == "Hash" {
        return children;
    }

    let table = text("Relation Name");
    let by_index = matches!(kind, "Index Scan" | "Index Only Scan");
    let whole_index = by_index && text("Index Cond").is_none();
    let (name, target) = match kind {
        "Seq Scan" => ("Full scan", table.unwrap_or_default().to_owned()),
        _ if by_index => (
            if whole_index { "Full index scan" } else { "Index" },
            format!("{} on {}", text("Index Name").unwrap_or_default(), table.unwrap_or_default()),
        ),
        "Bitmap Index Scan" => ("Index", text("Index Name").unwrap_or_default().to_owned()),
        "Bitmap Heap Scan" => ("Rows found by index", table.unwrap_or_default().to_owned()),
        "Sort" | "Incremental Sort" => ("Sort", format!("by {}", list("Sort Key").unwrap_or_default())),
        "Aggregate" => match list("Group Key") {
            Some(key) => ("Group", format!("by {key}")),
            None => ("Aggregate", String::new()),
        },
        "Limit" => ("Limit", number("Plan Rows").unwrap_or_default().to_string()),
        "Nested Loop" | "Hash Join" | "Merge Join" => {
            let on = ["Hash Cond", "Merge Cond", "Join Filter"].into_iter().find_map(text);
            ("Join", on.map(|c| format!("on {}", unwrapped(c))).unwrap_or_default())
        }
        "ModifyTable" => (text("Operation").unwrap_or(kind), table.unwrap_or_default().to_owned()),
        _ => (
            kind,
            ["Relation Name", "CTE Name", "Function Name", "Alias"]
                .into_iter()
                .find_map(text)
                .unwrap_or_default()
                .into(),
        ),
    };

    let whole_table = kind == "Seq Scan" || whole_index;
    let reads = whole_table || by_index || kind == "Bitmap Heap Scan";
    let loops = number("Actual Loops");
    let total = |key: &str| Some(number(key)? * loops?);
    let rows = total("Actual Rows");
    let rows_read = match rows {
        Some(rows) => Some(
            rows + total("Rows Removed by Filter").unwrap_or(0.0)
                + total("Rows Removed by Index Recheck").unwrap_or(0.0),
        ),
        None if whole_table => {
            table.and_then(|t| relation(catalog, t)).and_then(|r| r.estimated_rows).map(|rows| rows as f64)
        }
        None => None,
    };
    let step = PlanStep {
        name: name.to_owned(),
        target,
        table: table.filter(|_| reads).map(str::to_owned),
        whole_table,
        condition: ["Index Cond", "Recheck Cond"].into_iter().find_map(text).map(|c| unwrapped(c).to_owned()),
        filter: text("Filter").map(|c| unwrapped(c).to_owned()),
        expected_rows: number("Plan Rows").map(|rows| rows * loops.unwrap_or(1.0).max(1.0)),
        rows,
        rows_read: if reads {
            rows_read
        } else {
            rows.zip(total("Rows Removed by Join Filter")).map(|(kept, lost)| kept + lost)
        },
        // Processes that share the work do not repeat it.
        loops: loops.map(|loops| loops / workers),
        ..PlanStep::default()
    };
    vec![Node { step, ms: total("Actual Total Time").map(|ms| ms / workers), children }]
}

#[cfg(test)]
mod tests {
    use super::*;

    const JOIN: &str = r#"[{"Plan": {"Node Type": "Gather", "Plan Rows": 9, "Workers Launched": 1,
        "Actual Total Time": 50.0, "Actual Rows": 8, "Actual Loops": 1, "Plans": [
        {"Node Type": "Hash Join", "Plan Rows": 9, "Hash Cond": "(o.customer_id = c.id)",
         "Actual Total Time": 45.0, "Actual Rows": 4, "Actual Loops": 2, "Plans": [
            {"Node Type": "Seq Scan", "Relation Name": "orders", "Alias": "o", "Plan Rows": 9, "Filter": "(total > '9'::numeric)",
             "Actual Total Time": 40.0, "Actual Rows": 4, "Actual Loops": 2, "Rows Removed by Filter": 9996},
            {"Node Type": "Hash", "Plan Rows": 60, "Actual Total Time": 2.0, "Actual Rows": 60, "Actual Loops": 2, "Plans": [
                {"Node Type": "Index Only Scan", "Relation Name": "customers", "Index Name": "customers_pkey", "Index Cond": "(id > 0)", "Plan Rows": 60,
                 "Actual Total Time": 1.0, "Actual Rows": 60, "Actual Loops": 2}]}]}]},
        "Execution Time": 51.5}]"#;

    #[test]
    fn counts_pairs_compared_by_a_join() {
        let join = r#"[{"Plan": {"Node Type": "Nested Loop", "Plan Rows": 9, "Join Filter": "(a.x > b.x)",
            "Rows Removed by Join Filter": 990, "Actual Total Time": 5.0, "Actual Rows": 10, "Actual Loops": 2}, "Execution Time": 6}]"#;
        let plan = read(join, &Catalog::default()).unwrap();
        assert_eq!((plan.steps[0].rows, plan.steps[0].rows_read), (Some(20.0), Some(2000.0)));
        assert_eq!(plan.steps[0].target, "on a.x > b.x");
    }

    #[test]
    fn counts_the_work_of_all_workers_but_not_their_time() {
        let plan = read(JOIN, &Catalog::default()).unwrap();
        let names: Vec<_> = plan.steps.iter().map(|s| (s.depth, s.name.as_str(), s.target.as_str())).collect();
        let expected = [
            (0, "Gather", ""),
            (1, "Join", "on o.customer_id = c.id"),
            (2, "Full scan", "orders"),
            (2, "Index", "customers_pkey on customers"),
        ];
        assert_eq!(names, expected);
        assert_eq!((plan.measured, plan.elapsed_ms), (true, Some(51.5)));
        let times: Vec<_> = plan.steps.iter().map(|s| s.own_ms.unwrap()).collect();
        assert_eq!(times, [5.0, 4.0, 40.0, 1.0]);
        let scan = &plan.steps[2];
        assert_eq!((scan.rows, scan.rows_read, scan.whole_table), (Some(8.0), Some(20000.0), true));
        assert_eq!(scan.loops, Some(1.0));
        assert_eq!(scan.filter.as_deref(), Some("total > '9'::numeric"));
    }
}

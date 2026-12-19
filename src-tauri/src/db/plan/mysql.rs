use super::{flatten, relation, unwrapped, Node};
use crate::shared_types::{
    catalog::Catalog,
    plan::{PlanStep, QueryPlan},
    rows::Row,
};

/// Updates and deletes answer `<not executable by iterator executor>` instead.
pub fn is_tree(text: &str) -> bool {
    text.trim_start().starts_with("-> ") && !text.contains("<not executable")
}

/// `-> Filter: (a > 1)  (cost=1 rows=2) (actual time=0.1..0.2 rows=1 loops=1)`, indented by four spaces a level.
pub fn read_tree(text: &str, catalog: &Catalog, sql: &str, measured: bool) -> QueryPlan {
    let mut lines: Vec<(usize, String)> = Vec::new();
    for line in text.lines() {
        match (line.trim_start().strip_prefix("-> "), lines.last_mut()) {
            (Some(step), _) => lines.push(((line.len() - line.trim_start().len()) / 4, step.trim().to_owned())),
            // Text values in conditions can contain line breaks.
            (None, Some((_, last))) => *last = format!("{last} {}", line.trim()),
            (None, None) => {}
        }
    }
    let mut lines = lines.into_iter().peekable();
    let mut roots = Vec::new();
    while let Some((level, line)) = lines.next() {
        roots.extend(node(level, &line, &mut lines, catalog, sql));
    }
    let elapsed_ms = measured.then(|| roots.iter().map(Node::time).sum());
    QueryPlan { steps: flatten(roots), measured, elapsed_ms, source: text.trim().to_owned() }
}

fn node(
    level: usize,
    line: &str,
    lines: &mut std::iter::Peekable<impl Iterator<Item = (usize, String)>>,
    catalog: &Catalog,
    sql: &str,
) -> Vec<Node> {
    let mut children = Vec::new();
    while let Some((below, line)) = lines.next_if(|(next, _)| *next > level) {
        children.extend(node(below, &line, lines, catalog, sql));
    }
    let end =
        ["  (cost=", "  (actual time=", "  (never executed)", "  (rows="].iter().filter_map(|m| line.rfind(m)).min();
    let (what, numbers) = line.split_at(end.unwrap_or(line.len()));
    let (estimate, actual) = match numbers.find("(actual ") {
        Some(at) => numbers.split_at(at),
        None => (numbers, ""),
    };
    let loops = value(actual, "loops=").or(numbers.contains("(never executed)").then_some(0.0));
    let rows = value(actual, "rows=").zip(loops).map(|(rows, loops)| rows * loops).or(loops.filter(|l| *l == 0.0));
    let expected_rows = value(estimate, "rows=").map(|rows| rows * loops.unwrap_or(1.0).max(1.0));
    let ms = value(actual, "..").zip(loops).map(|(ms, loops)| ms * loops);

    // A part of the join above it.
    if what == "Hash" {
        return children;
    }
    // Belongs to the step that reads or pairs the rows, where it says how many of them were in vain.
    if let Some(filter) = what.strip_prefix("Filter: ") {
        if let [child] = children.as_mut_slice() {
            let is_join = child.step.name == "Join";
            if (child.step.table.is_some() || is_join) && child.step.filter.is_none() {
                if is_join {
                    child.step.rows_read = child.step.rows.or(child.step.expected_rows);
                }
                child.step.filter = Some(unwrapped(filter).to_owned());
                (child.step.rows, child.step.expected_rows, child.ms) = (rows, expected_rows, ms.or(child.ms));
                return children;
            }
        }
    }
    let mut step = PlanStep { loops, rows, expected_rows, ..describe(what, catalog, sql) };
    step.rows_read = rows.or(expected_rows).filter(|_| step.table.is_some());
    vec![Node { step, ms, children }]
}

/// The number after `key`, or the second one of `0.1..0.2`.
fn value(text: &str, key: &str) -> Option<f64> {
    let rest = &text[text.find(key)? + key.len()..];
    let number = rest.split([' ', ')']).next()?;
    number.rsplit("..").next()?.parse().ok()
}

fn describe(what: &str, catalog: &Catalog, sql: &str) -> PlanStep {
    let step =
        |name: &str, target: &str| PlanStep { name: name.into(), target: target.trim().into(), ..Default::default() };
    if let Some(table) = what.strip_prefix("Table scan on ").filter(|t| !t.starts_with('<')) {
        let table = real_name(table, catalog, sql);
        return PlanStep { table: Some(table.clone()), whole_table: true, ..step("Full scan", &table) };
    }
    if let Some((kind, rest)) = what.split_once(" on ").filter(|(kind, _)| kind.to_lowercase().contains("index ")) {
        if let Some((table, rest)) = rest.split_once(" using ") {
            let table = real_name(table, catalog, sql);
            let (index, condition) = rest.split_once(' ').unwrap_or((rest, ""));
            let condition = unwrapped(condition.trim_start_matches("over ")).to_owned();
            let whole_table = kind.ends_with("ndex scan");
            let (name, target) = index_step(index, &table, whole_table);
            return PlanStep {
                condition: Some(condition).filter(|c| !c.is_empty() && !whole_table),
                table: Some(table),
                whole_table,
                ..step(name, &target)
            };
        }
    }
    if let Some((kind, on)) = what.split_once(" join") {
        let on = unwrapped(on);
        return step(
            "Join",
            &if on.is_empty() || on == "no condition" { kind.to_lowercase() } else { format!("on {on}") },
        );
    }
    match what.split_once(": ") {
        Some(("Sort", by)) => step("Sort", &format!("by {by}")),
        Some(("Limit", rows)) => step("Limit", rows.trim_end_matches(" row(s)")),
        Some(("Group aggregate", of)) => step("Group", of),
        Some((name, target)) => step(name, target),
        None if what.starts_with("Aggregate using") => step("Group", ""),
        None => step(what, ""),
    }
}

/// The primary key holds the rows themselves, so all of it is the table.
fn index_step(index: &str, table: &str, whole: bool) -> (&'static str, String) {
    match (whole, index) {
        (true, "PRIMARY") => ("Full scan", table.to_owned()),
        (true, _) => ("Full index scan", format!("{index} on {table}")),
        (false, _) => ("Index", format!("{index} on {table}")),
    }
}

/// MySQL only says the alias: `from orders o` is looked up in the query.
fn real_name(alias: &str, catalog: &Catalog, sql: &str) -> String {
    let alias = alias.trim_matches('`');
    if relation(catalog, alias).is_some() {
        return alias.to_owned();
    }
    let words: Vec<_> =
        sql.split(|c: char| !c.is_alphanumeric() && c != '_' && c != '$').filter(|w| !w.is_empty()).collect();
    let before = |i: usize| i.checked_sub(1).map(|i| words[i]);
    let found = words.iter().enumerate().filter(|(_, w)| w.eq_ignore_ascii_case(alias)).find_map(|(i, _)| {
        let name = if before(i)?.eq_ignore_ascii_case("as") { before(i - 1)? } else { before(i)? };
        relation(catalog, name)
    });
    found.map_or_else(|| alias.to_owned(), |r| r.name.name.clone())
}

/// The older form, one row a table. The only one for writes, and for servers that do not know the tree.
pub fn read_table(columns: &[String], rows: &[Row], catalog: &Catalog, sql: &str) -> QueryPlan {
    let mut steps: Vec<PlanStep> = Vec::new();
    for row in rows {
        let at = |name: &str| {
            let i = columns.iter().position(|c| c.eq_ignore_ascii_case(name))?;
            row.get(i)?.as_deref()
        };
        let Some(table) = at("table").filter(|t| !t.starts_with('<')).map(|t| real_name(t, catalog, sql)) else {
            continue;
        };
        let mut is_write = false;
        if let Some(write @ ("UPDATE" | "DELETE" | "INSERT" | "REPLACE")) = at("select_type") {
            is_write = true;
            let name = format!("{}{}", &write[..1], write[1..].to_lowercase());
            steps.push(PlanStep { name, target: table.clone(), ..Default::default() });
        }
        let Some(rows_read) = at("rows").and_then(|r| r.parse::<f64>().ok()) else { continue };
        let kept = at("filtered").and_then(|f| f.parse::<f64>().ok()).unwrap_or(100.0);
        // For a write it always says that all rows are kept, even with a condition.
        let unknown = is_write && at("Extra").is_some_and(|e| e.contains("Using where"));
        let whole_table = matches!(at("type"), Some("ALL" | "index"));
        let (name, target) = match at("key").filter(|_| at("type") != Some("ALL")) {
            Some(index) => index_step(index, &table, whole_table),
            None => ("Full scan", table.clone()),
        };
        let depth = u32::from(steps.first().is_some_and(|s| s.table.is_none()));
        steps.push(PlanStep {
            depth,
            name: name.into(),
            target,
            table: Some(table),
            whole_table,
            expected_rows: Some((rows_read * kept / 100.0).round()).filter(|_| !unknown),
            rows_read: Some(rows_read),
            ..Default::default()
        });
    }
    let line = |cells: Vec<&str>| cells.join("\t");
    let header = line(columns.iter().map(String::as_str).collect());
    let body = rows.iter().map(|row| line(row.iter().map(|c| c.as_deref().unwrap_or("NULL")).collect()));
    let source = std::iter::once(header).chain(body).collect::<Vec<_>>().join("\n");
    QueryPlan { steps, measured: false, elapsed_ms: None, source }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TREE: &str = "-> Limit: 5 row(s)  (cost=315 rows=5) (actual time=0.4..0.5 rows=5 loops=1)
    -> Nested loop inner join  (cost=315 rows=1500) (actual time=0.4..0.5 rows=5 loops=1)
        -> Sort: o.total  (cost=152 rows=1500) (actual time=0.3..0.4 rows=5 loops=1)
            -> Filter: ((o.total > 900.00) and (o.note like '%(cost=
1%'))  (cost=152 rows=500) (actual time=0.1..0.3 rows=195 loops=1)
                -> Table scan on o  (cost=152 rows=1500) (actual time=0.02..0.2 rows=1500 loops=1)
        -> Single-row covering index lookup on c using PRIMARY (id=o.customer_id)  (cost=0.2 rows=1) (actual time=82e-6..0.01 rows=1 loops=5)
";

    #[test]
    fn reads_a_tree() {
        let plan = read_tree(TREE, &Catalog::default(), "select 1", true);
        let names: Vec<_> = plan.steps.iter().map(|s| (s.depth, s.name.as_str(), s.target.as_str())).collect();
        let expected = [
            (0, "Limit", "5"),
            (1, "Join", "nested loop inner"),
            (2, "Sort", "by o.total"),
            (3, "Full scan", "o"),
            (2, "Index", "PRIMARY on c"),
        ];
        assert_eq!(names, expected);
        let scan = &plan.steps[3];
        assert_eq!((scan.rows, scan.rows_read, scan.expected_rows), (Some(195.0), Some(1500.0), Some(500.0)));
        assert_eq!((scan.own_ms, plan.elapsed_ms), (Some(0.3), Some(0.5)));
        let lookup = &plan.steps[4];
        assert_eq!((lookup.rows, lookup.loops), (Some(5.0), Some(5.0)));
        assert_eq!(lookup.condition.as_deref(), Some("id=o.customer_id"));
    }

    #[test]
    fn counts_pairs_compared_by_a_join() {
        let tree = "-> Filter: (a.x > b.x)  (cost=9 rows=900) (actual time=0.3..249 rows=310 loops=1)
    -> Inner hash join (no condition)  (cost=9 rows=900) (actual time=0.3..110 rows=2.25e+6 loops=1)
        -> Table scan on b  (cost=0.1 rows=1500) (actual time=0.01..0.2 rows=1500 loops=1)
        -> Hash
            -> Table scan on a  (cost=152 rows=1500) (actual time=0.02..0.2 rows=1500 loops=1)";
        let plan = read_tree(tree, &Catalog::default(), "", true);
        assert_eq!(plan.steps.len(), 3);
        let join = &plan.steps[0];
        assert_eq!((join.target.as_str(), join.rows, join.rows_read), ("inner hash", Some(310.0), Some(2.25e6)));
        assert_eq!(join.filter.as_deref(), Some("a.x > b.x"));
    }

    #[test]
    fn reads_what_was_never_needed() {
        let tree = "-> Nested loop inner join  (cost=1 rows=1) (actual time=0.1..0.1 rows=0 loops=1)
    -> Table scan on a  (cost=1 rows=9) (actual time=0.1..0.1 rows=0 loops=1)
    -> Index range scan on b using b_at over (id < 20)  (cost=1 rows=1) (never executed)";
        let plan = read_tree(tree, &Catalog::default(), "", true);
        assert_eq!(plan.steps[2].rows, Some(0.0));
        assert_eq!(plan.steps[2].condition.as_deref(), Some("id < 20"));
    }

    #[test]
    fn reads_the_older_table() {
        let columns = ["id", "select_type", "table", "type", "key", "rows", "filtered"].map(str::to_owned);
        let row = ["1", "DELETE", "orders", "ALL", "", "1500", "33.33"].map(|c| Some(c.to_owned()));
        let plan = read_table(&columns, &[row.to_vec()], &Catalog::default(), "");
        assert_eq!((plan.steps[0].name.as_str(), plan.steps[0].depth), ("Delete", 0));
        assert_eq!((plan.steps[1].name.as_str(), plan.steps[1].depth), ("Full scan", 1));
        assert_eq!((plan.steps[1].rows_read, plan.steps[1].expected_rows), (Some(1500.0), Some(500.0)));
        assert!(!plan.measured);

        let columns = ["select_type", "table", "type", "key", "rows", "filtered", "Extra"].map(str::to_owned);
        let row = ["UPDATE", "orders", "index", "PRIMARY", "1500", "100.00", "Using where"].map(|c| Some(c.to_owned()));
        let plan = read_table(&columns, &[row.to_vec()], &Catalog::default(), "");
        let scan = &plan.steps[1];
        assert_eq!((scan.name.as_str(), scan.target.as_str(), scan.whole_table), ("Full scan", "orders", true));
        assert_eq!((scan.rows_read, scan.expected_rows), (Some(1500.0), None));
    }
}

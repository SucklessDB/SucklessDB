//! Copying rows between two databases of the same kind, together with the rows they point to.

use std::collections::{HashMap, HashSet};

use super::{browse, changes, Connection};
use crate::{
    error::{AppError, AppResult},
    shared_types::{
        catalog::{Catalog, ForeignKey, ObjectName, Relation},
        change::{CopyRequest, CopyRows, CopyStep, CopySummary, OnExisting},
        connection::DatabaseType,
        rows::{Cell, Row, RowSelection},
    },
};

/// Everything is compared in memory, and beyond this a dump is the better tool.
const MAX_ROWS: usize = 10_000;
/// Keys in one `in (…)` list.
const BATCH: usize = 500;

pub struct Side<'a> {
    pub conn: &'a mut Connection,
    pub catalog: &'a Catalog,
}

pub struct CopyPlan {
    pub summary: CopySummary,
    pub statements: Vec<String>,
}

/// Compares both sides and works out what to write. Changes nothing.
pub async fn plan(source: Side<'_>, target: Side<'_>, request: &CopyRequest) -> AppResult<CopyPlan> {
    let dialect = source.conn.dialect();
    if dialect != target.conn.dialect() {
        return Err(AppError::invalid("Rows can only be copied between databases of the same kind"));
    }
    let (name, sql) = match &request.rows {
        CopyRows::Matching { selection } => {
            (&selection.relation, browse::select(source.catalog.relation(&selection.relation)?, selection, dialect)?)
        }
        CopyRows::Keys { relation, keys } => {
            let table = source.catalog.relation(relation)?;
            let key = &table.row_key;
            (relation, select_by(table, key, keys.iter().map(|k| k.iter().cloned().map(Some).collect()), dialect)?)
        }
    };
    let mut planner = Planner { source, target, request, dialect, groups: Vec::new(), missing: 0 };
    let rows = planner.source.conn.fetch(&format!("{sql} limit {}", MAX_ROWS + 1)).await?;
    if rows.len() > MAX_ROWS {
        return Err(AppError::invalid(format!("Only {MAX_ROWS} rows can be copied at once. Filter the table first.")));
    }
    planner.add(name.clone(), rows).await?;
    Ok(planner.finish())
}

pub async fn run(conn: &mut Connection, plan: &CopyPlan) -> AppResult<()> {
    if plan.summary.missing_links > 0 {
        return Err(AppError::invalid("Some linked rows are missing in the target"));
    }
    conn.transaction(&plan.statements, |_, _| Ok(())).await
}

/// Rows of one table, compared with the target.
struct Group {
    relation: Relation,
    requested: bool,
    added: Vec<Row>,
    different: Vec<Row>,
    identical: u32,
}

struct Planner<'a> {
    source: Side<'a>,
    target: Side<'a>,
    request: &'a CopyRequest,
    dialect: DatabaseType,
    groups: Vec<Group>,
    missing: u32,
}

impl Planner<'_> {
    async fn add(&mut self, name: ObjectName, rows: Vec<Row>) -> AppResult<()> {
        // Walks the links with a list instead of recursion, which async functions make awkward.
        let mut queue = vec![(name, rows, true)];
        let mut seen: HashSet<(ObjectName, Vec<Cell>)> = HashSet::new();
        while let Some((name, mut rows, requested)) = queue.pop() {
            let relation = self.matching_relation(&name)?;
            rows.retain(|row| seen.insert((name.clone(), pick(&relation, row, &relation.row_key))));
            let group = self.compare(relation, rows, requested).await?;
            let overwrite = requested && self.request.on_existing == OnExisting::Overwrite;
            let written: Vec<&Row> = group.added.iter().chain(group.different.iter().filter(|_| overwrite)).collect();

            for key in &group.relation.foreign_keys {
                let missing = self.missing_links(&group.relation, key, &written).await?;
                let missing: Vec<_> = missing
                    .into_iter()
                    .filter(|value| !self.is_planned(key, value) && !provides(&group, key, value))
                    .collect();
                if missing.is_empty() {
                    continue;
                }
                if !self.request.include_linked {
                    self.missing += missing.len() as u32;
                    continue;
                }
                let target = self.source.catalog.relation(&key.target)?;
                let linked = self.fetch_by(true, target, &key.target_columns, missing).await?;
                queue.push((key.target.clone(), linked, false));
            }
            self.merge(group);
        }
        Ok(())
    }

    /// Rows are copied column by column, so both tables have to look the same.
    fn matching_relation(&self, name: &ObjectName) -> AppResult<Relation> {
        let source = self.source.catalog.relation(name)?;
        let shape = |r: &Relation| r.columns.iter().map(|c| (c.name.clone(), c.type_name.clone())).collect::<Vec<_>>();
        let other =
            self.target.catalog.relations.iter().find(|r| r.name.name == name.name && shape(r) == shape(source));
        let target =
            other.ok_or_else(|| AppError::invalid(format!("The target has no {} with the same columns", name.name)))?;
        if target.row_key.is_empty() || target.row_key != source.row_key {
            return Err(AppError::invalid(format!("{} needs the same primary key on both sides", name.name)));
        }
        Ok(source.clone())
    }

    async fn compare(&mut self, relation: Relation, rows: Vec<Row>, requested: bool) -> AppResult<Group> {
        let keys = rows.iter().map(|row| pick(&relation, row, &relation.row_key)).collect();
        let found = self.fetch_by(false, &relation, &relation.row_key, keys).await?;
        let found: HashMap<_, _> =
            found.into_iter().map(|row| (pick(&relation, &row, &relation.row_key), row)).collect();

        let mut group = Group { requested, added: vec![], different: vec![], identical: 0, relation };
        for row in rows {
            match found.get(&pick(&group.relation, &row, &group.relation.row_key)) {
                None => group.added.push(row),
                Some(existing) if *existing == row => group.identical += 1,
                Some(_) => group.different.push(row),
            }
        }
        Ok(group)
    }

    /// Values of a foreign key that point nowhere in the target.
    async fn missing_links(
        &mut self,
        relation: &Relation,
        key: &ForeignKey,
        rows: &[&Row],
    ) -> AppResult<Vec<Vec<Cell>>> {
        let wanted: HashSet<Vec<Cell>> = rows
            .iter()
            .map(|row| pick(relation, row, &key.columns))
            .filter(|v| v.iter().all(Option::is_some))
            .collect();
        if wanted.is_empty() {
            return Ok(Vec::new());
        }
        let target = self.source.catalog.relation(&key.target)?;
        let found = self.fetch_by(false, target, &key.target_columns, wanted.iter().cloned().collect()).await?;
        let found: HashSet<_> = found.iter().map(|row| pick(target, row, &key.target_columns)).collect();
        Ok(wanted.into_iter().filter(|value| !found.contains(value)).collect())
    }

    fn is_planned(&self, key: &ForeignKey, value: &[Cell]) -> bool {
        self.groups.iter().any(|g| provides(g, key, value))
    }

    async fn fetch_by(
        &mut self,
        from_source: bool,
        relation: &Relation,
        columns: &[String],
        values: Vec<Vec<Cell>>,
    ) -> AppResult<Vec<Row>> {
        let mut relation = relation.clone();
        if !from_source {
            // The same table can live in another schema, and in MySQL always does.
            let same = |r: &&Relation| r.name.name == relation.name.name;
            let found = self.target.catalog.relations.iter().find(same);
            let name = found.map(|r| r.name.clone());
            relation.name =
                name.ok_or_else(|| AppError::invalid(format!("The target has no {}", relation.name.name)))?;
        }
        let mut rows = Vec::new();
        for batch in values.chunks(BATCH) {
            let sql = select_by(&relation, columns, batch.iter().cloned(), self.dialect)?;
            let side = if from_source { &mut self.source } else { &mut self.target };
            rows.extend(side.conn.fetch(&sql).await?);
        }
        Ok(rows)
    }

    fn merge(&mut self, group: Group) {
        match self.groups.iter_mut().find(|g| g.relation.name == group.relation.name) {
            // The same table can be reached over several links.
            Some(known) => {
                known.added.extend(group.added);
                known.different.extend(group.different);
                known.identical += group.identical;
            }
            None => self.groups.push(group),
        }
    }

    fn finish(mut self) -> CopyPlan {
        self.groups = parents_first(std::mem::take(&mut self.groups));
        let overwrite = self.request.on_existing == OnExisting::Overwrite;
        let mut statements = Vec::new();
        let mut steps = Vec::new();
        let mut writes = 0;
        for group in &self.groups {
            let same = |r: &&Relation| r.name.name == group.relation.name.name;
            let Some(target) = self.target.catalog.relations.iter().find(same) else { continue };
            let table = self.dialect.object(&target.name);
            statements.extend(group.added.iter().map(|row| insert(&table, target, row, self.dialect)));
            writes += group.added.len();
            if overwrite && group.requested {
                statements.extend(group.different.iter().filter_map(|row| update(&table, target, row, self.dialect)));
                writes += group.different.len();
            }
            steps.push(CopyStep {
                relation: group.relation.name.clone(),
                requested: group.requested,
                added: group.added.len() as u32,
                different: group.different.len() as u32,
                identical: group.identical,
            });
        }
        let summary = CopySummary { steps, writes: writes as u32, missing_links: self.missing };
        CopyPlan { summary, statements }
    }
}

/// True when the group itself brings the row a key points to.
fn provides(group: &Group, key: &ForeignKey, value: &[Cell]) -> bool {
    group.relation.name == key.target
        && group.added.iter().any(|row| pick(&group.relation, row, &key.target_columns) == value)
}

/// Orders tables so a row is written after the ones it points to.
fn parents_first(mut groups: Vec<Group>) -> Vec<Group> {
    let mut ordered: Vec<Group> = Vec::new();
    while !groups.is_empty() {
        let waits = |g: &Group| {
            let points_to = |other: &Group| g.relation.foreign_keys.iter().any(|k| k.target == other.relation.name);
            groups.iter().any(|other| other.relation.name != g.relation.name && points_to(other))
        };
        // Tables that point at each other have no right order; the server will say so.
        let next = groups.iter().position(|g| !waits(g)).unwrap_or(0);
        ordered.push(groups.remove(next));
    }
    ordered
}

fn pick(relation: &Relation, row: &Row, columns: &[String]) -> Vec<Cell> {
    let at = |name: &String| relation.columns.iter().position(|c| &c.name == name);
    columns.iter().map(|name| at(name).and_then(|i| row[i].clone())).collect()
}

fn select_by(
    relation: &Relation,
    columns: &[String],
    values: impl Iterator<Item = Vec<Cell>>,
    dialect: DatabaseType,
) -> AppResult<String> {
    if columns.is_empty() {
        return Err(AppError::invalid(format!("{} has no primary key", relation.name.name)));
    }
    let everything = RowSelection { relation: relation.name.clone(), filter: String::new(), sort: None };
    let all = browse::select(relation, &everything, dialect)?;
    let (head, order) = all.split_once(" order by ").unwrap_or((&all, ""));
    let tuple =
        |cells: Vec<Cell>| format!("({})", cells.iter().map(|c| dialect.cell(c)).collect::<Vec<_>>().join(", "));
    let list: Vec<_> = values.map(tuple).collect();
    let condition = if list.is_empty() {
        "1 = 0".to_owned()
    } else {
        format!("({}) in ({})", dialect.quote_list(columns), list.join(", "))
    };
    let order = if order.is_empty() { String::new() } else { format!(" order by {order}") };
    Ok(format!("{head} where {condition}{order}"))
}

/// Computed columns are left to the target; identity values are kept, as other rows refer to them.
fn insert(table: &str, relation: &Relation, row: &Row, dialect: DatabaseType) -> String {
    let writable = relation.columns.iter().zip(row).filter(|(c, _)| !is_computed(&c.carry));
    let (names, values): (Vec<_>, Vec<_>) = writable.map(|(c, v)| (&c.name, dialect.cell(v))).unzip();
    let always = relation.columns.iter().any(|c| c.carry.contains("always as identity"));
    let overriding = if always { " overriding system value" } else { "" };
    format!("insert into {table} ({}){overriding} values ({})", dialect.quote_list(&names), values.join(", "))
}

fn update(table: &str, relation: &Relation, row: &Row, dialect: DatabaseType) -> Option<String> {
    let key: Vec<String> = pick(relation, row, &relation.row_key).into_iter().flatten().collect();
    let condition = changes::key_condition(relation, &key, dialect).ok()?.join(" and ");
    let set: Vec<_> = relation
        .columns
        .iter()
        .zip(row)
        .filter(|(c, _)| !relation.row_key.contains(&c.name) && !is_computed(&c.carry) && !c.carry.contains("identity"))
        .map(|(c, v)| format!("{} = {}", dialect.quote(&c.name), dialect.cell(v)))
        .collect();
    (!set.is_empty()).then(|| format!("update {table} set {} where {condition}", set.join(", ")))
}

fn is_computed(carry: &str) -> bool {
    carry.contains("generated always as (")
}

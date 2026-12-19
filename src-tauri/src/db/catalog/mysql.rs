use super::{by_object, flag, foreign_key, index, row_key, text};
use crate::{
    db::Connection,
    error::{AppError, AppResult},
    shared_types::{catalog::*, connection::DatabaseType::MySQL, rows::Row},
};

pub const VERSION: &str =
    "select if(version() like '%MariaDB%', concat('MariaDB ', substring_index(version(), '-', 1)), \
     concat('MySQL ', substring_index(version(), '-', 1)))";

pub const DATABASES: &str = "select schema_name from information_schema.schemata \
    where schema_name not in ('information_schema', 'mysql', 'performance_schema', 'sys') order by schema_name";

pub async fn load(conn: &mut Connection, database: &str) -> AppResult<Catalog> {
    let here = MySQL.literal(database);

    let relations = conn
        .fetch(&format!(
            "select table_schema, table_name, table_type, table_rows from information_schema.tables \
             where table_schema = {here} order by table_name"
        ))
        .await?;

    let columns = conn
        .fetch(&format!(
            "select table_schema, table_name, column_name, column_type, data_type, is_nullable, column_default, extra, \
                    column_comment, collation_name, generation_expression \
             from information_schema.columns where table_schema = {here} order by table_name, ordinal_position"
        ))
        .await?;
    let mut columns = by_object(columns, column)?;

    // `column_name` is null for functional parts. Their text is only in newer versions, so it is not asked for.
    let indexes = conn
        .fetch(&format!(
            "select table_schema, table_name, index_name, \
                    concat('[', group_concat(json_quote(coalesce(column_name, '(expression)')) \
                                             order by seq_in_index), ']'), \
                    max(non_unique) = 0, index_name = 'PRIMARY' \
             from information_schema.statistics where table_schema = {here} \
             group by table_schema, table_name, index_name order by index_name <> 'PRIMARY', index_name"
        ))
        .await?;
    let mut indexes = by_object(indexes, index)?;

    let foreign_keys = conn
        .fetch(&format!(
            "select k.table_schema, k.table_name, k.constraint_name, \
                    concat('[', group_concat(json_quote(k.column_name) order by k.ordinal_position), ']'), \
                    k.referenced_table_schema, k.referenced_table_name, \
                    concat('[', group_concat(json_quote(k.referenced_column_name) order by k.ordinal_position), ']'), \
                    max(r.delete_rule) \
             from information_schema.key_column_usage k \
             join information_schema.referential_constraints r \
               on r.constraint_schema = k.constraint_schema and r.constraint_name = k.constraint_name \
              and r.table_name = k.table_name \
             where k.table_schema = {here} and k.referenced_table_name is not null \
             group by k.table_schema, k.table_name, k.constraint_name, k.referenced_table_schema, \
                      k.referenced_table_name \
             order by k.constraint_name"
        ))
        .await?;
    let mut foreign_keys = by_object(foreign_keys, foreign_key)?;

    let routines = conn
        .fetch(&format!(
            "select r.routine_schema, r.routine_name, r.routine_type, \
                    (select group_concat(p.dtd_identifier order by p.ordinal_position separator ', ') \
                       from information_schema.parameters p \
                      where p.specific_schema = r.routine_schema and p.specific_name = r.specific_name \
                        and p.ordinal_position > 0), \
                    r.dtd_identifier \
             from information_schema.routines r where r.routine_schema = {here} order by r.routine_name"
        ))
        .await?;

    let triggers = conn
        .fetch(&format!(
            "select event_object_schema, event_object_table, trigger_name from information_schema.triggers \
             where trigger_schema = {here} order by trigger_name"
        ))
        .await?;

    let relation = |mut row: Row| {
        let name = ObjectName::new(text(&mut row, 0), text(&mut row, 1));
        let is_view = text(&mut row, 2).contains("VIEW");
        let mut relation = Relation {
            kind: if is_view { RelationKind::View } else { RelationKind::Table },
            estimated_rows: text(&mut row, 3).parse().ok(),
            columns: columns.remove(&name).unwrap_or_default(),
            indexes: indexes.remove(&name).unwrap_or_default(),
            foreign_keys: foreign_keys.remove(&name).unwrap_or_default(),
            row_key: Vec::new(),
            name,
        };
        relation.row_key = row_key(&relation);
        relation
    };

    Ok(Catalog {
        default_schema: database.to_owned(),
        relations: relations.into_iter().map(relation).collect(),
        routines: routines.into_iter().map(routine).collect(),
        triggers: triggers.into_iter().map(trigger).collect(),
    })
}

fn column(row: &mut Row) -> AppResult<Column> {
    let type_name = text(row, 3);
    let data_type = text(row, 4);
    let extra = text(row, 7).to_lowercase();
    let comment = text(row, 8);
    let collation = text(row, 9);
    let expression = text(row, 10);
    let kind = match data_type.as_str() {
        "tinyint" | "smallint" | "mediumint" | "int" | "bigint" | "decimal" | "float" | "double" | "year" => {
            ValueKind::Number
        }
        "date" | "datetime" | "timestamp" | "time" => ValueKind::Temporal,
        "json" => ValueKind::Json,
        "binary" | "varbinary" | "tinyblob" | "blob" | "mediumblob" | "longblob" | "bit" => ValueKind::Binary,
        "geometry" | "point" | "linestring" | "polygon" | "multipoint" | "multilinestring" | "multipolygon"
        | "geomcollection" | "geometrycollection" => ValueKind::Binary,
        _ => ValueKind::Text,
    };

    let mut carry = Vec::new();
    if !collation.is_empty() {
        carry.push(format!("collate {collation}"));
    }
    if !expression.is_empty() {
        let storage = if extra.contains("stored") { "stored" } else { "virtual" };
        carry.push(format!("generated always as ({expression}) {storage}"));
    }
    if extra.contains("auto_increment") {
        carry.push("auto_increment".into());
    }
    if let Some((_, on_update)) = extra.split_once("on update ") {
        carry.push(format!("on update {on_update}"));
    }
    if !comment.is_empty() {
        carry.push(format!("comment {}", MySQL.literal(&comment)));
    }

    Ok(Column {
        computed: !expression.is_empty(),
        identity_always: false,
        name: text(row, 2),
        kind,
        nullable: flag(row, 5),
        default: row[6].take().map(|raw| default_expression(raw, kind, extra.contains("default_generated"))),
        generated: extra.contains("auto_increment") || !expression.is_empty(),
        carry: carry.join(" "),
        options: if data_type == "enum" { enum_options(&type_name) } else { Vec::new() },
        type_name,
    })
}

/// The server stores a default without saying how to write it: text comes back without quotes.
fn default_expression(raw: String, kind: ValueKind, is_expression: bool) -> String {
    if raw.to_lowercase().starts_with("current_timestamp") || kind == ValueKind::Number && !is_expression {
        raw
    } else if is_expression {
        format!("({raw})")
    } else {
        MySQL.literal(&raw)
    }
}

/// `enum('a','it''s')` into its labels.
fn enum_options(type_name: &str) -> Vec<String> {
    let Some(inner) = type_name.strip_prefix("enum('").and_then(|t| t.strip_suffix("')")) else { return Vec::new() };
    inner.split("','").map(|label| label.replace("''", "'")).collect()
}

fn routine(mut row: Row) -> Routine {
    Routine {
        name: ObjectName::new(text(&mut row, 0), text(&mut row, 1)),
        kind: if text(&mut row, 2) == "PROCEDURE" { RoutineKind::Procedure } else { RoutineKind::Function },
        arguments: text(&mut row, 3),
        returns: row[4].take().filter(|r| !r.is_empty()),
    }
}

fn trigger(mut row: Row) -> Trigger {
    Trigger { table: ObjectName::new(text(&mut row, 0), text(&mut row, 1)), name: text(&mut row, 2), function: None }
}

pub async fn definition(conn: &mut Connection, object: &ObjectRef) -> AppResult<String> {
    // The statement sits in a different column of each answer.
    let (sql, at) = match object {
        ObjectRef::Table { name } => (format!("show create table {}", MySQL.object(name)), 1),
        ObjectRef::View { name, .. } => (format!("show create view {}", MySQL.object(name)), 1),
        ObjectRef::Routine { name, routine: RoutineKind::Function, .. } => {
            (format!("show create function {}", MySQL.object(name)), 2)
        }
        ObjectRef::Routine { name, routine: RoutineKind::Procedure, .. } => {
            (format!("show create procedure {}", MySQL.object(name)), 2)
        }
        ObjectRef::Trigger { name, table } => {
            (format!("show create trigger {}.{}", MySQL.quote(&table.schema), MySQL.quote(name)), 2)
        }
    };
    let mut rows = conn.fetch(&sql).await?;
    let found = rows.first_mut().and_then(|row| row.get_mut(at)).and_then(Option::take);
    found
        .map(|sql| format!("{sql};"))
        .ok_or_else(|| AppError::invalid("Your user is not allowed to see this definition"))
}

#[cfg(test)]
mod tests {
    use super::enum_options;

    #[test]
    fn reads_enum_labels() {
        assert_eq!(enum_options("enum('new','it''s','a,b')"), ["new", "it's", "a,b"]);
        assert!(enum_options("int").is_empty());
    }
}

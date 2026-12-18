//! Statements that change the structure of a database.

use crate::{
    error::{AppError, AppResult},
    shared_types::{
        catalog::{Catalog, Column, ObjectName, ObjectRef, Relation, RoutineKind},
        change::{ColumnSpec, ForeignKeySpec, SchemaChange},
        connection::DatabaseType::{self, MySQL, PostgreSQL},
    },
};

const ON_DELETE: [&str; 5] = ["no action", "restrict", "cascade", "set null", "set default"];

pub fn statements(change: &SchemaChange, catalog: &Catalog, dialect: DatabaseType) -> AppResult<Vec<String>> {
    let alter = |table: &ObjectName| format!("alter table {}", dialect.object(table));
    let one = |sql: String| Ok(vec![sql]);
    match change {
        SchemaChange::CreateTable { name, columns, primary_key, foreign_keys } => {
            if columns.is_empty() {
                return Err(AppError::invalid("Add at least one column"));
            }
            let mut lines = columns.iter().map(|c| column_sql(c, "", dialect)).collect::<AppResult<Vec<_>>>()?;
            if !primary_key.is_empty() {
                lines.push(format!("primary key ({})", dialect.quote_list(primary_key)));
            }
            for key in foreign_keys {
                lines.push(foreign_key_sql(key, dialect)?);
            }
            named(&name.name, "The table")?;
            one(table_sql(name, &lines, dialect))
        }
        SchemaChange::RenameTable { table, to } => {
            named(to, "The table")?;
            one(format!("{} rename to {}", alter(table), dialect.quote(to)))
        }
        SchemaChange::AddColumn { table, column } => {
            one(format!("{} add column {}", alter(table), column_sql(column, "", dialect)?))
        }
        SchemaChange::AlterColumn { table, name, column } => {
            let relation = catalog.relation(table)?;
            let current = relation
                .column(name)
                .ok_or_else(|| AppError::invalid(format!("Column \"{name}\" no longer exists")))?;
            alter_column(&alter(table), current, column, dialect)
        }
        SchemaChange::DropColumn { table, name } => {
            one(format!("{} drop column {}", alter(table), dialect.quote(name)))
        }
        SchemaChange::CreateIndex { table, name, columns, unique } => {
            named(name, "The index")?;
            if columns.is_empty() {
                return Err(AppError::invalid("Choose at least one column"));
            }
            one(index_sql(table, name, &dialect.quote_list(columns), *unique, dialect))
        }
        SchemaChange::DropIndex { table, name } => one(drop_index(catalog.relation(table)?, name, dialect)),
        SchemaChange::AddForeignKey { table, key } => {
            one(format!("{} add {}", alter(table), foreign_key_sql(key, dialect)?))
        }
        SchemaChange::DropForeignKey { table, name } => {
            let what = if dialect == MySQL { "foreign key" } else { "constraint" };
            one(format!("{} drop {what} {}", alter(table), dialect.quote(name)))
        }
        SchemaChange::DropObject { object } => one(drop_object(object, dialect)),
        SchemaChange::SaveObject { replaces, sql } => {
            let sql = sql.trim().to_owned();
            if sql.is_empty() {
                return Err(AppError::invalid("There is nothing to save"));
            }
            Ok(match replaces {
                Some(object) if !replaces_itself(&sql) => vec![drop_object(object, dialect), sql],
                _ => vec![sql],
            })
        }
    }
}

/// `create or replace` needs no drop first.
fn replaces_itself(sql: &str) -> bool {
    let start: Vec<_> = sql.split_whitespace().take(3).map(str::to_lowercase).collect();
    start == ["create", "or", "replace"]
}

/// PostgreSQL has no `show create table`, so it is put together from the catalog.
pub fn create_table(relation: &Relation, dialect: DatabaseType) -> String {
    let existing = |c: &Column| {
        let default = c.default.as_ref().map(|d| format!(" default {d}")).unwrap_or_default();
        let null = if c.nullable { "" } else { " not null" };
        let carry = if c.carry.is_empty() { String::new() } else { format!(" {}", c.carry) };
        format!("{} {}{null}{default}{carry}", dialect.quote(&c.name), c.type_name)
    };
    let mut lines: Vec<_> = relation.columns.iter().map(existing).collect();
    if let Some(primary) = relation.indexes.iter().find(|i| i.primary) {
        lines.push(format!("primary key ({})", dialect.quote_list(&primary.columns)));
    }
    for key in &relation.foreign_keys {
        lines.push(format!(
            "constraint {} foreign key ({}) references {} ({}) on delete {}",
            dialect.quote(&key.name),
            dialect.quote_list(&key.columns),
            dialect.object(&key.target),
            dialect.quote_list(&key.target_columns),
            key.on_delete
        ));
    }
    let mut sql = table_sql(&relation.name, &lines, dialect) + ";";
    for index in relation.indexes.iter().filter(|i| !i.primary) {
        let is_column = |part: &String| relation.column(part).is_some();
        let parts: Vec<_> =
            index.columns.iter().map(|p| if is_column(p) { dialect.quote(p) } else { format!("({p})") }).collect();
        sql += &format!("\n{};", index_sql(&relation.name, &index.name, &parts.join(", "), index.unique, dialect));
    }
    sql
}

fn table_sql(name: &ObjectName, lines: &[String], dialect: DatabaseType) -> String {
    format!("create table {} (\n  {}\n)", dialect.object(name), lines.join(",\n  "))
}

fn index_sql(table: &ObjectName, name: &str, parts: &str, unique: bool, dialect: DatabaseType) -> String {
    let unique = if unique { "unique " } else { "" };
    format!("create {unique}index {} on {} ({parts})", dialect.quote(name), dialect.object(table))
}

fn column_sql(column: &ColumnSpec, carry: &str, dialect: DatabaseType) -> AppResult<String> {
    named(&column.name, "Every column")?;
    let type_name = column.type_name.trim();
    if type_name.is_empty() {
        return Err(AppError::invalid(format!("Choose a type for {}", column.name)));
    }
    let null = if column.nullable { "" } else { " not null" };
    let default = expression(&column.default).map(|d| format!(" default {d}")).unwrap_or_default();
    let carry = if carry.is_empty() { String::new() } else { format!(" {carry}") };
    Ok(format!("{} {type_name}{null}{default}{carry}", dialect.quote(&column.name)))
}

fn alter_column(alter: &str, old: &Column, new: &ColumnSpec, dialect: DatabaseType) -> AppResult<Vec<String>> {
    named(&new.name, "The column")?;
    let (from, to) = (dialect.quote(&old.name), dialect.quote(&new.name));
    let new_type = new.type_name.trim();
    let type_changed = !new_type.eq_ignore_ascii_case(&old.type_name);
    let null_changed = new.nullable != old.nullable;
    let default = expression(&new.default);
    let default_changed = default != expression(&old.default);

    let mut sql = Vec::new();
    if dialect == MySQL && (type_changed || null_changed) {
        // `change` replaces the whole definition, so everything not mentioned would be lost.
        return Ok(vec![format!("{alter} change column {from} {}", column_sql(new, &old.carry, dialect)?)]);
    }
    if new.name != old.name {
        sql.push(format!("{alter} rename column {from} to {to}"));
    }
    if type_changed {
        if new_type.is_empty() {
            return Err(AppError::invalid("Choose a type"));
        }
        sql.push(format!("{alter} alter column {to} type {new_type} using {to}::{new_type}"));
    }
    if null_changed {
        sql.push(format!("{alter} alter column {to} {} not null", if new.nullable { "drop" } else { "set" }));
    }
    if default_changed {
        sql.push(match default {
            Some(default) => format!("{alter} alter column {to} set default {default}"),
            None => format!("{alter} alter column {to} drop default"),
        });
    }
    Ok(sql)
}

fn foreign_key_sql(key: &ForeignKeySpec, dialect: DatabaseType) -> AppResult<String> {
    if key.columns.is_empty() || key.columns.len() != key.target_columns.len() {
        return Err(AppError::invalid("Choose the columns this key connects"));
    }
    if !ON_DELETE.contains(&key.on_delete.as_str()) {
        return Err(AppError::invalid(format!("Unknown action \"{}\"", key.on_delete)));
    }
    let name = if key.name.is_empty() { String::new() } else { format!("constraint {} ", dialect.quote(&key.name)) };
    Ok(format!(
        "{name}foreign key ({}) references {} ({}) on delete {}",
        dialect.quote_list(&key.columns),
        dialect.object(&key.target),
        dialect.quote_list(&key.target_columns),
        key.on_delete
    ))
}

fn drop_index(relation: &Relation, name: &str, dialect: DatabaseType) -> String {
    let table = dialect.object(&relation.name);
    let primary = relation.indexes.iter().any(|i| i.primary && i.name == name);
    match dialect {
        // The index of a key belongs to its constraint, which can have another name only in theory.
        PostgreSQL if primary => format!("alter table {table} drop constraint {}", dialect.quote(name)),
        PostgreSQL => format!("drop index {}", dialect.object(&ObjectName::new(&relation.name.schema, name))),
        MySQL if primary => format!("alter table {table} drop primary key"),
        MySQL => format!("alter table {table} drop index {}", dialect.quote(name)),
    }
}

fn drop_object(object: &ObjectRef, dialect: DatabaseType) -> String {
    match object {
        ObjectRef::Table { name } => format!("drop table {}", dialect.object(name)),
        ObjectRef::View { name, materialized: true } => format!("drop materialized view {}", dialect.object(name)),
        ObjectRef::View { name, .. } => format!("drop view {}", dialect.object(name)),
        ObjectRef::Routine { name, routine, arguments } => {
            let what = if *routine == RoutineKind::Procedure { "procedure" } else { "function" };
            let arguments = if dialect == PostgreSQL { format!("({arguments})") } else { String::new() };
            format!("drop {what} {}{arguments}", dialect.object(name))
        }
        ObjectRef::Trigger { name, table } => match dialect {
            PostgreSQL => format!("drop trigger {} on {}", dialect.quote(name), dialect.object(table)),
            MySQL => format!("drop trigger {}.{}", dialect.quote(&table.schema), dialect.quote(name)),
        },
    }
}

fn expression(default: &Option<String>) -> Option<&str> {
    default.as_deref().map(str::trim).filter(|d| !d.is_empty())
}

fn named(name: &str, what: &str) -> AppResult<()> {
    if name.trim().is_empty() {
        return Err(AppError::invalid(format!("{what} needs a name")));
    }
    Ok(())
}

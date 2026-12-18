//! Writing rows as CSV or SQL. Works row by row, so the size of a table does not matter.

use std::io::Write;

use super::{ddl, RowSink};
use crate::{
    error::{AppError, AppResult},
    shared_types::{
        catalog::{Relation, ValueKind},
        connection::DatabaseType,
        export::ExportFormat,
        rows::{Cell, ResultColumn, Row},
    },
};

/// Rows in one `insert`. Keeps statements readable and under the server's packet limit.
const ROWS_PER_INSERT: usize = 100;

pub struct Exporter<W: Write + Send> {
    out: W,
    format: ExportFormat,
    dialect: DatabaseType,
    columns: Vec<ResultColumn>,
    limit: usize,
    written: usize,
}

impl<W: Write + Send> Exporter<W> {
    /// `columns` carry the types; `relation` is needed to include `create table`.
    pub fn start(
        mut out: W,
        format: ExportFormat,
        dialect: DatabaseType,
        columns: Vec<ResultColumn>,
        relation: Option<&Relation>,
        limit: Option<u32>,
    ) -> AppResult<Self> {
        match (&format, relation) {
            (ExportFormat::Csv { separator, header: true }, _) => {
                let names = columns.iter().map(|c| csv_field(Some(&c.name), separator));
                write!(out, "{}\r\n", names.collect::<Vec<_>>().join(separator))?;
            }
            (ExportFormat::Sql { table, create_table: true }, Some(relation)) => {
                let mut renamed = relation.clone();
                renamed.name.name.clone_from(table);
                write!(out, "{}\n\n", ddl::create_table(&renamed, dialect))?;
            }
            _ => {}
        }
        Ok(Self { out, format, dialect, columns, limit: limit.map_or(usize::MAX, |n| n as usize), written: 0 })
    }

    pub fn finish(mut self) -> AppResult<(W, usize)> {
        if matches!(self.format, ExportFormat::Sql { .. }) && self.written > 0 {
            self.out.write_all(b";\n")?;
        }
        self.out.flush()?;
        Ok((self.out, self.written))
    }
}

impl<W: Write + Send> RowSink for Exporter<W> {
    fn row(&mut self, row: Row) -> AppResult<()> {
        if self.written == self.limit {
            return Ok(());
        }
        match &self.format {
            ExportFormat::Csv { separator, .. } => {
                let fields = row.iter().map(|cell| csv_field(cell.as_deref(), separator));
                write!(self.out, "{}\r\n", fields.collect::<Vec<_>>().join(separator))?;
            }
            ExportFormat::Sql { table, .. } => {
                if self.written % ROWS_PER_INSERT == 0 {
                    let names: Vec<_> = self.columns.iter().map(|c| &c.name).collect();
                    let end = if self.written == 0 { "" } else { ";\n\n" };
                    let (table, names) = (self.dialect.quote(table), self.dialect.quote_list(&names));
                    writeln!(self.out, "{end}insert into {table} ({names}) values")?;
                } else {
                    self.out.write_all(b",\n")?;
                }
                let values = row.iter().zip(&self.columns).map(|(cell, c)| sql_value(cell, c.kind, self.dialect));
                write!(self.out, "  ({})", values.collect::<Vec<_>>().join(", "))?;
            }
        }
        self.written += 1;
        Ok(())
    }
}

/// NULL is an empty field and an empty text is `""`, so the two stay apart.
fn csv_field(value: Option<&str>, separator: &str) -> String {
    match value {
        None => String::new(),
        Some(v) if v.is_empty() || v.contains(['"', '\r', '\n']) || v.contains(separator) => {
            format!("\"{}\"", v.replace('"', "\"\""))
        }
        Some(v) => v.to_owned(),
    }
}

fn sql_value(cell: &Cell, kind: ValueKind, dialect: DatabaseType) -> String {
    let Some(value) = cell else { return "null".into() };
    let is_plain_number = kind == ValueKind::Number && value.parse::<f64>().is_ok_and(f64::is_finite);
    let is_mysql_bytes = kind == ValueKind::Binary && dialect == DatabaseType::MySQL;
    if is_plain_number || is_mysql_bytes && value.len() > 2 {
        return value.clone();
    }
    match (kind, value.as_str()) {
        (ValueKind::Binary, "0x") => "''".into(),
        (ValueKind::Boolean, "t") => "true".into(),
        (ValueKind::Boolean, "f") => "false".into(),
        _ => dialect.literal(value),
    }
}

impl From<std::io::Error> for AppError {
    fn from(error: std::io::Error) -> Self {
        Self::storage(format!("Could not write the file: {error}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn export(format: ExportFormat, rows: &[&[Option<&str>]]) -> String {
        let column = |name: &str, kind| ResultColumn { name: name.into(), type_name: String::new(), kind };
        let columns = vec![column("id", ValueKind::Number), column("note", ValueKind::Text)];
        let mut exporter = Exporter::start(Vec::new(), format, DatabaseType::PostgreSQL, columns, None, None).unwrap();
        for row in rows {
            exporter.row(row.iter().map(|c| c.map(str::to_owned)).collect()).unwrap();
        }
        String::from_utf8(exporter.finish().unwrap().0).unwrap()
    }

    #[test]
    fn csv_keeps_null_and_empty_apart() {
        let format = ExportFormat::Csv { separator: ";".into(), header: true };
        let csv = export(format, &[&[Some("1"), None], &[Some("2"), Some("")], &[Some("3"), Some("a;\"b\"")]]);
        assert_eq!(csv, "id;note\r\n1;\r\n2;\"\"\r\n3;\"a;\"\"b\"\"\"\r\n");
    }

    #[test]
    fn sql_groups_rows_into_inserts() {
        let format = ExportFormat::Sql { table: "t".into(), create_table: false };
        let sql = export(format, &[&[Some("1"), Some("O'Neil")], &[Some("NaN"), None]]);
        assert_eq!(sql, "insert into \"t\" (\"id\", \"note\") values\n  (1, 'O''Neil'),\n  ('NaN', null);\n");
    }
}

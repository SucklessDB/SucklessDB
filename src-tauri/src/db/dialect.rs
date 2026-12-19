//! How each server spells names and values.

use crate::shared_types::{
    catalog::{ObjectName, ValueKind},
    connection::DatabaseType,
    rows::Cell,
};

impl DatabaseType {
    pub fn quote(self, name: &str) -> String {
        match self {
            Self::PostgreSQL => format!("\"{}\"", name.replace('"', "\"\"")),
            Self::MySQL => format!("`{}`", name.replace('`', "``")),
        }
    }

    pub fn quote_list<S: AsRef<str>>(self, names: &[S]) -> String {
        names.iter().map(|n| self.quote(n.as_ref())).collect::<Vec<_>>().join(", ")
    }

    pub fn object(self, name: &ObjectName) -> String {
        format!("{}.{}", self.quote(&name.schema), self.quote(&name.name))
    }

    /// A string literal. The server converts it to the type of the column it meets.
    ///
    /// PostgreSQL sessions run with `standard_conforming_strings`, so a backslash is a plain
    /// character. In MySQL that depends on `sql_mode`, which a query may change; a value with
    /// a backslash is written as bytes, which means the same in every mode.
    pub fn literal(self, value: &str) -> String {
        if self == Self::MySQL && value.contains('\\') {
            let bytes: String = value.bytes().map(|b| format!("{b:02x}")).collect();
            return format!("convert(0x{bytes} using utf8mb4)");
        }
        format!("'{}'", value.replace('\'', "''"))
    }

    pub fn cell(self, value: &Cell) -> String {
        value.as_deref().map_or_else(|| "null".to_owned(), |v| self.literal(v))
    }

    /// Like `cell`, for a column of this kind. MySQL's bytes are shown as `0x…`, which in quotes would be text.
    pub fn value(self, value: &Cell, kind: ValueKind) -> String {
        let hex = value.as_deref().and_then(|v| v.strip_prefix("0x"));
        match hex.filter(|_| self == Self::MySQL && kind == ValueKind::Binary) {
            Some("") => "''".to_owned(),
            Some(hex) if hex.bytes().all(|b| b.is_ascii_hexdigit()) => format!("0x{hex}"),
            _ => self.cell(value),
        }
    }

    /// A column as the text the grid shows.
    pub fn as_text(self, column: &str) -> String {
        match self {
            Self::PostgreSQL => format!("{}::text", self.quote(column)),
            Self::MySQL => format!("cast({} as char)", self.quote(column)),
        }
    }

    /// True when both are equal or both are null, comparing the exact text.
    pub fn same_text(self, column: &str, value: &Cell) -> String {
        let (column, value) = (self.as_text(column), self.cell(value));
        match self {
            Self::PostgreSQL => format!("{column} is not distinct from {value}"),
            Self::MySQL => format!("binary {column} <=> binary {value}"),
        }
    }

    /// Case-insensitive search. `!` escapes the wildcards, as a backslash would depend on `sql_mode`.
    pub fn contains(self, column: &str, text: &str) -> String {
        let escaped = text.replace('!', "!!").replace('%', "!%").replace('_', "!_");
        let like = match self {
            Self::PostgreSQL => "ilike",
            Self::MySQL => "like",
        };
        format!("{} {like} {} escape '!'", self.as_text(column), self.literal(&format!("%{escaped}%")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use DatabaseType::{MySQL, PostgreSQL};

    #[test]
    fn quotes_names_that_contain_the_quote() {
        assert_eq!(PostgreSQL.quote(r#"a"b"#), r#""a""b""#);
        assert_eq!(MySQL.quote("a`b"), "`a``b`");
    }

    #[test]
    fn literals_cannot_be_closed_from_inside() {
        assert_eq!(PostgreSQL.literal("O'Neil"), "'O''Neil'");
        assert_eq!(PostgreSQL.literal(r"\' or 1=1"), r"'\'' or 1=1'");
        assert_eq!(MySQL.literal("O'Neil"), "'O''Neil'");
        assert_eq!(MySQL.literal(r"\'"), "convert(0x5c27 using utf8mb4)");
    }

    #[test]
    fn bytes_stay_bytes() {
        let value = |text: &str, kind| MySQL.value(&Some(text.into()), kind);
        assert_eq!(value("0x00ff", ValueKind::Binary), "0x00ff");
        assert_eq!(value("0x", ValueKind::Binary), "''");
        assert_eq!(value("0x00ff", ValueKind::Text), "'0x00ff'");
        assert_eq!(value("0x00 or 1=1", ValueKind::Binary), "'0x00 or 1=1'");
        assert_eq!(PostgreSQL.value(&Some(r"\x00".into()), ValueKind::Binary), r"'\x00'");
    }

    #[test]
    fn search_treats_wildcards_as_text() {
        assert_eq!(PostgreSQL.contains("n", "5%_!"), r#""n"::text ilike '%5!%!_!!%' escape '!'"#);
    }
}

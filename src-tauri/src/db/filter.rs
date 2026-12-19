//! The filter box. `status = paid and total > 50` becomes conditions on columns;
//! anything that does not look like a condition is searched for as text.

use crate::{
    error::{AppError, AppResult},
    shared_types::{
        catalog::{Relation, ValueKind},
        connection::DatabaseType,
    },
};

#[derive(Debug, Clone, PartialEq)]
enum Test {
    Compare(&'static str, String),
    In(Vec<String>),
    IsNull(bool),
    IsTrue(bool),
}

/// A `where` condition, or `None` when the filter is empty.
pub fn to_sql(filter: &str, relation: &Relation, dialect: DatabaseType) -> AppResult<Option<String>> {
    let filter = filter.trim();
    if filter.is_empty() {
        return Ok(None);
    }
    if !looks_like_condition(filter, relation) {
        let columns = relation.columns.iter().filter(|c| c.kind != ValueKind::Binary);
        let any: Vec<_> = columns.map(|c| dialect.contains(&c.name, filter)).collect();
        return Ok(Some(if any.is_empty() { "1 = 0".into() } else { format!("({})", any.join(" or ")) }));
    }
    let conditions =
        split_and(filter).into_iter().map(|part| condition(part, relation, dialect)).collect::<AppResult<Vec<_>>>()?;
    Ok(Some(conditions.join(" and ")))
}

/// A word followed by an operator, or the name of a yes/no column alone.
fn looks_like_condition(filter: &str, relation: &Relation) -> bool {
    let first = split_and(filter)[0];
    let bare = first.strip_prefix("not ").unwrap_or(first).trim();
    if find_column(bare, relation).is_some_and(|c| c.kind == ValueKind::Boolean) {
        return true;
    }
    let (name, rest) = split_name(first);
    !name.is_empty() && operator(rest).is_some()
}

fn condition(part: &str, relation: &Relation, dialect: DatabaseType) -> AppResult<String> {
    let (negated, bare) = match part.strip_prefix("not ") {
        Some(rest) => (true, rest.trim()),
        None => (false, part),
    };
    let (name, test) = if find_column(bare, relation).is_some() {
        (bare, Test::IsTrue(!negated))
    } else {
        let (name, rest) = split_name(part);
        let (op, value) =
            operator(rest).ok_or_else(|| AppError::invalid(format!("Cannot read the condition \"{part}\"")))?;
        (name, parse_test(op, value, part)?)
    };
    let column =
        find_column(name, relation).ok_or_else(|| AppError::invalid(format!("Column \"{name}\" does not exist")))?;
    let quoted = dialect.quote(&column.name);
    Ok(match test {
        Test::IsNull(true) => format!("{quoted} is null"),
        Test::IsNull(false) => format!("{quoted} is not null"),
        Test::IsTrue(true) => quoted,
        Test::IsTrue(false) => format!("not {quoted}"),
        Test::In(values) => {
            let list: Vec<_> = values.iter().map(|v| dialect.literal(v)).collect();
            format!("{quoted} in ({})", list.join(", "))
        }
        Test::Compare(op @ ("like" | "ilike"), value) => {
            // MySQL's `like` already ignores case and it has no `ilike`.
            let op = if dialect == DatabaseType::MySQL { "like" } else { op };
            format!("{} {op} {}", dialect.as_text(&column.name), dialect.literal(&value))
        }
        // MySQL has no boolean literals inside quotes: 'true' would compare as 0.
        Test::Compare(op, value)
            if dialect == DatabaseType::MySQL
                && column.kind == ValueKind::Number
                && (value.eq_ignore_ascii_case("true") || value.eq_ignore_ascii_case("false")) =>
        {
            format!("{quoted} {op} {}", value.to_ascii_lowercase())
        }
        Test::Compare(op, value) => format!("{quoted} {op} {}", dialect.literal(&value)),
    })
}

fn parse_test(op: &'static str, value: &str, part: &str) -> AppResult<Test> {
    let missing = || AppError::invalid(format!("\"{part}\" is missing a value"));
    match op {
        "is not" | "is" if value.eq_ignore_ascii_case("null") => Ok(Test::IsNull(op == "is")),
        "is not" | "is" => Err(AppError::invalid(format!("After \"{op}\" only null is supported"))),
        "in" => {
            let list = value.strip_prefix('(').and_then(|v| v.strip_suffix(')')).ok_or_else(missing)?;
            Ok(Test::In(split_outside_quotes(list, ",").into_iter().map(unquote).collect()))
        }
        _ if value.is_empty() => Err(missing()),
        _ => Ok(Test::Compare(op, unquote(value))),
    }
}

fn find_column<'a>(name: &str, relation: &'a Relation) -> Option<&'a crate::shared_types::catalog::Column> {
    relation.column(name).or_else(|| relation.columns.iter().find(|c| c.name.eq_ignore_ascii_case(name)))
}

/// `total >= 5` into `total` and `>= 5`. A quoted name may hold anything.
fn split_name(part: &str) -> (&str, &str) {
    if let Some((name, rest)) = part.strip_prefix('"').and_then(|p| p.split_once('"')) {
        return (name, rest.trim_start());
    }
    let end = part.find(|c: char| !(c.is_alphanumeric() || c == '_' || c == '$')).unwrap_or(part.len());
    (&part[..end], part[end..].trim_start())
}

fn operator(rest: &str) -> Option<(&'static str, &str)> {
    const SYMBOLS: [(&str, &str); 7] =
        [(">=", ">="), ("<=", "<="), ("<>", "<>"), ("!=", "<>"), ("=", "="), (">", ">"), ("<", "<")];
    const WORDS: [&str; 5] = ["is not", "is", "ilike", "like", "in"];
    if let Some((typed, op)) = SYMBOLS.iter().find(|(typed, _)| rest.starts_with(typed)) {
        return Some((op, rest[typed.len()..].trim()));
    }
    WORDS.iter().find_map(|word| {
        let head = rest.get(..word.len())?;
        let tail = &rest[word.len()..];
        let ends = tail.starts_with([' ', '(']) || tail.is_empty();
        (head.eq_ignore_ascii_case(word) && ends).then(|| (*word, tail.trim()))
    })
}

fn unquote(value: &str) -> String {
    let value = value.trim();
    match value.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')) {
        Some(inner) => inner.replace("''", "'"),
        None => value.to_owned(),
    }
}

fn split_and(filter: &str) -> Vec<&str> {
    split_outside_quotes(filter, " and ")
}

fn split_outside_quotes<'a>(text: &'a str, separator: &str) -> Vec<&'a str> {
    let (mut parts, mut start, mut quote) = (Vec::new(), 0, None);
    for (i, c) in text.char_indices() {
        match quote {
            Some(open) if c == open => quote = None,
            None if c == '\'' => quote = Some(c),
            // Around a name, which comes first. Anywhere else it is a part of the value.
            None if c == '"' && text[start.min(i)..i].trim().is_empty() => quote = Some(c),
            _ => {}
        }
        let here = text.get(i..i + separator.len()).is_some_and(|s| s.eq_ignore_ascii_case(separator));
        if quote.is_none() && here && i >= start {
            parts.push(text[start..i].trim());
            start = i + separator.len();
        }
    }
    parts.push(text[start..].trim());
    parts
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared_types::catalog::{Column, ObjectName, RelationKind};
    use DatabaseType::{MySQL, PostgreSQL};

    fn orders() -> Relation {
        let column = |name: &str, kind| Column {
            name: name.into(),
            type_name: String::new(),
            kind,
            nullable: true,
            default: None,
            generated: false,
            computed: false,
            identity_always: false,
            options: vec![],
            carry: String::new(),
        };
        Relation {
            name: ObjectName::new("public", "orders"),
            kind: RelationKind::Table,
            estimated_rows: None,
            columns: vec![
                column("status", ValueKind::Text),
                column("total", ValueKind::Number),
                column("paid", ValueKind::Boolean),
            ],
            indexes: vec![],
            foreign_keys: vec![],
            row_key: vec![],
        }
    }

    fn pg(filter: &str) -> String {
        to_sql(filter, &orders(), PostgreSQL).unwrap().unwrap()
    }

    #[test]
    fn reads_conditions() {
        assert_eq!(pg("status = paid and total >= 50"), r#""status" = 'paid' and "total" >= '50'"#);
        assert_eq!(pg("STATUS != 'a and b'"), r#""status" <> 'a and b'"#);
        assert_eq!(pg("total is not null"), r#""total" is not null"#);
        assert_eq!(pg("status in (a, 'b,c')"), r#""status" in ('a', 'b,c')"#);
        assert_eq!(pg("status like 'a%'"), r#""status"::text like 'a%'"#);
        assert_eq!(pg("not paid and total<5"), r#"not "paid" and "total" < '5'"#);
    }

    #[test]
    fn values_stay_values() {
        assert_eq!(pg("status = x' or 1=1 --"), r#""status" = 'x'' or 1=1 --'"#);
    }

    #[test]
    fn searches_for_anything_else() {
        assert!(pg("rock and roll").starts_with(r#"("status"::text ilike '%rock and roll%'"#));
        assert!(pg("příliš").contains("%příliš%"));
        assert!(pg("is").contains("%is%"));
    }

    #[test]
    fn explains_mistakes() {
        let error = |filter| to_sql(filter, &orders(), PostgreSQL).unwrap_err().to_string();
        assert_eq!(error("price = 5"), "Column \"price\" does not exist");
        assert_eq!(error("total ="), "\"total =\" is missing a value");
        assert_eq!(error("total > 5 and what"), "Cannot read the condition \"what\"");
    }

    #[test]
    fn empty_filter_means_all_rows() {
        assert_eq!(to_sql("  ", &orders(), PostgreSQL).unwrap(), None);
    }

    #[test]
    fn mysql_booleans_are_numbers() {
        assert_eq!(to_sql("total = true", &orders(), MySQL).unwrap().unwrap(), "`total` = true");
    }
}

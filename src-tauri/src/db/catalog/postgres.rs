use super::{by_object, flag, foreign_key, list, row_key, text};
use crate::{
    db::{ddl, Connection},
    error::{AppError, AppResult},
    shared_types::{catalog::*, connection::DatabaseType::PostgreSQL, rows::Row},
};

pub const VERSION: &str = "select 'PostgreSQL ' || split_part(current_setting('server_version'), ' ', 1)";

pub const DATABASES: &str = "select datname from pg_database \
    where datallowconn and not datistemplate and has_database_privilege(oid, 'connect') order by datname";

/// Hides the server's own schemas, temporary tables and whatever extensions installed.
const VISIBLE: &str = "n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_(toast|temp)' \
    and not exists (select from pg_depend d where d.objid = {oid} and d.classid = {class}::regclass and d.deptype = 'e')";

fn visible(oid: &str, class: &str) -> String {
    VISIBLE.replace("{oid}", oid).replace("{class}", &format!("'{class}'"))
}

pub async fn load(conn: &mut Connection) -> AppResult<Catalog> {
    let visible_class = visible("c.oid", "pg_class");
    let from_class = "from pg_class c join pg_namespace n on n.oid = c.relnamespace";

    let relations = conn
        .fetch(&format!(
            "select n.nspname, c.relname, c.relkind, c.reltuples::bigint {from_class} \
             where c.relkind in ('r', 'p', 'f', 'v', 'm') and not c.relispartition and {visible_class} \
             order by n.nspname <> current_schema(), n.nspname, c.relname"
        ))
        .await?;

    let columns = conn
        .fetch(&format!(
            "select n.nspname, c.relname, a.attname, format_type(a.atttypid, a.atttypmod), \
                    coalesce(nullif(t.typbasetype, 0)::regtype::text, t.typname), t.typcategory, not a.attnotnull, \
                    pg_get_expr(d.adbin, d.adrelid), a.attidentity::text || a.attgenerated::text, \
                    (select json_agg(e.enumlabel order by e.enumsortorder) from pg_enum e where e.enumtypid = t.oid) \
             {from_class} \
             join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped \
             join pg_type t on t.oid = a.atttypid \
             left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum \
             where c.relkind in ('r', 'p', 'f', 'v', 'm') and not c.relispartition and {visible_class} \
             order by c.oid, a.attnum"
        ))
        .await?;
    let mut columns = by_object(columns, column)?;

    let indexes = conn
        .fetch(&format!(
            "select n.nspname, c.relname, i.relname, \
                    (select json_agg(coalesce(a.attname, pg_get_indexdef(x.indexrelid, k.n::int, true)) order by k.n) \
                       from unnest(x.indkey::int[]) with ordinality k(attnum, n) \
                       left join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum and k.attnum > 0 \
                      where k.n <= x.indnkeyatts), \
                    x.indisunique and x.indpred is null, x.indisprimary \
             {from_class} \
             join pg_index x on x.indrelid = c.oid and x.indisvalid join pg_class i on i.oid = x.indexrelid \
             where not c.relispartition and {visible_class} order by x.indisprimary desc, i.relname"
        ))
        .await?;
    let mut indexes = by_object(indexes, index)?;

    let names = |keys: &str, table: &str| {
        format!(
            "(select json_agg(a.attname order by k.n) from unnest(f.{keys}) with ordinality k(attnum, n) \
              join pg_attribute a on a.attrelid = f.{table} and a.attnum = k.attnum)"
        )
    };
    let foreign_keys = conn
        .fetch(&format!(
            "select n.nspname, c.relname, f.conname, {}, rn.nspname, r.relname, {}, \
                    case f.confdeltype when 'c' then 'cascade' when 'n' then 'set null' when 'd' then 'set default' \
                                       when 'r' then 'restrict' else 'no action' end \
             {from_class} \
             join pg_constraint f on f.conrelid = c.oid and f.contype = 'f' \
             join pg_class r on r.oid = f.confrelid join pg_namespace rn on rn.oid = r.relnamespace \
             where not c.relispartition and {visible_class} order by f.conname",
            names("conkey", "conrelid"),
            names("confkey", "confrelid"),
        ))
        .await?;
    let mut foreign_keys = by_object(foreign_keys, foreign_key)?;

    let routines = conn
        .fetch(&format!(
            "select n.nspname, p.proname, p.prokind, pg_get_function_identity_arguments(p.oid), \
                    pg_get_function_result(p.oid) \
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace \
             where p.prokind in ('f', 'p') and {} order by n.nspname, p.proname",
            visible("p.oid", "pg_proc")
        ))
        .await?;

    let triggers = conn
        .fetch(&format!(
            "select n.nspname, c.relname, t.tgname, fn.nspname, p.proname \
             {from_class} \
             join pg_trigger t on t.tgrelid = c.oid and not t.tgisinternal \
             join pg_proc p on p.oid = t.tgfoid join pg_namespace fn on fn.oid = p.pronamespace \
             where not c.relispartition and {visible_class} order by t.tgname, c.relname"
        ))
        .await?;

    let default_schema = conn.fetch_value("select coalesce(current_schema(), 'public')").await?;

    let relation = |mut row: Row| {
        let name = ObjectName::new(text(&mut row, 0), text(&mut row, 1));
        let kind = match text(&mut row, 2).as_str() {
            "v" => RelationKind::View,
            "m" => RelationKind::MaterializedView,
            _ => RelationKind::Table,
        };
        let mut relation = Relation {
            // -1 until the first analyze.
            estimated_rows: text(&mut row, 3).parse().ok().filter(|n| *n >= 0 && kind != RelationKind::View),
            columns: columns.remove(&name).unwrap_or_default(),
            indexes: indexes.remove(&name).unwrap_or_default(),
            foreign_keys: foreign_keys.remove(&name).unwrap_or_default(),
            row_key: Vec::new(),
            kind,
            name,
        };
        relation.row_key = row_key(&relation);
        relation
    };

    Ok(Catalog {
        default_schema: default_schema.unwrap_or_default(),
        relations: relations.into_iter().map(relation).collect(),
        routines: routines.into_iter().map(routine).collect(),
        triggers: triggers.into_iter().map(trigger).collect(),
    })
}

fn column(row: &mut Row) -> AppResult<Column> {
    let options = list(row, 9)?;
    let base = text(row, 4);
    let category = text(row, 5);
    let default = row[7].take();
    let (default, carry) = match text(row, 8).as_str() {
        "a" => (None, "generated always as identity".to_owned()),
        "d" => (None, "generated by default as identity".to_owned()),
        "s" => (None, format!("generated always as ({}) stored", default.unwrap_or_default())),
        "v" => (None, format!("generated always as ({}) virtual", default.unwrap_or_default())),
        _ => (default, String::new()),
    };
    Ok(Column {
        nullable: flag(row, 6),
        generated: !carry.is_empty(),
        name: text(row, 2),
        type_name: text(row, 3),
        kind: match (base.as_str(), category.as_str()) {
            ("json" | "jsonb", _) => ValueKind::Json,
            ("bytea", _) => ValueKind::Binary,
            (_, "N") => ValueKind::Number,
            (_, "B") => ValueKind::Boolean,
            (_, "D") => ValueKind::Temporal,
            _ => ValueKind::Text,
        },
        default,
        options,
        carry,
    })
}

fn index(row: &mut Row) -> AppResult<Index> {
    Ok(Index { columns: list(row, 3)?, unique: flag(row, 4), primary: flag(row, 5), name: text(row, 2) })
}

fn routine(mut row: Row) -> Routine {
    Routine {
        name: ObjectName::new(text(&mut row, 0), text(&mut row, 1)),
        kind: if text(&mut row, 2) == "p" { RoutineKind::Procedure } else { RoutineKind::Function },
        arguments: text(&mut row, 3),
        returns: row[4].take(),
    }
}

fn trigger(mut row: Row) -> Trigger {
    Trigger {
        table: ObjectName::new(text(&mut row, 0), text(&mut row, 1)),
        name: text(&mut row, 2),
        function: Some(ObjectName::new(text(&mut row, 3), text(&mut row, 4))),
    }
}

pub async fn definition(conn: &mut Connection, catalog: &Catalog, object: &ObjectRef) -> AppResult<String> {
    let class = |name: &ObjectName| format!("{}::regclass", PostgreSQL.literal(&PostgreSQL.object(name)));
    let found = match object {
        ObjectRef::Table { name } => return Ok(ddl::create_table(catalog.relation(name)?, PostgreSQL)),
        ObjectRef::View { name, materialized } => {
            let body = conn.fetch_value(&format!("select pg_get_viewdef({}, true)", class(name))).await?;
            let create = if *materialized { "create materialized view" } else { "create or replace view" };
            body.map(|body| format!("{create} {} as\n{body}", PostgreSQL.object(name)))
        }
        ObjectRef::Routine { name, arguments, .. } => {
            conn.fetch_value(&format!(
                "select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace \
                 where n.nspname = {} and p.proname = {} and pg_get_function_identity_arguments(p.oid) = {}",
                PostgreSQL.literal(&name.schema),
                PostgreSQL.literal(&name.name),
                PostgreSQL.literal(arguments),
            ))
            .await?
        }
        ObjectRef::Trigger { name, table } => {
            conn.fetch_value(&format!(
                "select pg_get_triggerdef(oid, true) from pg_trigger where tgrelid = {} and tgname = {}",
                class(table),
                PostgreSQL.literal(name),
            ))
            .await?
        }
    };
    found.map(|sql| with_semicolon(sql.trim_end())).ok_or_else(|| AppError::invalid("This object no longer exists"))
}

fn with_semicolon(sql: &str) -> String {
    if sql.ends_with(';') {
        sql.to_owned()
    } else {
        format!("{sql};")
    }
}

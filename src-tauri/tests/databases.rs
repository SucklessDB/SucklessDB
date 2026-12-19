//! Runs the backend against real servers:
//! `docker compose -f tests/compose.yaml up -d --wait`, then `cargo test -- --ignored`.

use app_lib::{
    error::AppError,
    secrets::Secrets,
    server::{copy_rows, Place, Server},
    shared_types::{catalog::*, change::*, connection::*, export::*, rows::*},
};
use DatabaseType::{MySQL, PostgreSQL};

const POSTGRES_SCHEMA: &str = r#"
    create type mood as enum ('happy', 'it''s fine');
    create table users (
        id bigint generated always as identity primary key, email varchar(60) not null unique, mood mood default 'happy');
    create table orders (
        id serial primary key, user_id bigint references users on delete cascade, total numeric(20,4) not null default 0,
        paid boolean not null default false, note text, data jsonb, raw bytea, tags text[],
        at timestamptz not null default '2026-01-02 03:04:05.678901+00', big bigint);
    create index orders_at on orders (at desc, lower(note));
    create table order_tags (order_id int, tag text, primary key (order_id, tag));
    create table keyless (a int, b int);
    create schema extra; create table extra."Odd ""name" (id int primary key, "select" text);
    create view paid_orders as select * from orders where paid;
    create materialized view totals as select sum(total) as total from orders;
    create function twice(n int) returns int language sql as $$ select n * 2; $$;
    create function twice(n text) returns text language sql as $$ select n || n; $$;
    create procedure noop() language sql as $$ select 1; $$;
    create function touch() returns trigger language plpgsql as $$ begin return new; end; $$;
    create trigger orders_touch before update on orders for each row execute function touch();
    insert into users (email) select 'user' || n || '@example.com' from generate_series(1, 30) n;
    insert into orders (user_id, total, paid, note, big)
        select n, n + 0.1, n % 2 = 0, 'note ' || n, 9007199254740993 from generate_series(1, 30) n;
    insert into keyless select n, n from generate_series(1, 5) n;
"#;

const MYSQL_SCHEMA: &str = r#"
    create table users (
        id bigint auto_increment primary key, email varchar(60) not null unique, mood enum('happy','it''s fine') default 'happy');
    create table orders (
        id int auto_increment primary key, user_id bigint, total decimal(20,4) not null default 0,
        paid boolean not null default false, note text, data json, raw varbinary(20),
        at datetime(6) not null default '2026-01-02 03:04:05.678901' comment 'it''s when', big bigint,
        twice int generated always as (id_copy * 2) virtual, id_copy int default 4,
        constraint orders_user foreign key (user_id) references users (id) on delete cascade);
    create index orders_at on orders (at);
    create table order_tags (order_id int, tag varchar(20), primary key (order_id, tag));
    create table keyless (a int, b int);
    create view paid_orders as select id, total from orders where paid;
    create function twice(n int) returns int deterministic return n * 2;
    create procedure noop() select 1;
    create trigger orders_touch before update on orders for each row set new.note = new.note;
    insert into users (email) with recursive s(n) as (select 1 union all select n + 1 from s where n < 30)
        select concat('user', n, '@example.com') from s;
    insert into orders (user_id, total, paid, note, big)
        select id, id + 0.1, id % 2 = 0, concat('note ', id), 9007199254740993 from users order by id;
    insert into keyless values (1, 1), (2, 2), (3, 3), (4, 4), (5, 5);
"#;

fn config(db_type: DatabaseType) -> ConnectionConfig {
    let postgres = db_type == PostgreSQL;
    ConnectionConfig {
        name: "test".into(),
        is_production: false,
        db_type,
        host: "127.0.0.1".into(),
        port: if postgres { 55432 } else { 53306 },
        username: if postgres { "postgres" } else { "root" }.into(),
        database_name: String::new(),
        tls: TlsConfig::default(),
        ssh: None,
    }
}

fn secrets() -> Secrets {
    Secrets { password: Some("secret".into()), ..Secrets::default() }
}

async fn connect(config: ConnectionConfig) -> Server {
    Server::connect(config, secrets(), "/dev/null".into(), None).await.unwrap().0
}

/// Every test gets its own database, so they can run side by side.
async fn fixture(db_type: DatabaseType, name: &str) -> Server {
    let server = connect(config(db_type)).await;
    let name = format!("sdb_{name}");
    let force = if db_type == PostgreSQL { " with (force)" } else { "" };
    execute(&server, "", &format!("drop database if exists {name}{force}")).await;
    execute(&server, "", &format!("create database {name}")).await;
    let schema = if db_type == PostgreSQL { POSTGRES_SCHEMA } else { MYSQL_SCHEMA };
    for statement in schema.split(";\n").map(str::trim).filter(|s| !s.is_empty()) {
        execute(&server, &name, statement).await;
    }
    server
}

async fn execute(server: &Server, database: &str, sql: &str) -> QueryResult {
    server.run(database, "setup", sql, 1000, false).await.unwrap_or_else(|e| panic!("{e:?} in {sql}"))
}

fn name(db_type: DatabaseType, database: &str, table: &str) -> ObjectName {
    ObjectName::new(if db_type == PostgreSQL { "public" } else { database }, table)
}

fn all(relation: ObjectName) -> RowSelection {
    RowSelection { relation, filter: String::new(), sort: None }
}

fn cell(value: &str) -> Cell {
    Some(value.to_owned())
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the servers from compose.yaml"]
async fn reads_the_catalog() {
    for db_type in [PostgreSQL, MySQL] {
        let db = "sdb_catalog";
        let server = fixture(db_type, "catalog").await;
        assert!(server.databases().await.unwrap().databases.contains(&db.to_owned()));
        let catalog = server.reload_catalog(db).await.unwrap();

        let orders = catalog.relation(&name(db_type, db, "orders")).unwrap();
        assert_eq!(orders.row_key, ["id"]);
        assert_eq!(orders.foreign_keys[0].target.name, "users");
        assert_eq!(orders.foreign_keys[0].on_delete, OnDelete::Cascade);
        assert!(orders.column("id").is_some_and(|c| !c.nullable && c.kind == ValueKind::Number));
        assert_eq!(orders.column("data").unwrap().kind, ValueKind::Json);
        assert_eq!(orders.column("raw").unwrap().kind, ValueKind::Binary);
        assert_eq!(catalog.relation(&name(db_type, db, "order_tags")).unwrap().row_key, ["order_id", "tag"]);
        assert!(catalog.relation(&name(db_type, db, "keyless")).unwrap().row_key.is_empty());
        let users = catalog.relation(&name(db_type, db, "users")).unwrap();
        assert!(users.column("id").unwrap().generated);
        assert_eq!(users.column("mood").unwrap().options, ["happy", "it's fine"]);
        assert_eq!(catalog.relation(&name(db_type, db, "paid_orders")).unwrap().kind, RelationKind::View);
        assert_eq!(catalog.triggers[0].name, "orders_touch");

        // Every object can show its definition, and a table's recreates the same table.
        for routine in &catalog.routines {
            let Routine { name, kind, arguments, .. } = routine.clone();
            let sql = server.definition(db, &ObjectRef::Routine { name, routine: kind, arguments }).await.unwrap();
            assert!(sql.to_lowercase().contains("create"), "{sql}");
        }
        let trigger = ObjectRef::Trigger { name: "orders_touch".into(), table: orders.name.clone() };
        assert!(server.definition(db, &trigger).await.unwrap().to_lowercase().contains("trigger"));
        let view = ObjectRef::View { name: name(db_type, db, "paid_orders"), materialized: false };
        execute(&server, db, "drop view paid_orders").await;
        assert!(server.definition(db, &view).await.is_err());
        if db_type == PostgreSQL {
            assert_eq!(catalog.relation(&ObjectName::new("extra", "Odd \"name")).unwrap().columns[1].name, "select");
            let ddl = server.definition(db, &ObjectRef::Table { name: users.name.clone() }).await.unwrap();
            execute(&server, db, "drop table users cascade").await;
            execute(&server, db, &ddl).await;
            let again = server.reload_catalog(db).await.unwrap();
            assert_eq!(again.relation(&users.name).unwrap().columns, users.columns);
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the servers from compose.yaml"]
async fn reads_rows_without_losing_precision() {
    for db_type in [PostgreSQL, MySQL] {
        let db = "sdb_rows";
        let server = fixture(db_type, "rows").await;
        let orders = name(db_type, db, "orders");
        let page = server.rows(db, &all(orders.clone()), 0, 20).await.unwrap();
        assert!(page.has_more && page.rows.len() == 20);
        let at = |column: &str| page.columns.iter().position(|c| c.name == column).unwrap();
        assert_eq!(page.rows[0][at("big")], cell("9007199254740993"));
        assert_eq!(page.rows[0][at("total")], cell("1.1000"));
        assert!(page.rows[0][at("at")].as_ref().unwrap().contains("03:04:05.678901"));
        assert_eq!(page.rows[0][at("data")], None);
        let rest = server.rows(db, &all(orders.clone()), 20, 20).await.unwrap();
        assert!(!rest.has_more && rest.rows.len() == 10);

        let filtered = |filter: &str| RowSelection {
            filter: filter.into(),
            sort: Some(Sort { column: "total".into(), descending: true }),
            ..all(orders.clone())
        };
        let found = server.rows(db, &filtered("total > 20 and note != 'note 30'"), 0, 100).await.unwrap();
        assert_eq!(found.rows.len(), 10);
        assert_eq!(found.rows[0][0], cell("29"));
        assert_eq!(server.count(db, &filtered("NOTE 1")).await.unwrap(), Some(11));
        assert_eq!(server.count(db, &filtered("paid = true")).await.unwrap(), Some(15));
        assert_eq!(server.count(db, &filtered("data is null")).await.unwrap(), Some(30));
        let error = server.rows(db, &filtered("total > abc"), 0, 1).await;
        assert!(db_type == MySQL || matches!(error, Err(AppError::Query { .. })), "{error:?}");
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the servers from compose.yaml"]
async fn saves_changes_or_nothing() {
    for db_type in [PostgreSQL, MySQL] {
        let db = "sdb_changes";
        let server = fixture(db_type, "changes").await;
        let orders = name(db_type, db, "orders");
        let update = |id: &str, column: &str, old: Cell, new: Cell| RowChange::Update {
            key: vec![id.into()],
            cells: vec![CellChange { column: column.into(), old, new }],
        };
        let table = |rows| vec![TableChanges { relation: orders.clone(), rows }];
        let nasty = r#"O'Neil \' "quoted"; drop table orders; -- 100% příliš 🦊"#;

        let insert = RowChange::Insert { values: vec![NewValue { column: "note".into(), value: cell("new") }] };
        server
            .apply_changes(
                db,
                &table(vec![
                    update("1", "note", cell("note 1"), cell(nasty)),
                    update("2", "note", cell("note 2"), None),
                    update("3", "data", None, cell(r#"{"a": "b\\c"}"#)),
                    update("4", "total", cell("4.1000"), cell("12345678901234.5678")),
                    insert,
                    RowChange::Insert { values: vec![] },
                    RowChange::Delete { key: vec!["30".into()] },
                ]),
            )
            .await
            .unwrap();
        let rows = execute(&server, db, "select note, data, total from orders order by id").await.rows;
        assert_eq!(rows[0][0], cell(nasty));
        assert_eq!(rows[1][0], None);
        assert_eq!(rows[2][1], cell(r#"{"a": "b\\c"}"#));
        assert_eq!(rows[3][2], cell("12345678901234.5678"));
        assert_eq!(rows.len(), 31);

        // What the grid showed has to be accepted as the old value, whatever the type.
        let selection = RowSelection { relation: name(db_type, db, "orders"), filter: "id = 7".into(), sort: None };
        let shown = server.rows(db, &selection, 0, 1).await.unwrap();
        let cells = shown
            .columns
            .iter()
            .zip(&shown.rows[0])
            .filter(|(c, _)| !["id", "twice"].contains(&c.name.as_str()) && c.kind != ValueKind::Binary);
        let same =
            cells.map(|(c, value)| CellChange { column: c.name.clone(), old: value.clone(), new: value.clone() });
        let unchanged = RowChange::Update { key: vec!["7".into()], cells: same.collect() };
        server.apply_changes(db, &table(vec![unchanged])).await.unwrap();

        // A value that changed meanwhile: the first change must not survive either.
        let stale = table(vec![
            update("5", "note", cell("note 5"), cell("lost")),
            update("6", "note", cell("what it was before"), cell("mine")),
        ]);
        assert!(matches!(server.apply_changes(db, &stale).await, Err(AppError::Conflict { .. })));
        // A value the server refuses.
        let invalid = table(vec![
            update("5", "note", cell("note 5"), cell("lost")),
            update("6", "total", cell("6.1000"), cell("abc")),
        ]);
        assert!(matches!(server.apply_changes(db, &invalid).await, Err(AppError::Query { .. })));
        let note = execute(&server, db, "select note from orders where id = 5").await.rows;
        assert_eq!(note[0][0], cell("note 5"));

        let keyless =
            TableChanges { relation: name(db_type, db, "keyless"), rows: vec![RowChange::Delete { key: vec![] }] };
        assert!(matches!(server.plan_changes(db, &[keyless]).await, Err(AppError::Invalid { .. })));
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the servers from compose.yaml"]
async fn runs_queries() {
    for db_type in [PostgreSQL, MySQL] {
        let db = "sdb_queries";
        let server = std::sync::Arc::new(fixture(db_type, "queries").await);
        let cut = server.run(db, "a", "select id, note from orders", 7, false).await.unwrap();
        assert_eq!((cut.rows.len(), cut.total), (7, 30));
        assert_eq!((cut.columns[0].kind, cut.columns[1].kind), (ValueKind::Number, ValueKind::Text));
        let changed = server.run(db, "a", "update orders set paid = true where id < 4", 7, false).await.unwrap();
        assert!(changed.columns.is_empty() && changed.total == 3);

        let Err(AppError::Query { message, position, .. }) =
            server.run(db, "a", "select nope from orders", 1, false).await
        else {
            panic!("expected a query error");
        };
        assert!(message.contains("nope"));
        assert_eq!(position, (db_type == PostgreSQL).then_some(8));

        // The editor keeps one session: a transaction stays open between statements.
        for sql in ["begin", "delete from keyless", "rollback"] {
            execute(&server, db, sql).await;
        }
        assert_eq!(execute(&server, db, "select * from keyless").await.total, 5);

        let sleep = if db_type == PostgreSQL { "select pg_sleep(60)" } else { "select sleep(60) from orders" };
        let running = tokio::spawn({
            let server = server.clone();
            async move { server.run(db, "slow", sleep, 1, false).await }
        });
        let started = std::time::Instant::now();
        while !running.is_finished() {
            server.cancel("slow").await.unwrap();
            // Browsing does not wait for the query.
            server.rows(db, &all(name(db_type, db, "users")), 0, 1).await.unwrap();
        }
        assert_eq!(running.await.unwrap(), Err(AppError::Cancelled));
        assert!(started.elapsed().as_secs() < 20);
        assert_eq!(execute(&server, db, "select 1").await.total, 1);
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the servers from compose.yaml"]
async fn explains_without_changing_anything() {
    for db_type in [PostgreSQL, MySQL] {
        let server = std::sync::Arc::new(fixture(db_type, "explain").await);
        let database = "sdb_explain";
        let explain = |sql: &'static str, measure| server.explain(database, "plan", sql, measure);
        let count = || async { execute(&server, database, "select count(*) from orders").await.rows[0][0].clone() };

        let plan =
            explain("select o.id from orders o where o.note = 'note 3' order by o.total limit 5;", true).await.unwrap();
        let scan = plan.steps.iter().find(|s| s.whole_table).unwrap();
        assert!(plan.measured && plan.elapsed_ms.is_some() && scan.own_ms.is_some());
        assert_eq!((scan.table.as_deref(), scan.rows, scan.rows_read), (Some("orders"), Some(1.0), Some(30.0)));
        assert!(scan.filter.as_ref().unwrap().contains("note 3"));

        let plan = explain("select * from orders where id = 3", false).await.unwrap();
        assert!(!plan.measured && plan.steps.iter().all(|s| !s.whole_table && s.rows.is_none()));

        // Only an estimate works for a write. An open transaction of the editor stays open.
        execute(&server, database, "begin").await;
        execute(&server, database, "delete from orders where id = 1").await;
        let plan = explain("delete from orders where note = 'x'", false).await.unwrap();
        assert_eq!((plan.steps[0].name.as_str(), plan.steps[0].target.as_str()), ("Delete", "orders"));
        assert!(plan.steps[1].whole_table && plan.steps[1].depth == 1);
        for source in [
            ExportSource::Query { sql: "select id from orders".into() },
            ExportSource::Table { selection: all(name(db_type, database, "orders")) },
        ] {
            let format = ExportFormat::Csv { separator: ",".into(), header: false };
            server.export(database, ExportRequest { source, format, limit: None }, Vec::new()).await.unwrap();
        }
        assert!(matches!(explain("delete from orders where id = 5", true).await, Err(AppError::ReadOnly { .. })));
        execute(&server, database, "rollback").await;
        assert_eq!(count().await, cell("30"));

        let Err(AppError::Query { position, .. }) = explain("select nope from orders", true).await else { panic!() };
        assert_eq!(position, (db_type == PostgreSQL).then_some(8));
        // A failure must not leave its transaction behind.
        assert!(explain("select 1", true).await.unwrap().measured);

        let sleep = if db_type == PostgreSQL { "select pg_sleep(60)" } else { "select sleep(60) from orders" };
        let running = tokio::spawn({
            let server = server.clone();
            async move { server.explain(database, "slow", sleep, true).await }
        });
        while !running.is_finished() {
            server.cancel("slow").await.unwrap();
            tokio::task::yield_now().await;
        }
        assert_eq!(running.await.unwrap(), Err(AppError::Cancelled));
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the servers from compose.yaml"]
async fn recovers_a_lost_connection() {
    for db_type in [PostgreSQL, MySQL] {
        let db = "sdb_lost";
        let server = fixture(db_type, "lost").await;
        let users = all(name(db_type, db, "users"));
        server.rows(db, &users, 0, 1).await.unwrap();
        let admin = connect(config(db_type)).await;
        let sessions = match db_type {
            PostgreSQL => format!("select pid from pg_stat_activity where datname = '{db}'"),
            MySQL => format!("select id from information_schema.processlist where db = '{db}'"),
        };
        for row in execute(&admin, "", &sessions).await.rows {
            let id = row[0].as_deref().unwrap();
            let kill =
                if db_type == PostgreSQL { format!("select pg_terminate_backend({id})") } else { format!("kill {id}") };
            execute(&admin, "", &kill).await;
        }
        // The first call may notice the loss, the next one must work again.
        let _ = server.rows(db, &users, 0, 1).await;
        server.rows(db, &users, 0, 1).await.unwrap();
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the servers from compose.yaml"]
async fn replaces_a_trigger_or_keeps_the_old_one() {
    for db_type in [PostgreSQL, MySQL] {
        let db = "sdb_replace";
        let server = fixture(db_type, "replace").await;
        let trigger = ObjectRef::Trigger { name: "orders_touch".into(), table: name(db_type, db, "orders") };
        let original = server.definition(db, &trigger).await.unwrap();
        let save = |sql: String| SchemaChange::SaveObject { replaces: Some(trigger.clone()), sql };

        assert!(server.apply_schema_change(db, &save("create trigger nonsense".into())).await.is_err());
        assert_eq!(server.definition(db, &trigger).await.unwrap(), original);

        let changed = original.to_lowercase().replacen(" update ", " insert ", 1);
        assert_ne!(changed, original.to_lowercase(), "{original}");
        server.apply_schema_change(db, &save(changed)).await.unwrap();
        assert!(server.definition(db, &trigger).await.unwrap().to_lowercase().contains(" insert "));
    }
}

#[tokio::test]
#[ignore = "needs the databases from compose.yaml"]
async fn changes_the_structure() {
    for db_type in [PostgreSQL, MySQL] {
        let db = "sdb_structure";
        let server = fixture(db_type, "structure").await;
        let orders = name(db_type, db, "orders");
        let column = |name: &str, type_name: &str, nullable, default: Option<&str>| ColumnSpec {
            name: name.into(),
            type_name: type_name.into(),
            nullable,
            default: default.map(str::to_owned),
        };
        let int = if db_type == PostgreSQL { "integer" } else { "int" };
        let shipments = name(db_type, db, "shipments");
        let to_orders = ForeignKey {
            name: "shipments_order".into(),
            columns: vec!["order_id".into()],
            target: orders.clone(),
            target_columns: vec!["id".into()],
            on_delete: OnDelete::Cascade,
        };
        let changes = [
            SchemaChange::CreateTable {
                name: shipments.clone(),
                columns: vec![column("id", "bigint", false, None), column("order_id", int, true, None)],
                primary_key: vec!["id".into()],
                foreign_keys: vec![to_orders.clone()],
            },
            SchemaChange::DropForeignKey { table: shipments.clone(), name: "shipments_order".into() },
            SchemaChange::AddForeignKey { table: shipments.clone(), key: to_orders },
            SchemaChange::AddColumn { table: orders.clone(), column: column("rank", int, false, Some("7")) },
            SchemaChange::AlterColumn {
                table: orders.clone(),
                name: "rank".into(),
                column: column("position", "bigint", true, Some("9")),
            },
            SchemaChange::CreateIndex {
                table: orders.clone(),
                name: "orders_position".into(),
                columns: vec!["position".into(), "id".into()],
                unique: true,
            },
            SchemaChange::DropIndex { table: orders.clone(), name: "orders_at".into() },
            SchemaChange::DropColumn { table: orders.clone(), name: "note".into() },
            SchemaChange::RenameTable { table: name(db_type, db, "keyless"), to: "renamed".into() },
            SchemaChange::DropObject {
                object: ObjectRef::Trigger { name: "orders_touch".into(), table: orders.clone() },
            },
        ];
        // The view and the trigger use the dropped column.
        execute(&server, db, "drop view paid_orders").await;
        if db_type == MySQL {
            execute(&server, db, "drop trigger orders_touch").await;
        }
        let count = if db_type == MySQL { changes.len() - 1 } else { changes.len() };
        for change in &changes[..count] {
            server.apply_schema_change(db, change).await.unwrap_or_else(|e| panic!("{e:?} in {change:?}"));
        }
        let catalog = server.reload_catalog(db).await.unwrap();
        let after = catalog.relation(&orders).unwrap();
        let position = after.column("position").unwrap();
        assert!(position.nullable && position.default.as_deref() == Some("9") && position.type_name == "bigint");
        assert!(after.column("note").is_none());
        assert!(after.indexes.iter().any(|i| i.unique && i.columns == ["position", "id"]));
        assert!(!after.indexes.iter().any(|i| i.name == "orders_at"));
        assert_eq!(catalog.relation(&shipments).unwrap().foreign_keys.len(), 1);
        assert!(catalog.relation(&name(db_type, db, "renamed")).is_ok());

        if db_type == MySQL {
            // Changing the type must not drop the comment or the precision default.
            let alter = SchemaChange::AlterColumn {
                table: orders.clone(),
                name: "at".into(),
                column: column("at", "datetime(3)", false, Some("'2026-01-02'")),
            };
            server.apply_schema_change(db, &alter).await.unwrap();
            let ddl = server.definition(db, &ObjectRef::Table { name: orders.clone() }).await.unwrap();
            assert!(ddl.contains("COMMENT 'it''s when'"), "{ddl}");
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the servers from compose.yaml"]
async fn exports_rows_that_load_back() {
    for db_type in [PostgreSQL, MySQL] {
        let db = "sdb_export";
        let server = fixture(db_type, "export").await;
        let raw = if db_type == PostgreSQL { r"'\x00ff'" } else { "0x00ff" };
        execute(&server, db, &format!("update orders set raw = {raw}, note = 'a;\"b''' where id = 1")).await;
        let source = || ExportSource::Table { selection: all(name(db_type, db, "orders")) };
        let text = |source, format, limit| {
            let request = ExportRequest { source, format, limit };
            async {
                let (bytes, rows) = server.export(db, request, Vec::new()).await.unwrap();
                (String::from_utf8(bytes).unwrap(), rows)
            }
        };

        let csv = ExportFormat::Csv { separator: ";".into(), header: true };
        let (csv_text, rows) = text(source(), csv.clone(), None).await;
        assert_eq!(rows, 30);
        assert!(csv_text.contains("\"a;\"\"b'\"") && csv_text.lines().count() == 31);
        let query = ExportSource::Query { sql: "select id from orders;".into() };
        assert_eq!(text(query, csv.clone(), Some(3)).await.1, 3);
        // Two columns of one name, a comment at the end and what cannot be a part of another query.
        for sql in
            ["select a.id, b.id from orders a join orders b on a.id = b.id -- all", "/* x */ (select id from orders)"]
        {
            assert_eq!(text(ExportSource::Query { sql: sql.into() }, csv.clone(), Some(3)).await.1, 3);
        }
        if db_type == MySQL {
            // Fails at the sixth row, so a preview must not get there.
            let sql = "select o.id, o.id, (select 1 from users where o.id > 5) from orders o order by o.id";
            let failing = || ExportSource::Query { sql: sql.into() };
            assert_eq!(text(failing(), csv.clone(), Some(3)).await.1, 3);
            let whole = ExportRequest { source: failing(), format: csv.clone(), limit: None };
            assert!(server.export(db, whole, Vec::new()).await.is_err());
            // The limit does not stay for the next export.
            let sql = "select id, id from orders";
            assert_eq!(text(ExportSource::Query { sql: sql.into() }, csv.clone(), None).await.1, 30);
        }
        let show = if db_type == PostgreSQL { "show search_path" } else { "show tables" };
        assert_eq!(text(ExportSource::Query { sql: show.into() }, csv.clone(), Some(1)).await.1, 1);
        let harmful = ExportRequest {
            source: ExportSource::Query { sql: "delete from orders".into() },
            format: csv,
            limit: None,
        };
        assert!(server.export(db, harmful, Vec::new()).await.is_err());
        assert_eq!(execute(&server, db, "select * from orders").await.total, 30);

        if db_type == PostgreSQL {
            let sql = ExportFormat::Sql { table: "orders_copy".into(), create_table: false };
            let (inserts, _) = text(source(), sql, None).await;
            execute(&server, db, "create table orders_copy (like orders)").await;
            execute(&server, db, &inserts).await;
            let different = "select * from (table orders except table orders_copy) d";
            assert_eq!(execute(&server, db, "select * from orders_copy").await.total, 30);
            assert_eq!(
                execute(
                    &server,
                    db,
                    &different
                        .replace("table orders ", "select id, note, raw, total from orders ")
                        .replace("table orders_copy", "select id, note, raw, total from orders_copy")
                )
                .await
                .total,
                0
            );
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the servers from compose.yaml"]
async fn copies_rows_with_what_they_point_to() {
    for db_type in [PostgreSQL, MySQL] {
        let (a, b) = ("sdb_copy_a", "sdb_copy_b");
        let server = fixture(db_type, "copy_a").await;
        drop(fixture(db_type, "copy_b").await);
        execute(&server, b, "delete from orders where id > 10").await;
        execute(&server, b, "delete from users where id > 10").await;
        execute(&server, b, "update orders set note = 'changed there' where id = 10").await;
        let raw = if db_type == PostgreSQL { r"'\x00ff'" } else { "0x00ff" };
        execute(&server, a, &format!("update orders set raw = {raw} where id in (10, 12)")).await;
        execute(&server, a, &format!("update orders set raw = {} where id = 11", "''")).await;
        if db_type == PostgreSQL {
            // Comes first in the catalog, but is not the one to copy to.
            execute(&server, b, "create schema archive").await;
            execute(&server, b, "create table archive.orders (like public.orders including all)").await;
            execute(&server, b, "create table archive.users (like public.users including all)").await;
            server.reload_catalog(b).await.unwrap();
        }
        let request = |include_linked, on_existing| CopyRequest {
            rows: CopyRows::Matching {
                selection: RowSelection { filter: "id > 8 and id <= 12".into(), ..all(name(db_type, a, "orders")) },
            },
            on_existing,
            include_linked,
        };
        let copy = |request, write| {
            let server = &server;
            async move {
                let place = |database| Place { server, database };
                copy_rows(place(a), place(b), &request, write).await
            }
        };

        let alone = copy(request(false, OnExisting::Keep), false).await.unwrap();
        assert_eq!(alone.missing_links, 2);
        assert!(copy(request(false, OnExisting::Keep), true).await.is_err());

        let summary = copy(request(true, OnExisting::Overwrite), true).await.unwrap();
        let names: Vec<_> = summary.steps.iter().map(|s| s.relation.name.as_str()).collect();
        assert_eq!(names, ["users", "orders"]);
        let orders = &summary.steps[1];
        assert_eq!((orders.added, orders.different, orders.identical), (2, 1, 1));
        assert_eq!(summary.writes, 5);
        let rows = execute(&server, b, "select note from orders where id in (10, 12) order by id").await.rows;
        assert_eq!(rows, [[cell("note 10")], [cell("note 12")]]);
        let length =
            execute(&server, b, "select length(raw) from orders where id in (10, 11, 12) order by id").await.rows;
        assert_eq!(length, [[cell("2")], [cell("0")], [cell("2")]]);
        assert_eq!(copy(request(true, OnExisting::Keep), false).await.unwrap().writes, 0);
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the servers from compose.yaml"]
async fn finds_rows_by_a_binary_key() {
    let db = "sdb_binary";
    let server = fixture(MySQL, "binary").await;
    execute(&server, db, "create table files (id binary(16) primary key, body blob, note text)").await;
    execute(&server, db, "insert into files values (0x000102030405060708090a0b0c0d0e0f, 0xff, 'old')").await;
    let row = server.rows(db, &all(name(MySQL, db, "files")), 0, 1).await.unwrap().rows.remove(0);
    let change = |row| [TableChanges { relation: name(MySQL, db, "files"), rows: vec![row] }];
    let key = vec![row[0].clone().unwrap()];
    let cells = vec![CellChange { column: "note".into(), old: cell("old"), new: cell("new") }];
    server.apply_changes(db, &change(RowChange::Update { key: key.clone(), cells })).await.unwrap();
    assert_eq!(execute(&server, db, "select note from files").await.rows, [[cell("new")]]);
    server.apply_changes(db, &change(RowChange::Delete { key })).await.unwrap();
    assert_eq!(execute(&server, db, "select * from files").await.total, 0);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the servers from compose.yaml"]
async fn notices_a_write_hidden_in_a_function() {
    for db_type in [PostgreSQL, MySQL] {
        let db = "sdb_hidden";
        let server = fixture(db_type, "hidden").await;
        let purge = if db_type == PostgreSQL {
            "create function cleanup() returns int language sql as $$ delete from keyless; select 1 $$"
        } else {
            "create function cleanup() returns int deterministic modifies sql data \
             begin delete from keyless; return 1; end"
        };
        execute(&server, db, purge).await;
        let guarded = |sql: &'static str| server.run(db, "setup", sql, 10, true);
        let count = || async { execute(&server, db, "select * from keyless").await.total };
        assert_eq!(guarded("select * from keyless").await.unwrap().total, 5);
        assert!(matches!(guarded("select cleanup()").await, Err(AppError::ReadOnly { .. })));
        assert_eq!(count().await, 5);
        // The session can write again, also after a transaction that failed.
        execute(&server, db, "begin").await;
        assert!(guarded("select nope").await.is_err());
        execute(&server, db, "rollback").await;
        execute(&server, db, "delete from keyless where a = 1").await;
        assert_eq!(count().await, 4);
        execute(&server, db, "select cleanup()").await;
        assert_eq!(count().await, 0);
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the servers from compose.yaml"]
async fn explains_why_it_cannot_connect() {
    for db_type in [PostgreSQL, MySQL] {
        let wrong = Secrets { password: Some("wrong".into()), ..Secrets::default() };
        let refused = Server::connect(config(db_type), wrong, "/dev/null".into(), None).await;
        assert!(matches!(refused, Err(AppError::Connection { .. })));
        let closed = ConnectionConfig { port: 1, ..config(db_type) };
        assert!(matches!(
            Server::connect(closed, secrets(), "/dev/null".into(), None).await,
            Err(AppError::Connection { .. })
        ));
        // MySQL creates its own certificate, which nobody should trust without being asked.
        let mut verified = config(db_type);
        verified.tls.mode = TlsMode::Verify;
        assert!(Server::connect(verified, secrets(), "/dev/null".into(), None).await.is_err());
    }
    let mut encrypted = config(MySQL);
    encrypted.tls.mode = TlsMode::Require;
    let cipher = execute(&connect(encrypted).await, "", "show status like 'Ssl_cipher'").await;
    assert_ne!(cipher.rows[0][1], cell(""));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the servers from compose.yaml"]
async fn connects_through_ssh() {
    let folder = tempfile::tempdir().unwrap();
    let known_hosts = folder.path().join("known_hosts");
    let secrets = Secrets { ssh_password: Some("secret".into()), ..secrets() };
    for (db_type, host, port) in [(PostgreSQL, "postgres", 5432), (MySQL, "mysql", 3306)] {
        let ssh = SshConfig { host: "127.0.0.1".into(), port: 52222, username: "tunnel".into(), key_file: None };
        let config = ConnectionConfig { host: host.into(), port, ssh: Some(ssh), ..config(db_type) };
        let connect = |trusted: Option<String>| {
            let (config, secrets, known_hosts) = (config.clone(), secrets.clone(), known_hosts.clone());
            async move { Server::connect(config, secrets, known_hosts, trusted.as_deref()).await }
        };
        if db_type == PostgreSQL {
            let Err(AppError::UnknownHost { fingerprint, .. }) = connect(None).await else {
                panic!("a new host has to be confirmed");
            };
            assert!(matches!(connect(Some("SHA256:other".into())).await, Err(AppError::UnknownHost { .. })));
            connect(Some(fingerprint)).await.unwrap();
        }
        // Remembered from now on.
        let (server, info) = connect(None).await.unwrap();
        assert!(!info.version.is_empty());
        assert_eq!(execute(&server, "", "select 1").await.total, 1);
    }
    let line = std::fs::read_to_string(&known_hosts).unwrap();
    let key = line.split_whitespace().last().unwrap().to_owned();
    let forged = line.replace(&key, "AAAAC3NzaC1lZDI1NTE5AAAAIJdD7y3aLq454yWBdwLWbieU1ebz9/cu7/QEXn9OIeZJ");
    std::fs::write(&known_hosts, forged.replace(line.split_whitespace().nth(1).unwrap(), "ssh-ed25519")).unwrap();
    let ssh = SshConfig { host: "127.0.0.1".into(), port: 52222, username: "tunnel".into(), key_file: None };
    let config = ConnectionConfig { host: "postgres".into(), port: 5432, ssh: Some(ssh), ..config(PostgreSQL) };
    let refused = Server::connect(config.clone(), secrets.clone(), known_hosts, None).await.err().unwrap().to_string();
    assert!(refused.contains("changed"), "{refused}");

    // Last, because sshd stops answering for a while after several wrong passwords.
    std::fs::write(folder.path().join("fresh"), line).unwrap();
    let wrong = Secrets { ssh_password: Some("wrong".into()), ..secrets };
    let refused = Server::connect(config, wrong, folder.path().join("fresh"), None).await.err().unwrap().to_string();
    assert!(refused.contains("refused to let tunnel in"), "{refused}");
}

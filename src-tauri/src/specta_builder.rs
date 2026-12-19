use specta_typescript::{BigIntExportBehavior, Typescript};
use tauri::Runtime;
use tauri_specta::{collect_commands, Builder};

use crate::commands::{connections, export, query, rows, settings, structure};

pub fn get_builder<R: Runtime>() -> Builder<R> {
    Builder::<R>::new().commands(collect_commands![
        connections::list_connections,
        connections::save_connection,
        connections::delete_connection,
        connections::test_connection,
        connections::connect,
        connections::disconnect,
        structure::load_catalog,
        structure::object_definition,
        structure::preview_schema_change,
        structure::apply_schema_change,
        rows::fetch_rows,
        rows::count_rows,
        rows::preview_changes,
        rows::apply_changes,
        rows::copy_rows,
        query::run_query,
        query::cancel_query,
        query::explain_query,
        export::export_text,
        export::choose_export_file,
        export::export_file,
        settings::read_settings,
        settings::write_settings,
    ])
}

/// Row counts fit a JavaScript number; values from tables are always text.
pub fn export_bindings<R: Runtime>(builder: &Builder<R>) {
    let language = Typescript::default().bigint(BigIntExportBehavior::Number);
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../tauri-bindings/bindings.ts");
    builder.export(language, path).expect("failed to export TypeScript bindings");
}

#[cfg(test)]
mod tests {
    #[test]
    fn bindings_can_be_exported() {
        super::export_bindings(&super::get_builder::<tauri::Wry>());
    }
}

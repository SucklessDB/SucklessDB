pub mod commands;
pub mod connection_store;
pub mod db;
pub mod error;
#[cfg(target_os = "macos")]
mod menu;
pub mod secrets;
pub mod server;
pub mod shared_types;
pub mod specta_builder;
mod tunnel;

use std::sync::Arc;

use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

use crate::{commands::AppState, connection_store::ConnectionStore, secrets::Keychain, server::Sessions};

pub fn run() {
    let builder = specta_builder::get_builder();

    #[cfg(debug_assertions)]
    specta_builder::export_bindings(&builder);

    let app = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let app = app.menu(menu::build).on_menu_event(menu::on_event);

    app.plugin(tauri_plugin_dialog::init())
        .invoke_handler(builder.invoke_handler())
        .setup(move |app| {
            builder.mount_events(app);

            if cfg!(debug_assertions) {
                app.handle().plugin(tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build())?;
            }

            let handle = app.handle().clone();
            let paths = app.path();
            app.manage(AppState {
                connections: ConnectionStore::open(paths.app_data_dir()?.join("connections.json")),
                secrets: Arc::new(Keychain { service: app.config().identifier.clone() }),
                sessions: Sessions::default(),
                known_hosts: paths.home_dir()?.join(".ssh/known_hosts"),
                ask_where_to_save: Arc::new(move |name, extension| {
                    let mut dialog = handle.dialog().file();
                    if let Some(window) = handle.get_webview_window("main") {
                        dialog = dialog.set_parent(&window);
                    }
                    let path = dialog
                        .set_file_name(format!("{name}.{extension}"))
                        .add_filter(extension.to_uppercase(), &[extension])
                        .blocking_save_file()?;
                    path.into_path().ok()
                }),
                export_path: Default::default(),
                settings: paths.home_dir()?.join(".config/sucklessdb/settings.json"),
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

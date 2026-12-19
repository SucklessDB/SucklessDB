use tauri::{
    menu::{Menu, MenuEvent, MenuItem},
    AppHandle, Manager, Runtime,
};

const QUIT: &str = "quit";

/// The default menu, except for Quit. The usual one ends the app at once, this one closes the window,
/// so the page can ask about unsaved changes first.
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    let items = menu.items()?;
    if let Some(own) = items.first().and_then(|item| item.as_submenu()) {
        if let Some(last) = own.items()?.len().checked_sub(1) {
            own.remove_at(last)?;
        }
        let title = format!("Quit {}", app.package_info().name);
        own.append(&MenuItem::with_id(app, QUIT, title, true, Some("Cmd+Q"))?)?;
    }
    Ok(menu)
}

pub fn on_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    if event.id() != QUIT {
        return;
    }
    let windows = app.webview_windows();
    if windows.is_empty() {
        app.exit(0);
    }
    for window in windows.values() {
        if let Err(error) = window.close() {
            log::error!("The window did not close: {error}");
        }
    }
}

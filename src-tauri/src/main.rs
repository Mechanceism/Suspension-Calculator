//! The desktop app (round 35): a window with the same page as the browser version, and what a page can't do itself:
//! files (files.rs), the data folder (data.rs), the design library's folder (library.rs), what the browser version keeps (carry.rs), the aero runner (aero.rs), updates.

// No console window behind the app (release builds on Windows).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod aero;
mod carry;
mod data;
mod files;
mod library;
mod engine;

use tauri::{webview::NewWindowResponse, Manager, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

fn main() {
    tauri::Builder::default()
        // One app at a time: a second start brings the first to the front. (Two would hold the live links' one place.)
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(files::Files::default())
        .manage(engine::Jobs::default())
        .setup(|app| {
            let conf = app.config().app.windows.first().expect("the window's settings (tauri.conf.json)").clone();
            let handle = app.handle().clone();
            WebviewWindowBuilder::from_config(app.handle(), &conf)?
                // The page's own windows (a panel popped out) are blank ones it fills itself; a link goes to the browser.
                .on_new_window(move |url, _| {
                    if matches!(url.scheme(), "http" | "https") && url.host_str() != Some("tauri.localhost") {
                        let _ = handle.opener().open_url(url.as_str(), None::<&str>);
                        NewWindowResponse::Deny
                    } else {
                        NewWindowResponse::Allow
                    }
                })
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            files::projects_list,
            files::project_open,
            files::project_read,
            files::project_write,
            files::project_save_as,
            files::project_save_named,
            files::project_forget,
            files::snapshot_save,
            files::export_save,
            data::data_folder,
            data::data_use,
            data::data_move,
            data::data_open,
            data::settings_read,
            data::settings_write,
            library::library_folder,
            library::library_set,
            library::library_write,
            library::library_files,
            library::library_file,
            carry::carry_browser,
            carry::carry_stop,
            aero::aero_state,
            aero::aero_start,
            aero::aero_folder,
            engine::sim_start,
            engine::sim_stop,
            engine::sim_stop_all,
        ])
        .run(tauri::generate_context!())
        .expect("the app window could not be opened");
}

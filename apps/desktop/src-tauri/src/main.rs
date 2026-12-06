#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod harness;
mod singing;
mod storage;
use tauri::Manager;
fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let db = storage::Database(dir.join("studio.sqlite3"));
            db.init().map_err(std::io::Error::other)?;
            app.manage(db);
            Ok(())
        })
        .manage(harness::Jobs::default())
        .manage(singing::SingingJob::default())
        .invoke_handler(tauri::generate_handler![
            storage::list_works,
            storage::save_work,
            storage::list_profiles,
            storage::save_profile,
            harness::run_model,
            harness::list_model_history,
            harness::list_model_conversations,
            harness::cancel_model,
            singing::render_singing,
            singing::load_singing,
            singing::cancel_singing,
            singing::list_singing_voices,
            singing::import_singing_voice
        ])
        .run(tauri::generate_context!())
        .expect("启动音乐工作室失败");
}

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod harness;
mod singing;
mod storage;
mod voice_analysis;
use tauri::Manager;
#[tauri::command]
fn open_lyric_source(url: String) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let url = tauri::Url::parse(&url).map_err(|_| "歌词来源地址无效。")?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(
            url.host_str(),
            Some("y.qq.com" | "www.kugou.com" | "www.youtube.com" | "www.bilibili.com")
        )
    {
        return Err("此歌词来源不受支持。".into());
    }
    let open: Vec<u16> = "open".encode_utf16().chain([0]).collect();
    let target: Vec<u16> = url.as_str().encode_utf16().chain([0]).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            open.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        return Err("无法打开本机默认浏览器。".into());
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let db = storage::Database {
                path: dir.join("studio.sqlite3"),
                identifier: app.config().identifier.clone(),
            };
            db.init().map_err(std::io::Error::other)?;
            app.manage(db);
            Ok(())
        })
        .manage(harness::Jobs::default())
        .manage(singing::SingingJob::default())
        .manage(voice_analysis::AnalysisJob::default())
        .invoke_handler(tauri::generate_handler![
            open_lyric_source,
            storage::list_works,
            storage::list_record_page,
            storage::save_work,
            storage::delete_work,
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
            voice_analysis::analyze_voice,
            voice_analysis::cancel_voice_analysis,
            singing::delete_singing_voice,
            singing::import_singing_voice
        ])
        .run(tauri::generate_context!())
        .expect("启动音乐工作室失败");
}

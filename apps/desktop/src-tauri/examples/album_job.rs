//! File-based batch entry point using the same native commands as the desktop studio.
#[path = "../src/harness.rs"]
mod harness;
#[path = "../src/singing.rs"]
mod singing;
#[path = "../src/storage.rs"]
mod storage;
use serde_json::{json, Value};
use std::{
    env, fs,
    path::{Path, PathBuf},
};
use tauri::{ipc::Channel, Manager};
use uuid::Uuid;

async fn run(app: tauri::AppHandle, input: &Path) -> Result<Value, String> {
    let db = app.state::<storage::Database>();
    let request: Value =
        serde_json::from_slice(&fs::read(input).map_err(storage::err)?).map_err(storage::err)?;
    let id = request["workId"]
        .as_str()
        .ok_or("missing workId")?
        .to_owned();
    match request["action"].as_str() {
        Some("lyrics") | Some("score") => {
            let profiles = storage::list_profiles(db.clone())?;
            let profile = profiles.iter().find(|entry| entry.active).or_else(|| profiles.first())
                .ok_or("未配置模型")?;
            let kind = if request["action"] == "lyrics" {
                "words"
            } else {
                "notes"
            };
            let scope =
                serde_json::from_value(json!({"workId":id,"kind":kind})).map_err(storage::err)?;
            let prompt = request["prompt"]
                .as_str()
                .ok_or("missing prompt")?
                .to_owned();
            let reply = harness::run_model(
                app.clone(),
                app.state(),
                db,
                Uuid::new_v4().to_string(),
                profile.profile.id.clone(),
                None,
                prompt,
                Some(scope),
                Some(false),
                Channel::new(|_| Ok(())),
            )
            .await?;
            Ok(json!({"reply":reply}))
        }
        Some("sing") => {
            let duration = request["durationMs"].as_u64().ok_or("missing durationMs")?;
            let segments =
                serde_json::from_value(request["segments"].clone()).map_err(storage::err)?;
            let options =
                serde_json::from_value(request["options"].clone()).map_err(storage::err)?;
            let track = singing::render_singing(
                app.clone(),
                app.state(),
                id,
                duration.try_into().map_err(storage::err)?,
                segments,
                options,
                Channel::new(|_| {
                    eprintln!("歌声合成进度更新");
                    Ok(())
                }),
            )
            .await?;
            serde_json::to_value(track).map_err(storage::err)
        }
        Some("save") => {
            let work = request["work"].clone();
            if work["id"] != id {
                return Err("作品 ID 不一致".into());
            }
            storage::save_work(db, work)?;
            Ok(json!({"saved":id}))
        }
        _ => Err("未知批处理任务".into()),
    }
}

fn main() {
    let args: Vec<_> = env::args_os().skip(1).map(PathBuf::from).collect();
    assert_eq!(args.len(), 2, "album_job REQUEST.json RESPONSE.json");
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    tauri::Builder::default()
        .manage(harness::Jobs::default())
        .manage(singing::SingingJob::default())
        .setup(move |app| {
            let dir = app.path().app_data_dir()?;
            fs::create_dir_all(&dir)?;
            let db = storage::Database {
                path: dir.join("studio.sqlite3"),
                identifier: app.config().identifier.clone(),
            };
            db.init().map_err(std::io::Error::other)?;
            app.manage(db);
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let result = run(handle.clone(), &args[0]).await;
                let code = if result.is_ok() { 0 } else { 1 };
                let value = result.unwrap_or_else(|e| json!({"error":e}));
                let saved = fs::write(&args[1], serde_json::to_vec(&value).unwrap());
                handle.exit(if saved.is_ok() { code } else { 1 });
            });
            Ok(())
        })
        .run(context)
        .expect("无法启动音乐工作室批处理");
}

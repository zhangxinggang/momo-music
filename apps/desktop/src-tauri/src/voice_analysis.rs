use crate::storage::{err, Result};
use serde_json::Value;
use std::{fs, process::Stdio, sync::Mutex};
use tauri::{Manager, State};
use tokio::{process::Command, sync::watch};

#[derive(Default)]
pub struct AnalysisJob(Mutex<Option<watch::Sender<bool>>>);

#[tauri::command]
pub fn cancel_voice_analysis(job: State<AnalysisJob>) -> Result<()> {
    if let Some(sender) = job.0.lock().map_err(err)?.as_ref() {
        let _ = sender.send(true);
    }
    Ok(())
}

#[tauri::command]
pub async fn analyze_voice(
    app: tauri::AppHandle,
    job: State<'_, AnalysisJob>,
    wav: Vec<u8>,
    separate: bool,
    auto: bool,
) -> Result<Value> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(err)?
        .join("singing/analysis");
    if !dir.join("ready").is_file() {
        return Err("请先运行 pnpm voice:prepare 安装本机音色分析组件。".into());
    }
    if !(96044..=1440044).contains(&wav.len())
        || !wav.starts_with(b"RIFF")
        || &wav[8..12] != b"WAVE"
        || &wav[24..28] != 24000u32.to_le_bytes()
        || &wav[20..24] != [1, 0, 1, 0]
        || &wav[34..36] != [16, 0]
    {
        return Err("请提供 2–30 秒的单声道清唱。".into());
    }
    let scratch = tempfile::tempdir_in(&dir).map_err(err)?;
    let input = scratch.path().join("input.wav");
    let script = scratch.path().join("analyze.py");
    fs::write(&input, wav).map_err(err)?;
    fs::write(
        &script,
        include_str!("../../../../scripts/analyze-voice.py"),
    )
    .map_err(err)?;
    let mut command = Command::new(dir.join("venv/Scripts/python.exe"));
    command
        .arg("-I")
        .arg(script)
        .arg(input)
        .arg(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    if separate {
        command.arg("--separate");
    }
    if auto {
        command.arg("--auto");
    }
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let (cancel, mut cancelled) = watch::channel(false);
    {
        let mut active = job.0.lock().map_err(err)?;
        if active.is_some() {
            return Err("已有音色正在分析。".into());
        }
        *active = Some(cancel);
    }
    let output = tokio::select! {
        result = command.output() => result.map_err(err),
        _ = cancelled.changed() => Err("已取消音色分析。".into()),
    };
    job.0.lock().map_err(err)?.take();
    let output = output?;
    if !output.status.success() {
        return Err("本机音色分析失败，请检查模型或重新运行 pnpm voice:prepare。".into());
    }
    let data: Value = serde_json::from_slice(&output.stdout).map_err(err)?;
    if let Some(error) = data["error"].as_str() {
        return Err(error.into());
    }
    Ok(data)
}

use crate::storage::{err, resolve_model, Database, Profile, Result, TestModel};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader as BufReaderSync, Read},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tauri::{ipc::Channel, Manager, State};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::oneshot,
};
use uuid::Uuid;

#[derive(Default)]
pub struct Jobs {
    active: Mutex<HashMap<String, oneshot::Sender<()>>>,
    runtime: tokio::sync::OnceCell<PathBuf>,
}
fn prepare(app: &tauri::AppHandle) -> Result<PathBuf> {
    let path = app
        .path()
        .resource_dir()
        .map_err(err)?
        .join("runtime/harness.zip");
    let mut zip = zip::ZipArchive::new(fs::File::open(path).map_err(err)?).map_err(err)?;
    let mut manifest = String::new();
    zip.by_name("runtime.json")
        .map_err(err)?
        .read_to_string(&mut manifest)
        .map_err(err)?;
    let info: Value = serde_json::from_str(&manifest).map_err(err)?;
    if info["hostProtocolRange"] != "1.x"
        || !info["files"]["plugins/momo-host-bridge/model-policy.mjs"].is_string()
    {
        return Err("请使用 momo-base 构建的 Harness 运行包".into());
    }
    let id = info["bundleId"].as_str().ok_or("运行包缺少版本")?;
    if !id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
    {
        return Err("运行包版本无效".into());
    }
    let parent = app.path().app_cache_dir().map_err(err)?.join("runners");
    fs::create_dir_all(&parent).map_err(err)?;
    let dest = parent.join(id);
    if dest.join("ready").is_file() {
        return Ok(dest);
    }
    let temp = tempfile::tempdir_in(parent).map_err(err)?;
    zip.extract(temp.path()).map_err(err)?;
    fs::write(temp.path().join("ready"), id).map_err(err)?;
    if let Err(e) = fs::rename(temp.path(), &dest) {
        if !dest.join("ready").is_file() {
            return Err(err(e));
        }
    }
    Ok(dest)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    work_id: String,
    kind: String,
}

impl Conversation {
    fn location(&self, db: &Database) -> Result<(PathBuf, Uuid)> {
        let id = Uuid::parse_str(&self.work_id).map_err(|_| "作品 ID 无效")?;
        if !matches!(self.kind.as_str(), "notes" | "words") {
            return Err("创作对话类型无效".into());
        }
        let app_dir = db.path.parent().ok_or("应用数据目录不可用")?;
        Ok((app_dir.join("harness").join(id.to_string()).join(&self.kind), id))
    }
}

fn session_file(root: &Path, id: Uuid) -> std::io::Result<Option<PathBuf>> {
    let scopes = match fs::read_dir(root) {
        Ok(scopes) => scopes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let name = id.to_string();
    for scope in scopes {
        let candidate = scope?.path().join(&name).join("session.v4.jsonl");
        if candidate.is_file() {
            return Ok(Some(candidate));
        }
    }
    Ok(None)
}

// A resumed momo-base session restores its original model. Keep each endpoint's
// context isolated even if a saved profile is edited in place.
fn model_sessions(root: &Path, profile: &Profile) -> PathBuf {
    let identity = json!([profile.id, profile.api_protocol, profile.api_url, profile.model]);
    let digest = Sha256::digest(identity.to_string().as_bytes());
    let suffix: String = digest[..12].iter().map(|byte| format!("{byte:02x}")).collect();
    root.join(format!("sessions-{suffix}"))
}

fn history_files(root: &Path, id: Uuid) -> Result<Vec<PathBuf>> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(err(e)),
    };
    let mut files = Vec::new();
    for entry in entries {
        let entry = entry.map_err(err)?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        // Keep the previous, unscoped logs visible without sending them to a new provider.
        if name == "sessions" || name.starts_with("sessions-") {
            if let Some(path) = session_file(&entry.path(), id).map_err(err)? {
                files.push(path);
            }
        }
    }
    Ok(files)
}

#[derive(Serialize)]
pub struct HistoryTurn {
    #[serde(skip)]
    time: u64,
    prompt: String,
    reply: String,
    reason: String,
}

fn text_blocks(value: &Value) -> String {
    value.as_array().into_iter().flatten()
        .filter(|block| block["type"] == "text")
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>().join("")
}

fn read_history(root: &Path, id: Uuid) -> Result<Vec<HistoryTurn>> {
    let mut history = Vec::new();
    for path in history_files(root, id)? {
        history.extend(read_session(&path)?);
    }
    history.sort_by_key(|turn| turn.time);
    Ok(history)
}

fn read_session(path: &Path) -> Result<Vec<HistoryTurn>> {
    let file = BufReaderSync::new(fs::File::open(path).map_err(err)?);
    let mut history: Vec<HistoryTurn> = Vec::new();
    for line in file.lines() {
        let line = line.map_err(err)?;
        let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
        let data = &event["data"];
        match event["type"].as_str() {
            Some("user/message") if data["source"]["kind"] == "user" => {
                let prompt = text_blocks(&data["content"]);
                let time = event["time"].as_u64().unwrap_or_default();
                history.push(HistoryTurn { time, prompt, reply: String::new(), reason: String::new() });
            }
            Some("assistant/message") => {
                if let Some(turn) = history.last_mut() {
                    let text = text_blocks(&data["message"]["content"]);
                    if !turn.reply.is_empty() && !text.is_empty() {
                        turn.reply.push('\n');
                    }
                    turn.reply.push_str(&text);
                }
            }
            Some("turn/end") => {
                if let Some(turn) = history.last_mut() {
                    turn.reason = data["reason"]["kind"].as_str().unwrap_or_default().into();
                }
            }
            _ => {}
        }
    }
    Ok(history)
}

#[tauri::command]
pub async fn list_model_history(db: State<'_, Database>, work_id: String) -> Result<Value> {
    let notes = Conversation { work_id: work_id.clone(), kind: "notes".into() };
    let words = Conversation { work_id, kind: "words".into() };
    let (notes_root, id) = notes.location(&db)?;
    let (words_root, _) = words.location(&db)?;
    tauri::async_runtime::spawn_blocking(move || Ok(json!({
        "notes": read_history(&notes_root, id)?,
        "words": read_history(&words_root, id)?
    }))).await.map_err(err)?
}

#[tauri::command]
pub async fn list_model_conversations(db: State<'_, Database>) -> Result<Vec<Value>> {
    let db = db.inner().clone();
    let root = db.path.parent().ok_or("应用数据目录不可用")?.join("harness");
    tauri::async_runtime::spawn_blocking(move || {
        let projects = match fs::read_dir(root) {
            Ok(projects) => projects,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(err(e)),
        };
        let connection = db.open()?;
        let mut results = Vec::new();
        for project in projects {
            let project = project.map_err(err)?;
            let Ok(id) = project.file_name().to_string_lossy().parse::<Uuid>() else { continue };
            let work_id = id.to_string();
            let title = connection.query_row(
                "SELECT title FROM works WHERE id=?1",
                [&work_id],
                |row| row.get::<_, String>(0),
            ).optional().map_err(err)?;
            for kind in ["notes", "words"] {
                let files = history_files(&project.path().join(kind), id)?;
                let Some(updated) = files.iter().map(|file| fs::metadata(file)?.modified())
                    .collect::<std::io::Result<Vec<_>>>().map_err(err)?.into_iter().max()
                    else { continue };
                results.push((updated, json!({
                    "workId":work_id, "title":title, "kind":kind,
                })));
            }
        }
        results.sort_by_key(|(updated, _)| std::cmp::Reverse(*updated));
        Ok(results.into_iter().map(|(_, data)| data).collect())
    }).await.map_err(err)?
}

async fn invoke_runner(
    bundle: &Path,
    profile: Profile,
    key: String,
    prompt: String,
    output: &Channel<Value>,
    conversation: Option<(PathBuf, Uuid)>,
    enable_thinking: Option<bool>,
    cancelled: &mut oneshot::Receiver<()>,
) -> Result<String> {
    let scratch = tempfile::tempdir().map_err(err)?;
    let home = scratch.path();
    let (session_root, cwd, session_id) = match conversation {
        Some((root, id)) => (model_sessions(&root, &profile), root.join("workspace"), id),
        None => (home.join("sessions"), home.to_path_buf(), Uuid::new_v4()),
    };
    fs::create_dir_all(&cwd).map_err(err)?;
    let resume = session_file(&session_root, session_id).map_err(err)?.is_some();
    let profile_dir = home.join("profiles/momo");
    fs::create_dir_all(&profile_dir).map_err(err)?;
    fs::copy(
        bundle.join("profile/package.json"),
        profile_dir.join("package.json"),
    )
    .map_err(err)?;
    let plugin = bundle.join("plugins");
    let bridge = plugin.join("momo-host-bridge/index.mjs");
    let credentials = plugin.join("momo-model-credentials/index.mjs");
    let patch = fs::read_to_string(bundle.join("profile/cordis.patch.yml"))
        .map_err(err)?
        .replace(
            "'__MOMO_BRIDGE_PLUGIN__'",
            &serde_json::to_string(&bridge).map_err(err)?,
        )
        .replace(
            "'__MOMO_CREDENTIAL_PLUGIN__'",
            &serde_json::to_string(&credentials).map_err(err)?,
        );
    fs::write(profile_dir.join("cordis.patch.yml"), patch).map_err(err)?;
    let info: Value = serde_json::from_slice(&fs::read(bundle.join("runtime.json")).map_err(err)?)
        .map_err(err)?;
    let mut cmd = Command::new(bundle.join("node.exe"));
    cmd.arg(bundle.join("node_modules/@deepseek-ai/dsh/lib/bin.js"))
        .args(["--profile", "momo"])
        .current_dir(bundle)
        .env("DSH_HOME", home)
        .env("MOMO_SESSION_ROOT", &session_root)
        .env("MOMO_PLUGIN_ROOT", plugin)
        .env("MOMO_BRIDGE_PLUGIN", bridge)
        .env("MOMO_CREDENTIAL_PLUGIN", credentials)
        .env(
            "MOMO_BUNDLE_ID",
            info["bundleId"].as_str().unwrap_or_default(),
        )
        .env(
            "MOMO_CORE_VERSION",
            info["coreVersion"].as_str().unwrap_or_default(),
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd.spawn().map_err(err)?;
    let mut input = child.stdin.take().ok_or("无法打开 Harness 输入")?;
    let mut lines = BufReader::new(child.stdout.take().ok_or("无法打开 Harness 输出")?).lines();
    let mut model = json!({"id":profile.id,"model":profile.model,"apiUrl":profile.api_url,"apiProtocol":profile.api_protocol,"apiKey":key});
    if let Some(enabled) = enable_thinking {
        model["chatParams"] = json!({"enableThinking": enabled});
    }
    let run_id = Uuid::new_v4();
    let start = json!({"id":"run","method":"start","params":{
        "runId":run_id.to_string(),"sessionId":session_id.to_string(),"resume":resume,"hasNativeHistory":resume,
        "agentId":"default","modeId":"ask","model":model,"cwd":cwd,"prompt":prompt,
        "instructions":"完成音乐任务。只输出一个符合要求的 JSON 对象，不添加说明、Markdown 或代码围栏。",
        "tools":[],"attachments":[]
    }});
    input
        .write_all(b"{\"id\":\"hello\",\"method\":\"describe\",\"params\":{}}\n")
        .await
        .map_err(err)?;
    let mut answer = String::new();
    let mut model_not_found = false;
    let mut started = false;
    let mut cancel_deadline = None;
    let outcome = loop {
        let line = tokio::select! {
            line = lines.next_line() => line.map_err(err)?.ok_or("Harness 提前退出")?,
            _ = &mut *cancelled, if cancel_deadline.is_none() => {
                if !started { break Err("已取消生成".into()); }
                let cancel = json!({"id":"cancel","method":"cancel","params":{"runId":run_id.to_string()}});
                input.write_all(format!("{cancel}\n").as_bytes()).await.map_err(err)?;
                cancel_deadline = Some(tokio::time::Instant::now() + Duration::from_secs(3));
                continue;
            }
            _ = wait_for_cancel_flush(cancel_deadline) => break Err("已取消生成".into()),
        };
        let frame: Value = serde_json::from_str(&line).map_err(|_| "Harness 协议数据无效")?;
        if frame.get("error").is_some() {
            break Err("Harness 请求失败，请检查模型配置".into());
        }
        if frame["id"] == "hello" {
            let descriptor = &frame["result"];
            if descriptor["protocolVersion"] != "1.0" || descriptor["bundleId"] != info["bundleId"]
                || descriptor["coreVersion"] != info["coreVersion"]
                || !descriptor["capabilities"].as_array().is_some_and(|caps| {
                    ["stream", "cancel", "resume"].iter().all(|name| caps.iter().any(|cap| cap == name))
                })
            {
                break Err("Harness 协议版本不兼容".into());
            }
            input
                .write_all(format!("{start}\n").as_bytes())
                .await
                .map_err(err)?;
            started = true;
        } else if frame.get("method").is_some() {
            let denied =
                json!({"id":frame["id"],"error":{"message":"Music tasks do not use host tools"}});
            input
                .write_all(format!("{denied}\n").as_bytes())
                .await
                .map_err(err)?;
        } else {
            let event = &frame["event"];
            let payload = &event["payload"];
            match event["type"].as_str() {
                Some("run.started") => send_output(output, json!({"type":"waiting"})),
                Some("assistant.delta") => {
                    if let Some(text) = payload["text"].as_str() {
                        send_output(output, json!({"type":"delta","text":text}));
                    }
                }
                Some("thinking.delta") => send_output(output, json!({"type":"thinking"})),
                Some("assistant.abandoned") => send_output(output, json!({"type":"reset"})),
                Some("runtime.event") if event["payload"]["nativeType"] == "turn/end" => {
                    // The bridge may omit the provider code from the final run.failed frame.
                    let failure = &event["payload"]["data"]["reason"]["error"];
                    model_not_found = failure["message"].as_str().is_some_and(|message|
                        message.contains("model_not_found") || message.contains("Model not exist"));
                }
                Some("assistant.commit") => {
                    answer = event["payload"]["content"]
                        .as_str()
                        .unwrap_or_default()
                        .into()
                }
                Some("run.completed" | "run.failed" | "run.cancelled") if cancel_deadline.is_some() => {
                    break Err("已取消生成".into());
                }
                Some("run.completed") => {
                    break if answer.is_empty() {
                        Err("模型未返回正文".into())
                    } else {
                        Ok(answer)
                    }
                }
                Some("run.failed") if model_not_found => {
                    break Err(format!("服务商未识别模型 ID「{}」。请核对服务商提供的完整模型 ID。", profile.model))
                }
                Some("run.failed" | "run.cancelled") => {
                    break Err(event["payload"]["message"]
                        .as_str()
                        .unwrap_or("模型调用失败或已取消")
                        .into())
                }
                _ => {}
            }
        }
    };
    let _ = child.kill().await;
    outcome
}

async fn wait_for_cancel_flush(deadline: Option<tokio::time::Instant>) {
    if let Some(deadline) = deadline {
        tokio::time::sleep_until(deadline).await;
    } else {
        std::future::pending::<()>().await;
    }
}

fn send_output(output: &Channel<Value>, event: Value) {
    let _ = output.send(event);
}

#[tauri::command]
pub async fn run_model(
    app: tauri::AppHandle,
    jobs: State<'_, Jobs>,
    db: State<'_, Database>,
    request_id: String,
    model_profile_id: String,
    test: Option<TestModel>,
    prompt: String,
    conversation: Option<Conversation>,
    enable_thinking: Option<bool>,
    output: Channel<Value>,
) -> Result<String> {
    if test.is_some() && (conversation.is_some() || prompt != r#"返回 {"ok":true}"#) {
        return Err("临时配置仅用于测试连接".into());
    }
    let (profile, key) = resolve_model(&db, &model_profile_id, test)?;
    if key.trim().is_empty() {
        return Err("请在模型设置中填写 API Key".into());
    }
    let conversation = conversation.map(|scope| scope.location(&db)).transpose()?;
    let (cancel, mut cancelled) = oneshot::channel();
    jobs.active
        .lock()
        .map_err(err)?
        .insert(request_id.clone(), cancel);
    let operation = async {
        let preparing = jobs.runtime.get_or_try_init(|| async {
            tauri::async_runtime::spawn_blocking(move || prepare(&app)).await.map_err(err)?
        });
        let bundle = tokio::select! {
            result = preparing => result?,
            _ = &mut cancelled => return Err("已取消生成".into()),
        };
        tokio::time::timeout(Duration::from_secs(180),
            invoke_runner(bundle, profile, key, prompt, &output, conversation, enable_thinking, &mut cancelled)
        ).await.unwrap_or_else(|_| Err("模型调用超时".into()))
    };
    let result = operation.await;
    jobs.active.lock().map_err(err)?.remove(&request_id);
    result
}
#[tauri::command]
pub fn cancel_model(jobs: State<Jobs>, request_id: String) -> Result<()> {
    if let Some(tx) = jobs.active.lock().map_err(err)?.remove(&request_id) {
        let _ = tx.send(());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, net::TcpListener};

    // Exercise both the real momo-base bridge and our session layout without contacting a provider.
    #[test]
    #[ignore = "requires the Windows momo-base distribution"]
    fn switch_models_in_a_resumed_session() {
        let bundle = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../node_modules/@momo/harness/dist").canonicalize().unwrap();
        let temp = tempfile::tempdir().unwrap();
        let session_id = Uuid::new_v4();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            for id in ["a", "b", "a"] {
                let (stream, _) = listener.accept().unwrap();
                let mut reader = BufReaderSync::new(stream);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert!(reader.read_line(&mut headers).unwrap() > 0);
                }
                let headers = headers.to_lowercase();
                assert!(headers.contains(&format!("authorization: bearer key-{id}\r\n")));
                let size = headers.lines().find_map(|line| line.strip_prefix("content-length: "))
                    .unwrap().parse().unwrap();
                let mut body = vec![0; size];
                reader.read_exact(&mut body).unwrap();
                let request: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(request["model"], format!("model-{id}"));
                let data = json!({
                    "id":"local","object":"chat.completion.chunk","model":request["model"],
                    "choices":[{"index":0,"delta":{"role":"assistant","content":format!("answer-{id}")},"finish_reason":"stop"}]
                });
                write!(reader.into_inner(), "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {data}\n\ndata: [DONE]\n\n").unwrap();
            }
        });
        tauri::async_runtime::block_on(async {
            for id in ["a", "b", "a"] {
                let profile = Profile {
                    id: id.into(), name: id.into(), api_protocol: "openai".into(),
                    api_url: format!("http://{address}/v1"), model: format!("model-{id}"),
                };
                let (_tx, mut rx) = oneshot::channel();
                let output = Channel::new(|_| Ok(()));
                let result = tokio::time::timeout(Duration::from_secs(100), invoke_runner(
                    &bundle, profile, format!("key-{id}"), format!("prompt-{id}"), &output,
                    Some((temp.path().to_owned(), session_id)), None, &mut rx,
                )).await.unwrap().unwrap();
                assert_eq!(result, format!("answer-{id}"));
            }
        });
        server.join().unwrap();
        assert_eq!(history_files(temp.path(), session_id).unwrap().len(), 2);
        let history = read_history(temp.path(), session_id).unwrap();
        assert_eq!(history.len(), 3);
        assert_eq!(history[0].reply, "answer-a");
        assert_eq!(history[1].reply, "answer-b");
        assert_eq!(history[2].reply, "answer-a");
    }
}

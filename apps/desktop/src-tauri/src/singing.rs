use crate::storage::{err, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
};
use tauri::{
    ipc::{Channel, Response},
    Manager, State,
};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
    sync::watch,
};
use uuid::Uuid;

#[derive(Default)]
pub struct SingingJob(Mutex<Option<watch::Sender<bool>>>);

#[derive(Serialize)]
pub struct SingingVoice {
    id: String,
    name: String,
    kind: &'static str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SingingOptions {
    voice: String,
    #[serde(default)]
    precision: Option<String>,
    steps: u32,
    guidance: f32,
    pitch_shift: i32,
    seed: u32,
    threads: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VocalTrack {
    id: String,
    voice_name: String,
    duration_ms: u32,
}

const BUILTIN_VOICES: [(&str, &str, &[u8], &[u8]); 2] = [
    (
        "female",
        "清亮女声",
        include_bytes!("../assets/singing/female.wav"),
        include_bytes!("../assets/singing/female.json"),
    ),
    (
        "male",
        "沉静男声",
        include_bytes!("../assets/singing/male.wav"),
        include_bytes!("../assets/singing/male.json"),
    ),
];

fn singing_dir(app: &tauri::AppHandle) -> Result<PathBuf> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(err)?
        .join("singing"))
}

fn has_voice(path: &Path) -> bool {
    path.join("reference.wav").is_file() && path.join("reference.json").is_file()
}

#[tauri::command]
pub fn list_singing_voices(app: tauri::AppHandle) -> Result<Vec<SingingVoice>> {
    let dir = singing_dir(&app)?;
    let mut voices: Vec<_> = BUILTIN_VOICES
        .iter()
        .map(|(id, name, _, _)| SingingVoice {
            id: (*id).into(),
            name: (*name).into(),
            kind: id,
        })
        .collect();
    if has_voice(&dir)
        && fs::read(dir.join("reference.wav")).ok().as_deref() != Some(BUILTIN_VOICES[0].2)
    {
        voices.push(SingingVoice {
            id: "default".into(),
            name: "本机参考音色".into(),
            kind: "custom",
        });
    }
    let imported_start = voices.len();
    if let Ok(entries) = fs::read_dir(dir.join("voices")) {
        for entry in entries.flatten() {
            let id = entry.file_name().to_string_lossy().into_owned();
            if Uuid::parse_str(&id).is_ok() && has_voice(&entry.path()) {
                let Ok(name) = fs::read_to_string(entry.path().join("name.txt")) else {
                    continue;
                };
                voices.push(SingingVoice {
                    id,
                    name,
                    kind: "custom",
                });
            }
        }
    }
    voices[imported_start..].sort_by(|a, b| a.name.cmp(&b.name));
    Ok(voices)
}

#[tauri::command]
pub fn import_singing_voice(
    app: tauri::AppHandle,
    name: String,
    wav: Vec<u8>,
    metadata: String,
) -> Result<SingingVoice> {
    let name = name.trim();
    let parsed: Value =
        serde_json::from_str(&metadata).map_err(|_| "参考音色标注需要 SoulX-Singer JSON。")?;
    if name.is_empty()
        || name.chars().count() > 80
        || wav.len() > 10_000_000
        || metadata.len() > 1_000_000
        || !is_wav(&wav)
        || !parsed.as_array().is_some_and(|items| {
            !items.is_empty()
                && items.iter().all(|item| {
                    item["time"]
                        .as_array()
                        .is_some_and(|time| time.len() == 2 && time.iter().all(Value::is_number))
                        && ["phoneme", "duration", "note_pitch", "note_type"]
                            .iter()
                            .all(|key| item[*key].is_string())
                })
        })
    {
        return Err("请选择可用的参考 WAV 和对应的 SoulX-Singer 标注。".into());
    }
    let voices = singing_dir(&app)?.join("voices");
    fs::create_dir_all(&voices).map_err(err)?;
    let staging = tempfile::tempdir_in(&voices).map_err(err)?;
    fs::write(staging.path().join("reference.wav"), wav).map_err(err)?;
    fs::write(staging.path().join("reference.json"), metadata).map_err(err)?;
    fs::write(staging.path().join("name.txt"), name).map_err(err)?;
    let id = Uuid::new_v4().to_string();
    fs::rename(staging.path(), voices.join(&id)).map_err(err)?;
    Ok(SingingVoice {
        id,
        name: name.into(),
        kind: "custom",
    })
}

fn is_wav(bytes: &[u8]) -> bool {
    bytes.len() > 44 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WAVE"
}

fn takes_dir(app: &tauri::AppHandle, work_id: &str) -> Result<PathBuf> {
    let id = Uuid::parse_str(work_id).map_err(|_| "作品 ID 无效。")?;
    Ok(singing_dir(app)?.join("takes").join(id.to_string()))
}

#[tauri::command]
pub async fn load_singing(
    app: tauri::AppHandle,
    work_id: String,
    take_id: String,
) -> Result<Response> {
    if take_id.len() != 16 || !take_id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("人声轨 ID 无效。".into());
    }
    let wav = fs::read(takes_dir(&app, &work_id)?.join(format!("{take_id}.wav")))
        .map_err(|_| "本机找不到这条人声轨，请回创造页重新合成。")?;
    if !is_wav(&wav) {
        return Err("人声轨文件损坏，请回创造页重新合成。".into());
    }
    Ok(Response::new(wav))
}

fn pad_score_wave(wav: &mut Vec<u8>, duration_ms: u32, rests: &[(u64, u64)]) -> Result<()> {
    // The pinned engine writes a 44-byte RIFF header for interleaved PCM16.
    if !is_wav(wav)
        || &wav[12..20] != b"fmt \x10\0\0\0"
        || &wav[20..22] != b"\x01\0"
        || &wav[34..36] != b"\x10\0"
        || &wav[36..40] != b"data"
    {
        return Err("歌声引擎没有生成可用的 PCM WAV。".into());
    }
    let rate = u32::from_le_bytes(wav[24..28].try_into().unwrap());
    let block = u16::from_le_bytes(wav[32..34].try_into().unwrap());
    if !(8_000..=96_000).contains(&rate) || !matches!(block, 2 | 4) {
        return Err("歌声引擎生成的采样格式有误。".into());
    }
    let pcm_size =
        ((u64::from(rate) * u64::from(duration_ms) + 500) / 1000) as usize * usize::from(block);
    wav.resize(44 + pcm_size, 0);
    wav[4..8].copy_from_slice(&((36 + pcm_size) as u32).to_le_bytes());
    wav[40..44].copy_from_slice(&(pcm_size as u32).to_le_bytes());
    let block = usize::from(block);
    let ramp = (rate * 35 / 1000) as usize;
    for &(start, end) in rests {
        let first = (start * u64::from(rate) / 1000) as usize;
        let last = ((end * u64::from(rate) / 1000) as usize).min(pcm_size / block);
        if last <= first || end - start < 120 {
            continue;
        }
        for (index, frame) in wav[44 + first * block..44 + last * block]
            .chunks_exact_mut(block)
            .enumerate()
        {
            let edge = index.min(last - first - 1 - index);
            let gain = 1.0 - (edge as f32 / ramp as f32).min(1.0);
            for sample in frame.chunks_exact_mut(2) {
                let value = i16::from_le_bytes([sample[0], sample[1]]);
                sample.copy_from_slice(&((f32::from(value) * gain).round() as i16).to_le_bytes());
            }
        }
    }
    Ok(())
}

fn score_rests(segment: &Value, start: u64, end: u64) -> Result<Vec<(u64, u64)>> {
    let phones = segment["phoneme"].as_str().ok_or("乐句缺少音节。")?;
    let durations = segment["duration"].as_str().ok_or("乐句缺少音节时长。")?;
    let mut elapsed = start as f64;
    let mut rests = Vec::new();
    let mut times = durations.split_whitespace();
    for phone in phones.split_whitespace() {
        let duration: f64 = times
            .next()
            .and_then(|value| value.parse().ok())
            .filter(|value: &f64| value.is_finite() && *value > 0.0)
            .ok_or("乐句的音节时长无效。")?;
        let first = elapsed.round() as u64;
        elapsed += duration * 1000.0;
        if phone == "<SP>" || phone == "<AP>" {
            rests.push((first.min(end), (elapsed.round() as u64).min(end)));
        }
    }
    if times.next().is_some() || (elapsed - end as f64).abs() > 1.0 {
        return Err("乐句的音节总时长与曲谱不一致。".into());
    }
    Ok(rests)
}

fn reference_on_segment(wav: &[u8], metadata: &[u8]) -> Result<(Vec<u8>, Vec<u8>)> {
    let mut timing: Value = serde_json::from_slice(metadata).map_err(err)?;
    let time = timing
        .get_mut(0)
        .and_then(|segment| segment.get_mut("time"))
        .and_then(Value::as_array_mut)
        .filter(|time| time.len() == 2)
        .ok_or("参考音色缺少乐句时间。")?;
    let start = time[0]
        .as_f64()
        .filter(|start| *start >= 0.0)
        .ok_or("参考音色的起始时间无效。")?;
    let end = time[1]
        .as_f64()
        .filter(|end| *end > start)
        .ok_or("参考音色的结束时间无效。")?;
    if start == 0.0 {
        return Ok((wav.to_vec(), metadata.to_vec()));
    }
    if !is_wav(wav) {
        return Err("参考音色不是可用的 WAV。".into());
    }
    let (mut format, mut samples) = (None, None);
    let mut offset = 12;
    while let Some(header) = wav.get(offset..offset + 8) {
        let size = u32::from_le_bytes(header[4..8].try_into().unwrap()) as usize;
        let data = wav
            .get(offset + 8..offset + 8 + size)
            .ok_or("参考音色 WAV 数据不完整。")?;
        match &header[..4] {
            b"fmt " => format = Some(data),
            b"data" => samples = Some(data),
            _ => {}
        }
        offset += 8 + size + size % 2;
    }
    let format = format
        .filter(|data| data.len() >= 16)
        .ok_or("参考音色 WAV 缺少采样格式。")?;
    let samples = samples.ok_or("参考音色 WAV 缺少采样数据。")?;
    let rate = u32::from_le_bytes(format[4..8].try_into().unwrap());
    let block = usize::from(u16::from_le_bytes(format[12..14].try_into().unwrap()));
    if rate == 0 || block == 0 {
        return Err("参考音色 WAV 的采样格式无效。".into());
    }
    let offset_at = |milliseconds: f64| {
        ((milliseconds * f64::from(rate) / 1000.0).floor() as usize).saturating_mul(block)
    };
    let first = offset_at(start);
    let last = offset_at(end).min((samples.len() / block) * block);
    if last <= first
        || offset_at(end)
            > samples
                .len()
                .saturating_add((rate as usize / 1000 + 1) * block)
    {
        return Err("参考音色的乐句时间超出了 WAV。".into());
    }
    let mut cropped = b"RIFF\0\0\0\0WAVE".to_vec();
    for (tag, chunk) in [(b"fmt ", format), (b"data", &samples[first..last])] {
        cropped.extend_from_slice(tag);
        cropped.extend_from_slice(&(chunk.len() as u32).to_le_bytes());
        cropped.extend_from_slice(chunk);
        if chunk.len() % 2 != 0 {
            cropped.push(0);
        }
    }
    let riff_size = (cropped.len() - 8) as u32;
    cropped[4..8].copy_from_slice(&riff_size.to_le_bytes());
    time[0] = json!(0);
    time[1] = json!(end - start);
    Ok((cropped, serde_json::to_vec(&timing).map_err(err)?))
}

#[tauri::command]
pub async fn render_singing(
    app: tauri::AppHandle,
    job: State<'_, SingingJob>,
    work_id: String,
    duration_ms: u32,
    segments: Vec<Value>,
    options: SingingOptions,
    progress: Channel<Value>,
) -> Result<VocalTrack> {
    let dir = singing_dir(&app)?;
    let engine = dir.join("audiocpp_cli.exe");
    let f16 = dir.join("soulx-singer-f16.gguf");
    let model = match options.precision.as_deref().unwrap_or("auto") {
        "auto" if f16.is_file() => f16,
        "auto" | "q8" => dir.join("soulx-singer-q8_0.gguf"),
        "f16" if f16.is_file() => f16,
        "f16" => return Err(
            "本机尚未安装 F16 模型。可运行 pnpm singer:prepare -HighPrecision，或切换为自动精度。"
                .into(),
        ),
        _ => return Err("未知的歌声模型精度。".into()),
    };
    let builtin = BUILTIN_VOICES
        .iter()
        .find(|(id, _, _, _)| *id == options.voice);
    let voice_dir = if builtin.is_some() || options.voice == "default" {
        dir.clone()
    } else {
        let id = Uuid::parse_str(&options.voice).map_err(|_| "所选音色无效。")?;
        dir.join("voices").join(id.to_string())
    };
    if !engine.is_file() || !model.is_file() {
        return Err("请先准备本地歌声引擎。开发目录运行 pnpm singer:prepare。".into());
    }
    if builtin.is_none() && !has_voice(&voice_dir) {
        return Err("请为本地歌声引擎添加 reference.wav 与对应的 reference.json。".into());
    }
    if !(1000..=600_000).contains(&duration_ms) || segments.is_empty() || segments.len() > 600 {
        return Err("当前曲谱的演唱乐句数量超出范围。".into());
    }
    let mut previous_end = 0;
    let mut rests = Vec::new();
    for segment in &segments {
        let start = segment["time"][0].as_u64().ok_or("乐句缺少开始时间。")?;
        let end = segment["time"][1].as_u64().ok_or("乐句缺少结束时间。")?;
        if start < previous_end || end <= start || end > u64::from(duration_ms) {
            return Err("乐句时间超出曲谱范围。".into());
        }
        rests.extend(score_rests(segment, start, end)?);
        previous_end = end;
    }
    if !(1..=32).contains(&options.steps)
        || !(0.0..=6.0).contains(&options.guidance)
        || !(-24..=24).contains(&options.pitch_shift)
        || options.seed > i32::MAX as u32
        || options.threads > 32
    {
        return Err("请检查歌声合成参数。".into());
    }

    let score = serde_json::to_vec(&segments).map_err(err)?;
    let mut hash = DefaultHasher::new();
    "soulx-work-take-v2".hash(&mut hash);
    score.hash(&mut hash);
    (
        options.steps,
        options.guidance.to_bits(),
        options.pitch_shift,
        options.seed,
        options.threads,
        duration_ms,
    )
        .hash(&mut hash);
    let voice = voice_dir.join("reference.wav");
    let reference = voice_dir.join("reference.json");
    for path in [&engine, &model].into_iter().chain(
        builtin
            .is_none()
            .then_some([&voice, &reference])
            .into_iter()
            .flatten(),
    ) {
        path.hash(&mut hash);
        let info = fs::metadata(path).map_err(err)?;
        (info.len(), info.modified().ok()).hash(&mut hash);
    }
    let voice_name = if let Some((id, name, wav, json)) = builtin {
        (id, wav, json).hash(&mut hash);
        (*name).into()
    } else if options.voice == "default" {
        "本机参考音色".into()
    } else {
        fs::read_to_string(voice_dir.join("name.txt")).map_err(err)?
    };
    let track = VocalTrack {
        id: format!("{:016x}", hash.finish()),
        voice_name,
        duration_ms,
    };
    let takes = takes_dir(&app, &work_id)?;
    fs::create_dir_all(&takes).map_err(err)?;
    let destination = takes.join(format!("{}.wav", track.id));
    if destination.is_file() {
        let _ =
            progress.send(json!({"completed":segments.len(),"total":segments.len(),"cached":true}));
        return Ok(track);
    }

    let scratch = tempfile::tempdir_in(&takes).map_err(err)?;
    let target = scratch.path().join("score.json");
    let rendered = scratch.path().join("vocals.wav");
    fs::write(&target, score).map_err(err)?;
    let (wav, metadata) = if let Some((_, _, wav, json)) = builtin {
        reference_on_segment(wav, json)?
    } else {
        reference_on_segment(
            &fs::read(voice).map_err(err)?,
            &fs::read(reference).map_err(err)?,
        )?
    };
    let voice = scratch.path().join("reference.wav");
    let reference = scratch.path().join("reference.json");
    fs::write(&voice, wav).map_err(err)?;
    fs::write(&reference, metadata).map_err(err)?;
    let (cancel, mut cancelled) = watch::channel(false);
    {
        let mut active = job.0.lock().map_err(err)?;
        if active.is_some() {
            return Err("已有歌声正在合成。".into());
        }
        *active = Some(cancel);
    }
    let operation = async {
        let mut command = Command::new(engine);
        if options.threads > 0 {
            command.arg("--threads").arg(options.threads.to_string());
        }
        command
            .current_dir(&dir)
            .args([
                "--task",
                "gen",
                "--family",
                "soulx_singer",
                "--backend",
                "cpu",
            ])
            .arg("--model")
            .arg(model)
            .arg("--voice-ref")
            .arg(voice)
            .arg("--request-option")
            .arg(format!("reference_metadata_file={}", reference.display()))
            .arg("--request-option")
            .arg(format!("target_metadata_file={}", target.display()))
            .args(["--request-option", "control=score", "--log"])
            .arg("--request-option")
            .arg(format!("num_steps={}", options.steps))
            .arg("--request-option")
            .arg(format!("guidance_scale={}", options.guidance))
            .arg("--request-option")
            .arg(format!("pitch_shift={}", options.pitch_shift))
            .arg("--request-option")
            .arg(format!("seed={}", options.seed))
            .arg("--out")
            .arg(&rendered)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command.spawn().map_err(err)?;
        let mut logs = BufReader::new(child.stdout.take().ok_or("无法读取歌声引擎状态。")?).lines();
        let mut errors =
            BufReader::new(child.stderr.take().ok_or("无法读取歌声引擎错误。")?).lines();
        let (mut logs_open, mut errors_open) = (true, true);
        let mut completed = 0;
        let mut detail = String::new();
        let _ = progress.send(json!({"completed":0,"total":segments.len()}));
        while logs_open || errors_open {
            tokio::select! {
                line = logs.next_line(), if logs_open => match line.map_err(err)? {
                    Some(line) if line.contains("soulx_singer.dit.sequence.compute_ms") => {
                        completed = (completed + 1).min(segments.len());
                        let _ = progress.send(json!({"completed":completed,"total":segments.len()}));
                    }
                    Some(_) => {}
                    None => logs_open = false,
                },
                line = errors.next_line(), if errors_open => match line.map_err(err)? {
                    Some(line) if line.contains("soulx_singer.dit.sequence.compute_ms") => {
                        completed = (completed + 1).min(segments.len());
                        let _ = progress.send(json!({"completed":completed,"total":segments.len()}));
                    }
                    Some(line) if !line.trim().is_empty() && !line.starts_with('[') => detail = line,
                    Some(_) => {}
                    None => errors_open = false,
                },
            }
        }
        if !child.wait().await.map_err(err)?.success() {
            return Err(if detail.is_empty() {
                "歌声合成失败，请检查参数和音色。".into()
            } else {
                format!("歌声合成失败 · {detail}")
            });
        }
        let mut wav = fs::read(&rendered).map_err(err)?;
        pad_score_wave(&mut wav, duration_ms, &rests)?;
        fs::write(&rendered, &wav).map_err(err)?;
        if completed < segments.len() {
            let _ = progress.send(json!({"completed":segments.len(),"total":segments.len()}));
        }
        fs::rename(&rendered, &destination).map_err(err)?;
        Ok(track)
    };
    let result = tokio::select! {
        result = operation => result,
        _ = cancelled.changed() => Err("已取消歌声合成。".into()),
    };
    job.0.lock().map_err(err)?.take();
    result
}

#[tauri::command]
pub fn cancel_singing(job: State<SingingJob>) -> Result<()> {
    if let Some(sender) = job.0.lock().map_err(err)?.as_ref() {
        let _ = sender.send(true);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reference_starts_at_the_annotated_sample() {
        let (_, _, wav, metadata) = BUILTIN_VOICES[0];
        let (cropped, adjusted) = reference_on_segment(wav, metadata).unwrap();
        let meta: Value = serde_json::from_slice(&adjusted).unwrap();
        assert_eq!(meta[0]["time"], json!([0, 10367.0]));
        let data = |bytes: &[u8]| bytes.windows(4).position(|part| part == b"data").unwrap() + 8;
        let from = data(wav) + 320 * 48;
        let to = data(&cropped);
        assert_eq!(&cropped[to..to + 16], &wav[from..from + 16]);
        assert!(reference_on_segment(wav, b"[]").is_err());
    }

    #[test]
    fn silence_tapers_only_inside_annotated_rests() {
        let (_, _, reference, metadata) = BUILTIN_VOICES[0];
        let (reference, _) = reference_on_segment(reference, metadata).unwrap();
        let mut wav = reference[..44].to_vec();
        wav.extend(std::iter::repeat_n([0, 32], 24_000).flatten());
        let segment = json!({"phoneme":"zh_ma1 <SP> zh_ma1","duration":"0.200 0.400 0.400"});
        let rests = score_rests(&segment, 0, 1000).unwrap();
        pad_score_wave(&mut wav, 1000, &rests).unwrap();
        let sample =
            |ms: usize| i16::from_le_bytes(wav[44 + ms * 48..46 + ms * 48].try_into().unwrap());
        assert_eq!((sample(199), sample(400), sample(600)), (8192, 0, 8192));
        assert!(sample(220) > 0 && sample(220) < 8192);
        assert!(score_rests(&segment, 0, 9999).is_err());
    }
}

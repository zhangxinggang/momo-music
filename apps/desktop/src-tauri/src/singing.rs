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
struct PreviewReference {
    wav: Vec<u8>,
    metadata: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SingingOptions {
    preview: Option<PreviewReference>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    preview_audio: Option<Vec<u8>>,
    id: String,
    voice_name: String,
    duration_ms: u32,
}

const BUILTIN_VOICES: [(&str, &str, &[u8], &[u8]); 9] = [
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
    (
        "velvet",
        "暖绒 · 合成音色",
        include_bytes!("../assets/singing/velvet.wav"),
        include_bytes!("../assets/singing/velvet.json"),
    ),
    (
        "glass",
        "透亮 · 合成音色",
        include_bytes!("../assets/singing/glass.wav"),
        include_bytes!("../assets/singing/glass.json"),
    ),
    (
        "honey",
        "蜜糖女声",
        include_bytes!("../assets/singing/honey.wav"),
        include_bytes!("../assets/singing/honey.json"),
    ),
    (
        "mist",
        "空灵女声",
        include_bytes!("../assets/singing/mist.wav"),
        include_bytes!("../assets/singing/mist.json"),
    ),
    (
        "amber",
        "微醺女声",
        include_bytes!("../assets/singing/amber.wav"),
        include_bytes!("../assets/singing/amber.json"),
    ),
    (
        "youth",
        "少年男声",
        include_bytes!("../assets/singing/youth.wav"),
        include_bytes!("../assets/singing/youth.json"),
    ),
    (
        "husk",
        "烟嗓男声",
        include_bytes!("../assets/singing/husk.wav"),
        include_bytes!("../assets/singing/husk.json"),
    ),
];

fn singing_dir(app: &tauri::AppHandle) -> Result<PathBuf> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(err)?
        .join("singing"))
}

const QIXUAN_RENDERER: &str = include_str!("../../../../scripts/qixuan-singer.py");
const QIXUAN_NAME: &str = "绮萱 · DiffSinger";
const QIXUAN_BANK: &str = "models/Qixuan_v2.7.0_DiffSinger_OpenUtau";
const QIXUAN_VOCODER: &str = "models/pc_nsf_hifigan_44.1k_hop512_128bin_2025.02.onnx";

fn qixuan_ready(dir: &Path) -> bool {
    dir.join("ready.json").is_file()
        && dir.join("venv/Scripts/python.exe").is_file()
        && dir.join(QIXUAN_BANK).join("dsconfig.yaml").is_file()
        && dir.join(QIXUAN_VOCODER).is_file()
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
            kind: match *id {
                "female" | "male" => id,
                _ => "synthetic",
            },
        })
        .collect();
    if qixuan_ready(&dir.join("qixuan")) {
        voices.push(SingingVoice {
            id: "qixuan".into(),
            name: QIXUAN_NAME.into(),
            kind: "diffsinger",
        });
    }
    if has_voice(&dir)
        && fs::read(dir.join("reference.wav")).ok().as_deref()
            != Some(include_bytes!("../assets/singing/female.wav").as_slice())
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

#[tauri::command]
pub fn delete_singing_voice(app: tauri::AppHandle, id: String) -> Result<()> {
    let voice = Uuid::parse_str(&id).map_err(|_| "只能删除已导入的本机音色。")?;
    let dir = singing_dir(&app)?.join("voices").join(voice.to_string());
    if !has_voice(&dir) || dir.is_symlink() {
        return Err("找不到本机音色。".into());
    }
    // Never touch finished takes or unrelated files in the voice directory.
    for name in ["reference.wav", "reference.json", "name.txt"] {
        fs::remove_file(dir.join(name)).map_err(err)?;
    }
    let _ = fs::remove_dir(dir);
    Ok(())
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
    // Keep short acoustic breaths untouched. Only silence the middle of a
    // substantial written rest, leaving room for the release and next onset.
    let ramp = (rate * 65 / 1000) as usize;
    for &(start, end) in rests {
        let first = (start * u64::from(rate) / 1000) as usize;
        let last = ((end * u64::from(rate) / 1000) as usize).min(pcm_size / block);
        if last <= first || end - start < 350 {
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

// Offline, zero-lookahead mastering. Smooth the gain across syllables, preserving
// the original PCM frame count and both channels' relative levels.
fn clean_singing(wav: &mut [u8], segments: &[Value]) {
    let rate = u32::from_le_bytes(wav[24..28].try_into().unwrap()) as f32;
    let block = u16::from_le_bytes(wav[32..34].try_into().unwrap()) as usize;
    let mut previous = [0.0f32; 2];
    let mut bass = previous;
    let mut body = previous;
    let pole = (-std::f32::consts::TAU * 58.0 / rate).exp();
    let low = (-std::f32::consts::TAU * 4100.0 / rate).exp();
    let mut power = 0.0f32;
    let mut brightness = 0.0f32;
    let attack = 1.0 - (-1.0 / (rate * 0.003)).exp();
    let decay = 1.0 - (-1.0 / (rate * 0.09)).exp();
    let to_frame = |ms: u64| (ms * rate as u64 / 1000) as usize;
    let ranges: Vec<_> = segments.iter().enumerate().map(|(i, s)| {
        let start = to_frame(s["time"][0].as_u64().unwrap());
        let end = to_frame(s["time"][1].as_u64().unwrap());
        let fade = if i + 1 == segments.len() { to_frame(135) } else { to_frame(12) };
        (start, end, fade.min((end - start) / 3).max(1))
    }).collect();
    let mut current = 0;
    for (i, frame) in wav[44..].chunks_exact_mut(block).enumerate() {
        while current < ranges.len() && i >= ranges[current].1 { current += 1; }
        if current >= ranges.len() || i < ranges[current].0 {
            frame.fill(0);
            continue;
        }
        let (start, end, fade) = ranges[current];
        if i == start {
            previous.fill(0.0);
            bass.fill(0.0);
            body.fill(0.0);
        }
        let edge = ((i-start) as f32 / (rate * 0.006)).min((end-i-1) as f32 / fade as f32).min(1.0);
        let mut full = 0.0f32;
        let mut hiss = 0.0f32;
        for (c, sample) in frame.chunks_exact(2).enumerate() {
            let x = i16::from_le_bytes([sample[0], sample[1]]) as f32 / 32768.0;
            bass[c] = pole * (bass[c] + x - previous[c]);
            previous[c] = x;
            body[c] = low * body[c] + (1.0-low) * bass[c];
            full = full.max(bass[c].powi(2));
            hiss = hiss.max((bass[c]-body[c]).powi(2));
        }
        power += (full-power) * if full > power { attack } else { decay };
        brightness += (hiss-brightness) * if hiss > brightness { attack } else { decay };
        // A soft expander below -45 dBFS and a dynamic shelf for strong sibilants.
        let quiet = 0.22 + 0.78 * (power / 0.000032).min(1.0);
        let deess = 0.065 + 0.49 * ((brightness / (power+0.000001) - 0.12) * 4.0).clamp(0.0,1.0);
        // Linked soft-knee compression: bring up quieter syllables without
        // amplifying the gap noise or moving a single consonant in time.
        let level = power.sqrt();
        let makeup = 1.19 - 0.38 * ((level - 0.085) / 0.18).clamp(0.0, 1.0);
        let gain = edge * quiet * makeup * 32767.0;
        for (c, sample) in frame.chunks_exact_mut(2).enumerate() {
            let y = bass[c] + deess * (body[c]-bass[c]);
            sample.copy_from_slice(&((y * gain).round() as i16).to_le_bytes());
        }
    }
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
        if phone == "<SP>" {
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
    let qixuan = options.voice == "qixuan";
    let bank = dir.join("qixuan");
    if qixuan && !qixuan_ready(&bank) {
        return Err("请先用 python scripts/prepare-qixuan.py 准备绮萱声库。".into());
    }
    let engine = if qixuan {
        bank.join("venv/Scripts/python.exe")
    } else {
        dir.join("audiocpp_cli.exe")
    };
    let f16 = dir.join("soulx-singer-f16.gguf");
    let model = if qixuan {
        bank.join("ready.json")
    } else {
        match options.precision.as_deref().unwrap_or("auto") {
        "auto" if f16.is_file() => f16,
        "auto" | "q8" => dir.join("soulx-singer-q8_0.gguf"),
        "f16" if f16.is_file() => f16,
        "f16" => return Err(
            "本机尚未安装 F16 模型。可运行 pnpm singer:prepare -HighPrecision，或切换为自动精度。"
                .into(),
        ),
        _ => return Err("未知的歌声模型精度。".into()),
    }
    };
    let builtin = BUILTIN_VOICES
        .iter()
        .find(|(id, _, _, _)| *id == options.voice);
    let preview = if let Some(data) = &options.preview {
        if options.voice != "preview" || data.wav.len() > 1_440_044 || !is_wav(&data.wav)
            || data.metadata.len() > 1_000_000 || duration_ms > 30000 {
            return Err("试唱参考片段无效或过长。".into());
        }
        let tmp = tempfile::tempdir_in(&dir).map_err(err)?;
        fs::write(tmp.path().join("reference.wav"), &data.wav).map_err(err)?;
        fs::write(tmp.path().join("reference.json"), &data.metadata).map_err(err)?;
        Some(tmp)
    } else { None };
    let voice_dir = if let Some(temp) = &preview {
        temp.path().to_path_buf()
    } else if qixuan || builtin.is_some() || options.voice == "default" {
        dir.clone()
    } else {
        let id = Uuid::parse_str(&options.voice).map_err(|_| "所选音色无效。")?;
        dir.join("voices").join(id.to_string())
    };
    if !engine.is_file() || !model.is_file() {
        return Err("请先准备本地歌声引擎。开发目录运行 pnpm singer:prepare。".into());
    }
    if !qixuan && builtin.is_none() && !has_voice(&voice_dir) {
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
    "soulx-work-take-v5-dynamics".hash(&mut hash);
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
        (!qixuan && builtin.is_none())
            .then_some([&voice, &reference])
            .into_iter()
            .flatten(),
    ) {
        path.hash(&mut hash);
        let info = fs::metadata(path).map_err(err)?;
        (info.len(), info.modified().ok()).hash(&mut hash);
    }
    let voice_name = if preview.is_some() {
        "音色预览".into()
    } else if qixuan {
        QIXUAN_RENDERER.hash(&mut hash);
        QIXUAN_NAME.into()
    } else if let Some((id, name, wav, json)) = builtin {
        (id, wav, json).hash(&mut hash);
        (*name).into()
    } else if options.voice == "default" {
        "本机参考音色".into()
    } else {
        fs::read_to_string(voice_dir.join("name.txt")).map_err(err)?
    };
    let mut track = VocalTrack {
        preview_audio: None,
        id: format!("{:016x}", hash.finish()),
        voice_name,
        duration_ms,
    };
    let takes = if let Some(temp) = &preview { temp.path().to_path_buf() } else { takes_dir(&app, &work_id)? };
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
        if qixuan {
            let script = scratch.path().join("qixuan-singer.py");
            fs::write(&script, QIXUAN_RENDERER).map_err(err)?;
            command
                .arg("-I")
                .arg("-u")
                .arg(script)
                .arg("--bank")
                .arg(bank.join(QIXUAN_BANK))
                .arg("--vocoder")
                .arg(bank.join(QIXUAN_VOCODER))
                .arg("--score")
                .arg(&target)
                .arg("--out")
                .arg(&rendered)
                .arg("--duration-ms")
                .arg(duration_ms.to_string())
                .arg("--steps")
                .arg(options.steps.to_string())
                .arg("--threads")
                .arg(options.threads.to_string())
                .arg("--seed")
                .arg(options.seed.to_string())
                .arg("--pitch-shift")
                .arg(options.pitch_shift.to_string());
        } else {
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
                .arg(&rendered);
        }
        command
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
                    Some(line) if line == "momo.phrase.complete" || line.contains("soulx_singer.dit.sequence.compute_ms") => {
                        completed = (completed + 1).min(segments.len());
                        let _ = progress.send(json!({"completed":completed,"total":segments.len()}));
                    }
                    Some(_) => {}
                    None => logs_open = false,
                },
                line = errors.next_line(), if errors_open => match line.map_err(err)? {
                    Some(line) if line == "momo.phrase.complete" || line.contains("soulx_singer.dit.sequence.compute_ms") => {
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
        clean_singing(&mut wav, &segments);
        if preview.is_some() {
            track.preview_audio = Some(wav);
            return Ok(track);
        }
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
    fn leaves_short_gaps_and_aspirations_to_the_singer() {
        let segment = json!({"phoneme":"zh_wo3 <SP> zh_lai2 <AP> zh_le5","duration":"0.200 0.200 0.200 0.400 0.200"});
        let rests = score_rests(&segment, 0, 1200).unwrap();
        assert_eq!(rests, vec![(200, 400)]);
        let (_, _, reference, metadata) = BUILTIN_VOICES[0];
        let (reference, _) = reference_on_segment(reference, metadata).unwrap();
        let mut wav = reference[..44].to_vec();
        wav.extend(std::iter::repeat_n([0, 32], 28_800).flatten());
        pad_score_wave(&mut wav, 1200, &rests).unwrap();
        assert!(wav[44..].chunks_exact(2).all(|s| s == [0, 32]));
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

    #[test]
    fn presets_have_usable_audio_and_metadata() {
        for (_, _, wav, meta) in BUILTIN_VOICES {
            let (wav, _) = reference_on_segment(wav, meta).unwrap();
            assert!(wav.len() > 96044);
        }
    }

    #[test]
    fn mastering_preserves_clock_and_fades_into_instrumental_gaps() {
        let (_, _, audio, metadata) = BUILTIN_VOICES[0];
        let (mut wav, _) = reference_on_segment(audio, metadata).unwrap();
        pad_score_wave(&mut wav, 1000, &[]).unwrap();
        for (i, frame) in wav[44..].chunks_exact_mut(2).enumerate() {
            let amp = 8000.0 * (i as f32 * 0.11).sin() + 1200.0;
            frame.copy_from_slice(&(amp as i16).to_le_bytes());
        }
        let header = wav[..44].to_vec();
        clean_singing(&mut wav, &[json!({"time":[100,400]}),json!({"time":[600,1000]})]);
        assert_eq!(header, wav[..44]);
        assert_eq!(wav.len(), 48044);
        assert!(wav[44+400*48..44+600*48].iter().all(|x| *x == 0));
        let level = |ms: usize| wav[44+ms*48..44+(ms+10)*48].chunks_exact(2)
            .map(|x| i16::from_le_bytes([x[0], x[1]]).unsigned_abs()).max().unwrap();
        assert!(level(740) > 5000);
        assert!(level(990) < 950);
    }
}

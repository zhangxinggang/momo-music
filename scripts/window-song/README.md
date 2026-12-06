# 《听见就拍两下》两版复现步骤

从项目根目录运行。需要 Node 22、pnpm、Chrome、Node 能解析的 playwright-core、带有 numpy、scipy、soundfile 和 pyloudnorm 的 Python，以及 FFmpeg。先按项目说明准备 SoulX、绮萱模型和 Windows Rust 构建环境。运行前选用空目录，防止已有作品被覆盖。

```powershell
pnpm build
cargo build --release --example album_job --manifest-path apps/desktop/src-tauri/Cargo.toml
$job="apps/desktop/src-tauri/target/release/examples/album_job.exe"
$dir=".build/window-live"
$out="outputs/window-live"
node --experimental-strip-types scripts/window-song/score.mjs $dir
node --experimental-strip-types scripts/window-song/arrange.mjs $dir
python scripts/window-song/harmony.py $dir
foreach ($track in "sing","qixuan","sing-back") {
  & $job "$dir/$track.json" "$dir/$track-result.json"
  if ($LASTEXITCODE) { throw "Synthesis failed" }
}
node scripts/window-song/export.cjs $dir
python scripts/window-song/mix.py $dir $out
node --experimental-strip-types scripts/window-song/publish.mjs $dir $out
node scripts/window-song/audit.mjs $dir $out
python scripts/window-song/rehearse.py $dir $out
python scripts/window-song/deliver.py $dir $out
$track=(Get-ChildItem -Path $out -Filter *.lrc | Select-Object -First 1).FullName
node scripts/window-song/export.cjs $dir ([IO.Path]::ChangeExtension($track,"wav"))
```

SoulX 主唱、绮萱同度叠唱和低三度和声分别通过原生 render_singing 合成。离线伴奏走桌面播放器的采样器、鼓组和总线，使用空白声轨维持带人声的均衡设置。混音脚本加入钢弦吉他、双声部小提琴、弦垫、低频和鼓。绮萱保留 44.1 kHz 声码器输出，伴奏与母带为 48 kHz。人声与伴奏两条立体声分轨使用相同增益包络，按原始电平同起点相加即可重建成品。人声分轨已含低声部，合并时请勿再叠加独立和声文件。

电视混音参考版从限幅前的总线单独输出，目标平均响度 −24 LKFS。响度和峰值对照 [GY/T 282—2014](https://www.nrta.gov.cn/art/2020/4/29/art_3715_50938.html)。最终节目仍须按播出单位要求核验。耳返节拍必须和前场分开路由。

可用项目语音分析环境运行 `scripts/window-song/check-takes.py`，依次传入工作目录、录音任务名或音频文件路径。脚本用 Praat 检查单人录音的音高，用 SenseVoice 转写逐行歌词，供定位需复听的片段。多人合唱和乐器会干扰音高估计，识别器也会混淆同音字。

## 在舞台版基础上制作剧场版

以第一段命令生成的录音为底稿。保留三个原生录音的结果 JSON 以及作品库的人声文件。脚本会核对演唱设置、总时长和每段起止时间。若这些条件发生变化，请用完整合成流程。剧场版使用 Sound 生成的独立拍手音效 `palms.wav`，伴奏和歌声仍由 Momo 生成。

```powershell
$previous=$dir
$dir=".build/window-theatre"
$out="outputs/window-theatre"
node --experimental-strip-types scripts/window-song/score.mjs $dir --theatre
node --experimental-strip-types scripts/window-song/arrange.mjs $dir
python scripts/window-song/harmony.py $dir
python scripts/window-song/retake.py $previous $dir $job sing qixuan sing-back
if ($LASTEXITCODE) { throw "Retake failed" }
node scripts/window-song/export.cjs $dir
python scripts/window-song/mix.py $dir $out --palms
node --experimental-strip-types scripts/window-song/publish.mjs $dir $out
node scripts/window-song/audit.mjs $dir $out
python scripts/window-song/rehearse.py $dir $out
python scripts/window-song/deliver.py $dir $out
$track=(Get-ChildItem -Path $out -Filter *.lrc | Select-Object -First 1).FullName
node scripts/window-song/export.cjs $dir ([IO.Path]::ChangeExtension($track,"wav"))
```

## 复测桌面自动平衡

用同一个 `arranged.json` 和同一条原生人声测试。这里的 `default` 表示在内存中按默认乐队设置重编伴奏，省略它可试听原编曲。命令复用桌面端解码、播放和乐器采样，音量为人声 85%、伴奏 56%、总音量 82%。每次运行覆盖测试目录的 `mix.f32`，格式为 48 kHz 双声道交错小端浮点 PCM。使用 `--fixed` 关闭自动平衡。

```powershell
$w = Get-Content -Raw -Encoding UTF8 "$dir/arranged.json" | ConvertFrom-Json
$take = Get-Content -Raw -Encoding UTF8 "$dir/sing-result.json" | ConvertFrom-Json
$wav = "$env:LOCALAPPDATA/studio.momo.music/singing/takes/$($w.id)/$($take.id).wav"
node scripts/window-song/export.cjs $dir --mix $wav default --fixed
if ($LASTEXITCODE) { throw "Fixed mix failed" }
Copy-Item "$dir/mix.f32" "$dir/fixed.f32" -Force
node scripts/window-song/export.cjs $dir --mix $wav default
if ($LASTEXITCODE) { throw "Automatic mix failed" }
ffmpeg -f f32le -ar 48000 -ac 2 -i "$dir/mix.f32" -c:a pcm_s24le "$dir/automatic.wav"
```

第二轮将 `sing-result.json` 换为 `qixuan-result.json`。自动平衡只处理未标定的全乐队人声。纯人声、纯伴奏、节奏组、带数值 `bandTrimDb` 的录音和成品母带保留原有播放路径。分轨导出仍使用 `bandTrimDb: 0` 的固定路径。

## 保存所选版本

以下命令将新生成的作品写入本机作品库。作品保留曲谱、编辑用编曲、人声和成品母带。作品库默认播放母带，曲谱页可选实时合奏或仅伴奏。修改乐器、编曲或重新合成人声后将解除母带关联，以免播放已过期的版本。编辑用的实时合奏不含母带里额外录制的乐器。

```powershell
node --experimental-strip-types scripts/window-song/publish.mjs $dir $out --stage
if ($LASTEXITCODE) { throw "Export failed" }
& $job "$dir/save-input.json" "$dir/save-result.json"
```

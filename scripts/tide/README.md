# 潮汐以外

01 到 20 的 txt 是本次逐首写的歌谱。首行依次为曲名、主题、音色名、合成说话人编号、调、主音 MIDI、主奏、和弦、铺底、律动、密度、共振峰控制、速度、气声、颤音幅度和频率。第二行是演唱顺序，i、g、o 后接器乐小节数。每个词组前为音阶级数，默认两小节，/1 和 /3 可改句长。歌曲用当前系统的作词指导、和声、中文发音对齐、歌声合成和播放引擎制作。具体词曲是逐首编写的。

《余震》参考[周太初《白日梦醒》](https://www.guitarworld.com.cn/pu/q262786)的吉他抒情与短句问答，采用独立旋律及裂缝、钥匙、护灯的故事。

## 在项目根目录复现

使用已安装依赖的 Node 22、应用的绮萱 DiffSinger 运行环境和模型。Python 需 numpy、scipy、onnxruntime 和 soundfile。下列工具是批量制作用途，音色名是本次成品的演唱标记。桌面端重唱仍按演唱设置里的当前歌手执行。

1. 在 .build/voicecast 放入 [AISHELL-3 多说话人 VITS](https://huggingface.co/csukuangfj/vits-zh-aishell3) 的 vits-aishell3.int8.onnx、tokens.txt、lexicon.txt 及 [OpenVoice V2](https://huggingface.co/Miyauel/openvoice-v2-onnx) 的 tone_converter.onnx、tone_encoder.onnx。执行 `python scripts/tide/cast.py` 合成统一短句并提取音色。没有导入任何原唱录音。
2. 在 PowerShell 运行 `node --experimental-strip-types scripts/tide/score.mjs (1..20 | ForEach-Object { '{0:d2}' -f $_ })`。每首歌的谱面和制作信息写到 outputs/tide 对应编号目录。
3. 执行 `python scripts/tide/render.py (1..20)` 和 `python scripts/tide/master.py`。先合成旋律，再迁移音色包络，保留长音，最后做去齿音、混响和尾音处理。续跑会跳过已有成品，改谱重做时请使用干净的输出目录。
4. `python scripts/tide/publish.py` 将新曲和已合成音轨加入当前 Windows 用户的 Momo 作品库，已有编辑优先。`python scripts/tide/publish.py --verify` 逐首核对数据库、音轨及时间轴。
5. 用 pnpm 构建桌面前端，确保 Chrome 和 playwright-core 可用。执行 `node scripts/tide/bounce.cjs (1..20)`，以本地文件模拟桌面 IPC，在 Chromium 离线音频上下文中通过“我的记录”播放和导出。默认混音，双声道 24 kHz。
6. 执行 `node --experimental-strip-types scripts/tide/album.mjs` 生成本地播放器、歌词、曲谱与分轨 MIDI，执行 `python scripts/tide/preview.py` 生成副歌串听文件。

## 重制版

本次重制复用上一版的分轨文件。旧的曲库记录、旧版音频目录与压缩包已回收。新成品在 outputs/tide-live，曲库读取新录音的独立副本。下列步骤只适用于持有上一版工程文件的环境。不要对现有新版成品目录重复执行。

1. remaster.py 从旧工程读取已有的人声并分曲处理底噪、齿音、响度和鼓组、和声、铺底自动化。align.mjs 为每行歌词、段落和重音建立状态控制点。
2. 设置 MOMO_ALBUM 为 outputs/tide-live，MOMO_STAGE 为 1 后，bounce.cjs 从待验目录装载重制音轨。生成的 playback.json 记录触发的音符、伴奏、整条人声、峰值和长度。
3. levels.py 需要 pyloudnorm 0.2.0。它对桌面播放导出的完整混音做立体声联动限幅，与原混音分别测量，保持时长和歌词时间戳不变。最后用相同的 MOMO_ALBUM 运行 album.mjs 与 preview.py。
4. [参考版本与响度口径](../../docs/architecture/reference-listening.md) 列出了九首参考曲的公开资料和分析限制。

## 只读测量

本轮公开参考的选取和结果见[华语流行参考与复测](../../docs/architecture/pop-substitutes.md)。已校准的工程位于 outputs/tide-pop。要复测其人声平衡，先构建前端，再在项目根目录设置环境变量 MOMO_ALBUM 为 outputs/tide-pop，MOMO_STAGE 为 1，MOMO_BAND_CAPTURE 为 .build/pop-measured。运行 `node scripts/tide/bounce.cjs (1..20)`，然后运行 `python scripts/tide/pop_balance.py --verify`。第二步检查每首 LAR，偏差超过 0.3 dB 会停止。该模式仅用于本专辑中单轨人声超过 180 秒、采样率 24 kHz 的工程，使用默认音量。复测会更新工作目录内的测量结果。正常导出前清除 MOMO_BAND_CAPTURE。

pop_balance.py 不带参数时从上一版的 .build/pop-audit 缓存计算校准量，只适用于保留了该版均衡前伴奏的工程。切勿用新版均衡后的伴奏代替。

安装 numpy、scipy、soundfile 和 pyloudnorm 后，执行 `python scripts/tide/inspect_audio.py "录音.wav" --csv "段落测量.csv"`。支持多首本地录音，也可传入含有 studio.json 和完整混音.wav 的单曲目录。输出文件需使用新名称。

可选的同名文件「录音.json」可以标注版本、段落和分轨。默认按秒计时，按拍计时需提供 unit 为 beats 和对应的 bpm。录音与分轨应从同一时刻开始，长度、采样率一致，保留原混音中各轨的增益关系。

```json
{
  "title": "曲名及版本",
  "sections": [
    {"role": "verse", "start": 12, "end": 42},
    {"role": "chorus", "start": 42, "end": 65}
  ],
  "vocalFile": "人声.wav",
  "backingFile": "伴奏.wav"
}
```

不提供分轨时请省略两个文件字段，人声和乐器电平列留空。分轨统计在每个段落内取人声高于 −50 dBFS 的 100 毫秒窗口。最响窗口按中心落点判断所属段落，长度为三秒，较短段落使用全部完整窗口。入段差比较交界前后各两秒的均方电平。频谱重心及高频能量占比反映音色分布，无法单独区分别人的演唱、齿音和乐器声。

# 把夜唱到天亮

这张普通话原创专辑包含 30 首分曲和一条连续母带。工作室本地制作目录是 `outputs/afterhours`，编号 01–15 使用心情区间，16–30 使用自定义强弱包络。工程、音轨和本机音色资源不随源码提交。请在工作区根目录运行命令。

## 词曲与制作

[songs.txt](songs.txt) 每首占七行。第一行从左到右是编号、歌名、场景、BPM、调、配器、七处力度参数及四条副歌音级轮廓。以下六行是第一段主歌、过渡、副歌、第二段主歌、桥段、尾副歌的回答。竖线分开乐句。每首有独立的词、调速组合和副歌旋律。

[score.mjs](score.mjs) 从[榜单统计](../../docs/architecture/douyin-hot50-20270101.profile.json)读取常见分句长度。按八拍分句，弱读字让出时值，保留字尾拖腔与换气。音高由调内音级与段落变化共同决定。状态区间和手写包络在落音前参与计算。乐队声部由工作室编配，混音时另加对位拨弦、鼓花和空间效果。[资料范围](../../docs/architecture/pop-production.md)列出中文词句、节拍和样本覆盖差异。

## 在当前工作区重新制作

需要 Node 22、已安装的工作室依赖、本机绮萱歌声库及 `scripts/qixuan-singer.py` 的运行环境。批量工具使用 NumPy、SciPy、SoundFile、ONNX Runtime、pyloudnorm、imageio-ffmpeg、praat-parselmouth、pypinyin、sherpa-onnx，以及本机 `.build/album-asr` 的离线识别资源。保留现有 `outputs/afterhours/cover.jpg` 和 `chart/` 下的来源说明。发布前核对工作区现有输出，改词曲或重做已经安装的版本时请另存原稿，避免覆盖个人编辑。

```powershell
$env:PYTHONUTF8 = '1'
$env:PYTHONPATH = "$PWD\.build\level-tools"
$env:OPENBLAS_NUM_THREADS = '1'
$audioPython = '.build\song-audit-env\Scripts\python.exe'
node --experimental-strip-types scripts/afterhours/score.mjs
python scripts/afterhours/verify-scores.py
& $audioPython scripts/afterhours/sing.py
& $audioPython scripts/afterhours/diction.py
& $audioPython scripts/afterhours/mix.py --follow
& $audioPython scripts/afterhours/retake.py 2 3 4 --threads 2
& $audioPython scripts/afterhours/retake.py 1 (5..30) --attempts 1 --threads 2
& $audioPython scripts/afterhours/audition.py
& $audioPython scripts/afterhours/deliver.py
```

- 曲谱校验从歌词源稿重建每首演唱顺序，独立解析多轨 MIDI、带词 MusicXML 和 LRC，逐音符检查音高、时值、歌词和小节位置。
- 合成器只接收项目生成的普通话发音、时间与音高。识别器将干声与目标音节比对，另查字内电平和音准。识别差异只是复听线索。重唱只改变发音力度与随机种子。备选轨必须降低清唱疑点、保持音高和边界连续，并且不能让对应段在 MP3 混音中的识别差异增多。已采纳的原始版本另存在 `.build/afterhours-originals`。
- 母带为 44.1 kHz 立体声。连续版只在器乐过渡处做 880 毫秒交叠。播放器从本地文件加载单曲，歌词和曲谱内嵌。交付脚本逐首解码比对，整张无损版与拼接后的 PCM 逐样本比对，核对 MP3 章节和压缩包完整性。

## 本机曲库

`python scripts/afterhours/publish.py` 先预检作品并为音轨生成内容标识，不写入曲库。`--publish` 在本机工作室添加这 30 条记录和独立的全部音轨，保留其他作品，遇到同标识的已编辑版本时停止。`--verify` 只读回查工程、排序和 60 份音轨。前 20 条旧记录的清理是本次单独操作，不属于生成或导入流程。

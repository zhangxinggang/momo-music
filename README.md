# Momo Music

Windows 钢琴演奏与曲线创作工作室。演奏页支持原项目的 61 个琴键、键盘映射、手弹简谱、自动曲谱和 MIDI。创造页可把心情曲线、场景和创作描述生成曲谱，支持选乐器试听和配词。保存后可在「我的记录」继续编辑。

## 开发与打包

Windows x64 开发机需要 Node.js 22.20 或更高版本、pnpm 10、Python 3.9+、Rust 及其 Windows 编译工具链、WebView2。生产机器由安装程序安装桌面应用与内置 Harness。

```powershell
pnpm install --frozen-lockfile
pnpm dev
pnpm build:exe
```

`pnpm dev:web` 仅启动界面预览。`pnpm build` 检查前端类型并构建静态资源。`pnpm test` 检查音符和配词数据契约。桌面安装包位于 `apps/desktop/src-tauri/target/release/bundle/nsis/`。

### 准备 Harness

项目使用 momo-ai 的 DeepSeek Harness 0.2.1-alpha.1。构建脚本默认在同级 `momo-ai` 仓库查找 Windows x64 生产运行目录，其次查找 `packages/momo-harness-runner/dist`。在 momo-ai 中运行 `pnpm harness:build` 可生成后者。也可通过环境变量指定已有制品。

```powershell
$env:MOMO_HARNESS_DIR = 'D:\artifacts\momo-harness-runner\dist'
pnpm harness:prepare
```

首次准备时按 `runtime.json` 校验文件摘要并压缩运行目录，随 Tauri 安装包分发。终端用户只需安装应用。首次模型调用会将运行包解压到应用缓存；已保存作品与内置曲谱可直接在本地回放。

## 应用模块

| 路径 | 职责 |
| --- | --- |
| apps/desktop/src | Vue 3 页面、模型设置与 Tauri 命令调用 |
| packages/music-core | 作品、轨道、曲线、音符与歌词契约，生成输入与校验 |
| packages/curve-editor | LeaferJS 多轨画布、绘制、缩放和移动 |
| packages/audio-engine | Web Audio 采样播放、调度与音量 |
| apps/desktop/src-tauri/src | Rust 宿主、Harness 子进程、Windows 凭据与 SQLite |
| src/config、static | 原项目的键位、曲谱、MIDI 与钢琴采样 |

在「模型设置」输入协议、服务地址、模型 ID 和 API Key，测试通过后保存为默认配置。密钥存储在 Windows 凭据管理器；SQLite 数据库 `studio.sqlite3` 位于应用数据目录。模型请求包含本次创作所需的曲线或音符与用户输入的文字。

## 创作

1. 进入「创造」，在「绘制心情」中从左往右画出起伏，横轴显示曲谱时间。拖动控制点可调整曲线。情绪可从下方拖到画布，也可拖回情绪库移出。
2. 在右侧「创作」补充当前场景或创作描述。在「设置」中选择乐器、曲谱时长和节奏倍率。默认 3 分钟、1 倍。提高倍率后重新生成，可在同样的时长内安排更快的节奏。
3. 点击「生成曲谱」或「生成曲谱并配词」。模型按曲线经过的情绪区间和起伏编排乐句。生成后可在「律动快照」试听，并在「旋律配词」为对应曲谱配词。
4. 输入名称并保存，可在「我的记录」继续创作或在「演奏」的「我的曲谱」中打开。

已有多轨曲线作品从「我的记录」进入原编辑器，仍可指定小节范围生成或试听。

### 合成整曲人声

在 Windows 上准备 [audio.cpp](https://github.com/0xShug0/audio.cpp) 的 CPU 运行包和 [SoulX‑Singer](https://github.com/Soul-AILab/SoulX-Singer) 量化模型。

```powershell
pnpm singer:prepare
```

首次准备下载约 1.2 GB，文件放在 `%LOCALAPPDATA%\studio.momo.music\singing`。生成曲谱并配好普通话歌词后，从「律动快照」打开「演唱设置」选择音色和合成品质，再点击「合成整曲」。界面按乐句显示进度。人声轨从曲谱起点开始，与前奏、间奏和尾奏的时间对齐。保存作品后，可在「演奏 → 我的曲谱」勾选「同播人声」。相同音色、参数和谱词会复用本机已有的人声轨。

运行 `pnpm singer:prepare -HighPrecision` 可安装约 1.54 GB 的 F16 模型。演唱设置中的自动精度优先使用本机 F16，也可以单独选择 Q8。

内置音色使用 SoulX‑Singer 发布的两段普通话参考录音，`zh_prompt.mp3` 为清亮女声，`zh_target.mp3` 为沉静男声。音频转换为 24 kHz PCM WAV，使用配套的标注，随附 Apache 2.0 许可。 [SoulX‑Singer 参考音频](https://github.com/Soul-AILab/SoulX-Singer/tree/main/example/audio)

导入音色时，同时选择一份有权使用的清唱 WAV 和对应的 SoulX‑Singer 标注 JSON。 [上游参考音频处理说明](https://github.com/Soul-AILab/SoulX-Singer/blob/main/preprocess/README.md)

# YoVoice 作词参考

2026-12-24 检索 GitHub 仓库，按 Star 降序查看 `lyrics skill`、`歌词 skill`、`songwriting skill`、`suno skill`、`lyricist skill` 的结果。在此次找到且包含独立作词 SKILL.md 的候选中，YoVoice 所在仓库的 Star 数最高，检索时为 2,628。这个数字统计整个项目，无法单独衡量歌词质量。

上游为 [leemysw/yovoice 0e94332](https://github.com/leemysw/yovoice/tree/0e94332df31700b8d7bbe432f71469cd152cc038/internal/assistant/skills/yovoice-lyrics)，保留原始 SKILL.md、references/song-forms.md 和仓库的 Apache 2.0 LICENSE。这里只选用了写词和曲式部分。

- Node 与桌面端共同读取曲式表，按用户指定风格、场景和作品种子选择参考结构。已有谱面决定实际分句与重复位置。
- 中文写作和改稿规则在项目根目录的 .agents/skills/momo-lyrics/SKILL.md。起唱方式、过渡和高潮等写作方法经过中文适配，配合场景、关系、意象回收及宽韵检查使用。
- 上游工具调用、模型标签和输出协议不在 Momo 中执行。保留 Momo 的歌词槽位、原词保护和对齐接口。

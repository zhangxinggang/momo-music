# AI 模型选择与执行

桌面工作室通过 `@momo/harness` 接入同级 `momo-base` 工作区的 `master`。设置面板中的“保存并应用”同时切换作曲、配词、润色、取名及下一次批量生成使用的模型。测试连接只使用临时配置。

```mermaid
flowchart LR
  UI["模型设置"] -->|保存并应用| Store["Tauri · SQLite profiles"]
  Store -->|引用| Keys["Windows 凭据管理器"]
  Store -->|当前配置| Vue["作曲、配词、润色、取名"]
  Vue -->|校验模型 ID 和请求| Contract["@momo/harness/contracts"]
  Contract -->|modelProfileId| Native["Tauri run_model"]
  Batch["album_job"] -->|当前配置 ID| Native
  UI -->|临时测试| Native
  Native -->|按 ID 读取配置| Store
  Native -->|读取对应密钥| Keys
  Native -->|本地管道| Base["momo-base Harness 运行包"]
  Base -->|模型策略| Provider["所选服务商"]
  Base -->|按作品、任务和模型隔离| Logs["本机对话日志"]
```

SQLite 沿用已有配置与密钥引用。前端普通生成请求只传配置 ID、任务内容和生成选项。更换协议或服务地址时必须提供新密钥，测试连接不改动当前选择。切换模型时沿用各自会话，历史界面按时间合并，旧版未区分模型的日志保留可读。

## 构建与验证

1. 准备同级的 `../momo-base`，在其中按 `packages/momo-harness/core-lock.json` 的 Node 版本运行 `pnpm harness:build`。已有匹配的 Windows x64 运行包时可复用。
2. 在音乐工作区运行 `pnpm install --frozen-lockfile`、`pnpm harness:prepare` 和 `pnpm build`。准备脚本核对运行清单、桥接插件、模型策略、凭据插件及文件摘要。可通过 `MOMO_HARNESS_DIR` 指向同一版本的预构建目录。
3. 运行 `pnpm test`。在 `apps/desktop/src-tauri` 运行 `cargo test --bin momo-music -- --include-ignored storage:: harness::`，用本地 HTTP 服务和真实运行包验证 A、B、A 三次模型选择、认证及历史恢复，无需外部密钥。
4. `pnpm build:exe --no-bundle` 生成可直接运行的 Windows 目录。分发时保留可执行文件、`WebView2Loader.dll`、`runtime/harness.zip` 和 `licenses`。配置、系统凭据和用户对话均留在本机。

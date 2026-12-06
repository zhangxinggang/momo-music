# 桌面产品配置

```mermaid
flowchart LR
  Base["默认产品清单和 Tauri 平台默认值"] --> Resolver["产品解析器"]
  Product["MOMO_MUSIC_PRODUCT 选择的产品清单"] --> Resolver
  Resolver --> Config["Tauri 临时配置"]
  Resolver --> Vite["Vite 产品信息和静态资源"]
  Config --> Package["应用窗口和 NSIS 安装包"]
  Config --> Data["按 identifier 隔离 SQLite、Harness、歌声和系统凭据"]
  Vite --> Renderer["Vue 界面和按 storageNamespace 隔离的浏览器存储"]
```

项目使用共享的 Tauri 宿主、Vue 界面和音乐包。桌面启动脚本将解析结果传给 Tauri，Vite 使用同一个解析器生成前端配置。默认产品保持原有数据标识和安装包输出路径。

| 清单字段 | 作用 |
| --- | --- |
| `productName`、`title`、`brandAccent` | 顶部品牌、安装包名称、原生与网页窗口标题。强调文字必须是产品名末尾的词，可设为空。 |
| `identifier` | 派生产品必填，决定安装身份及 Tauri 数据目录。默认产品保留 `studio.momo.music` 和原系统凭据名前缀。 |
| `storageNamespace` | 界面存储键名的前缀，包括 Web 作品库和使用偏好，默认取产品目录名。 |
| `version` | 应用版本，缺省时取仓库根目录的 `package.json`。 |
| `devPort`、`window` | Vite 和 Tauri 共用的开发端口，以及覆盖原生窗口的尺寸、位置、启动全屏等选项。并行开发选用不同端口。 |
| `logo`、`favicon` | 合并后静态目录中的相对路径。空值使用内置品牌图形或浏览器默认行为。 |
| `installerIcon` | 定义该字段的产品清单旁的相对路径。缺省时继承上一层图标或 Tauri 自带图标配置。Windows 安装器使用 ICO 文件。 |

同名静态路径按共享、默认产品、选中产品的顺序覆盖。有差异目录时，Vite 使用一次运行独享的临时目录。派生前端和 Cargo 分别输出到 `.build/products/<product>/dist` 和 `.build/products/<product>/target`。Tauri 基础配置继续提供 CSP、安装目标、语言、Harness 和许可证等平台级行为。

## 我的记录

```mermaid
flowchart LR
  Confirm["我的记录：确认删除作品"] --> Mode{"运行环境"}
  Mode -->|桌面| Command["Tauri delete_work"]
  Command --> SQLite["按作品 ID 删除 SQLite works 行"]
  Mode -->|Web| Local["写入该产品的 localStorage 作品库"]
  SQLite --> List["刷新共享列表：我的记录和我的曲谱"]
  Local --> List
```

删除成功后界面移除作品，若正试听该作品则停止试听，若编辑器打开该作品则恢复为空白作品。持久化失败时保留列表并显示错误。作品库删除操作的范围是已保存的作品记录。

# content/ · 导入用资料

## 无安装包的新应用

`official-apps.json` 保存 Ollama、Anaconda Distribution、Chatbox 的官方资料、步骤和图标来源。
独立运行 `node scripts/import-official-apps.js --dry-run`，核对后执行 `--apply`。
预检计划绑定当前实例数据库与清单，正式导入前自动备份数据库；图标从官网获取，经现有图标管线校验后存入数据目录。
此导入器只添加缺失条目，已存在或回收站中的条目会跳过，避免覆盖后台编辑或复活已删除资源。
后续修改已收录条目时，请同步维护清单和后台内容；不要通过删除线上条目来触发重新导入。
不要向旧的 `windows-apps.json` 安装包清单中伪造安装包记录。

`community-games.json` 独立维护魔搭社区、Hugging Face、GitHub、Steam、Epic Games Launcher 和 Wand（原 WeMod）。
使用同一导入器加 `--community-games --dry-run` / `--community-games --apply`，只新增缺失条目并在需要时创建“游戏娱乐”分类。
这三个新网站不归旧 `websites.json` 的八条初始清单管理；旧网站导入器只同步自己的条目，不会删除这些独立收录项。
可信官网提供 SVG 标志时，此 CLI 会先转成 PNG 再交给原有图标管线；后台上传仍只接受原定的 PNG/JPEG/WebP，不扩大上传格式。

`additional-apps.json` 保存 Phira、VoiceStudio、Google Chrome 和 Uptodown App Store。
运行 `node scripts/import-official-apps.js --additional-apps --dry-run`，核对后以 `--apply` 执行本批独立导入；不会覆盖已存在的应用或后台修改。

`platform-links.json` 维护已核实的跨平台官方入口。后台资源编辑中也可勾选 Windows、Android、macOS、Linux、iOS 并填写各自链接；清单维护的条目须同时更新对应清单。
使用 `node scripts/sync-platform-links.js --dry-run` 核对后再 `--apply`；计划绑定源文件、资源和平台表基线，执行前备份，只更新匹配的软件平台入口。
Phira 的旧单平台说明仅在仍等于原文时同步修正；管理员已经自行修改的摘要会保留。部分官网统一提供下载页，进入后仍需选择系统或芯片。

这里存放「把本机安装包导入站点」所需的全部资料。都是纯 JSON / 文本，可直接 diff 复核。

| 文件 | 生成方式 | 内容 |
| --- | --- | --- |
| `source-manifest.json` | `node tmp/hash-source.js`（一次性盘点脚本） | 源目录 19 个安装包的文件名、字节数、扩展名、修改时间与 SHA-256；`skipped` 记录被忽略的 `安装清单.txt` |
| `version-info.json` | `node scripts/scan-versioninfo.js`（只读扫描） | 每个安装包的 FileVersion / ProductVersion / ProductName / CompanyName，以及「无版本资源」的备注；用来核对文件名标注与安装包内静态版本是否一致 |
| `metadata-fixes.json` | 人工维护（首轮导入审查 `REVIEW-import.md` 后新增） | 按 slug 记录需要覆盖的 `version`、`versionSource`、`notesAppend`、`tutorialKind`；`build-app-mapping.js` 每次都会重新应用，重跑不会退回错误版本 |
| `research/part-A.json`、`part-B.json`、`part-C.json` | 三个并行研究子任务产出 | 每款的 slug、元数据、官方来源、简介、使用步骤、分类标签、B 站教程候选与淘汰理由 |
| `windows-apps.json` | `node scripts/build-app-mapping.js` | 把源清单、版本信息、修正表与三份研究按文件名对齐后的最终映射，导入脚本只读这一份 |
| `websites.json` | 人工维护 + 逐站核查 | 8 条在册网站的准确 URL、40–90 字简介、2–3 步使用说明、分类标签与 `research` 核对状态（pixabay/skillsmp 需人工过人机验证；Excalidraw 与 diagrams.net 按各自官方说明核对免费范围与步骤）；`removed[]` 记录已下线条目（wymp3.com），导入脚本按 URL 精确清理且拒绝重新收录 |
| `import-report.json` | `node scripts/import-local-installers.js` | 最近一次 dry-run / apply 的逐条状态、`metadataUpdated`、资源与文件总数、管理员与投稿计数、问题列表 |
| `website-import-report.json` | `node scripts/import-websites.js`（dry-run / apply） | 最近一次网站收录同步的计划、备份路径、新增/更新/删除计数、删除前后总数与软件未变化校验；测试通过 `WEBSITE_IMPORT_REPORT` 写入隔离目录，不会改动此文件 |

约定：

- 版本号只写数字部分，括号里的来源说明移到 `notes`（导入脚本对 `version` 有 40 字上限，超了整体不落盘）。
- 每条都要写 `versionSource`：说明版本号来自文件名、安装包 VersionInfo 还是在线安装器；安装引导器与应用版本不一致时（驱动总裁、ChatGPT、Claude、Zotero）必须写清各自是什么版本。
- 静态 VersionInfo 只用于「版本来源」与核对，不直接覆盖用户看到的版本号（否则 `CrossDesk` 会显示成 `v1.7.7-20261124`）。
- 教程一律存 `https://www.bilibili.com/video/BV…`，点赞数是核查时刻的 `stat.like` 快照，会随时间小幅变动；`verify-tutorials.js --apply` 会同时写回映射、研究分片与数据库，避免重跑 `build-app-mapping.js` 时回退。
- 教程性质：`tutorial`（逐步操作）或 `demo`（演示/介绍）。云析 YunX 只有偏介绍的 194 赞视频，标为 `demo`，页面显示「演示 / 介绍」并给「看演示视频」按钮。
- 找不到合适教程的条目 `tutorial` 为 `null`，在报告里单独列缺项（当前为 Clash Verge Rev，已用 7 组关键词逐页检索确认）。

重新生成顺序：

```powershell
node scripts/build-app-mapping.js          # 读取 version-info + metadata-fixes 重新合成映射
node scripts/import-local-installers.js --dry-run
node scripts/verify-tutorials.js           # 需要时加 --apply 刷新点赞（会同步研究分片）
node scripts/import-local-installers.js --apply   # 已导入的条目只同步元数据，不重复复制安装包
```

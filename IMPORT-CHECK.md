# 导入复核速查（I1–I10）

一次跑完全部与本轮导入有关的验证（在 `resource-hub/` 下）：

```powershell
node scripts/import-local-installers.js --dry-run   # 期望：已导入 19，本次导入 0，问题 0，元数据可同步 0
node scripts/import-local-installers.js --apply     # 期望：已导入 19，无需备份，元数据已同步 0 条（幂等）
node scripts/verify-tutorials.js                    # 期望：差异 0（clash-verge 单独列为缺项）
node scripts/download-audit.js                      # 期望：抽查 4 条，通过 4
node tmp/check-metadata.js                          # 只读：19 条的版本、版本来源、教程性质
node tmp/formal-state.js                            # 只读快照：resources 19 / files 19 / admins 0
npm test                                            # 期望：79/79 + 43/43
```

元数据修正（首轮审查 `REVIEW-import.md` 五项）：

```powershell
node scripts/scan-versioninfo.js          # 只读扫描源安装包 VersionInfo → content/version-info.json
node scripts/build-app-mapping.js         # 重新应用 content/metadata-fixes.json（版本、来源、教程性质）
node scripts/verify-tutorials.js --apply  # 刷新点赞：同时写回映射、研究分片与数据库，重跑不回落
node scripts/import-local-installers.js --apply   # 已导入条目只更新元数据，不重复复制安装包
git check-ignore -v --no-index backups/2026-11-29T07-37-02-214Z/shiyong.db   # 期望命中 .gitignore:10
```

`verify-tutorials.js` 的点赞比较容差是「1% 且不少于 20」：点赞会一直变，
它只用于佐证「相对高赞」，真正的不变量是 BV 号、标题与 UP 主。

其它产物：

- `content/source-manifest.json`：19 个源安装包的字节数与 SHA-256
- `content/version-info.json`：源安装包的只读 VersionInfo（版本号的来源依据）
- `content/metadata-fixes.json`：人工审查后的版本 / 来源 / 说明 / 教程性质修正
- `content/windows-apps.json`：导入映射（官网、版本与来源、简介、步骤、分类、教程）
- `content/import-report.json`：最近一次导入的逐条状态与总量（含 `metadataUpdated`）
- `evidence/import-*.log`：dry-run / apply / 元数据修正 / 教程核对 / 下载抽查的控制台记录
- `evidence/test-log.txt`、`evidence/formal-instance.txt`：回归与正式库快照
- `evidence/detail-version-source-1200.png`、`evidence/detail-metadata-demo-1200.png`：详情页展示「版本来源」与「演示 / 介绍」

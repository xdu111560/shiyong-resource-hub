# 内容维护与清单同步

后台是当前实例的即时编辑入口；版本化清单是受控输入。两者不能互相覆盖：后台改动要先导出、审查、回写清单并提交 Git；清单同步也不能整库覆盖后台内容。

## 两类清单的分工

| 清单 | 内容 | 同步命令 |
| --- | --- | --- |
| `content/websites.json` | 网站导航条目（名称、URL、分类、简介、步骤） | `node scripts/import-websites.js --dry-run` / `--apply` |
| `content/content-research.json` | 第二轮内容字段（人群、推荐、费用、限制、核验状态与日期、来源） | `node scripts/sync-content-fields.js --dry-run` / `--apply` |

软件条目的版本/教程等基础资料由安装包导入流程维护；已停用的安装包导入脚本会拒绝 `--apply`，不要再用它覆盖现有条目。

## 推荐流程

1. 后台修改资源，确认页面效果。
2. 用受控 CLI 导出当前内容：

   ```bash
   node scripts/export-content.js --out content/export-2026-12-01.json
   ```

   导出包含资源公开维护字段（基础资料、第二轮内容字段、版本与教程字段）和分类；不含管理员、投稿联系方式、私有附件或修改记录。

3. 人工审查导出文件，把确认过的字段分别回写到 `content/websites.json` 或 `content/content-research.json`，提交 Git。
4. 先 dry-run，检查差异计划：

   ```bash
   node scripts/sync-content-fields.js --dry-run
   ```

   计划写入 `tmp/sync-content-plan.json`（报告 `tmp/sync-content-report.json`），包含源文件哈希、数据库基线指纹和每条资源的完整前后差异。计划与报告属于临时产物，不提交 Git。

5. 计划审查通过后再 apply：

   ```bash
   node scripts/sync-content-fields.js --apply
   ```

   apply 只在同一事务内核对「计划记录的源哈希 + 数据库基线 + 每字段前值」，任何变化都以 `BASELINE_CONFLICT` 零写入退出（退出码 2），必须重新 dry-run。apply 不会重写计划；同一计划重复 apply 不会产生额外变更。

6. 核对修改记录与线上页面，提交清单变更。

## 约束

- 同步只更新第二轮内容字段，不改名称/简介/正文/状态/分类。
- 身份匹配使用「类型 + 完整规范化 URL（协议/host 小写，path 与 query 保留）+ 平台」，仅支持显式 `aliases`，歧义或重复来源直接拒绝。
- 软删除条目不会被任何清单同步或网站导入复活。
- 后台、投稿批准与 CLI 同步都会写入修改记录，来源分别为 `admin`、`submission`、`cli`。
- 不提供公开远程命令，也不自动推送 Git。
### 网站导航清单（`import-websites.js`，v2 计划式）

网站清单与字段清单一样分两步，`--apply` 不再自己重建计划：

1. `node scripts/import-websites.js --dry-run`：读取 `content/websites.json` 与当前数据库，把完整计划写到 `tmp/website-import-plan.json`，包含 `sourceHash`、数据库基线 `baseFingerprint`、每条 `changed` 前后的字段差异，以及 removed（下架）项。报告默认写到 `content/website-import-report.json`（可用 `WEBSITE_IMPORT_REPORT` 改路径）。
2. 人工检查计划后再执行 `node scripts/import-websites.js --apply`：必须读到同一份计划，先比对源文件哈希与数据库基线；dry-run 之后源被改或后台改过数据，都会 `SOURCE_CONFLICT` / `BASELINE_CONFLICT` 退出码 2，且不写任何数据。
3. apply 在同一个事务里再次校验源哈希、数据库基线与每条记录的前值哈希，然后整批创建/更新/删除并写修改记录；任何一步失败（包括审计写入失败）整批回滚。备份在进入事务前完成，事务内使用此刻的最新基线，不会拿过期备份覆盖新改动。
4. 已软删除（回收站）的网站不会被清单复活，计划里标记为 `skip-trashed`。

`tmp/website-import-plan.json` 与 `tmp/sync-content-plan.json` 都是本地临时产物，不提交 Git；后台修改后要回到清单时，先导出（`node scripts/export-content.js --out tmp/export.json`），再人工合并进 `content/*.json`，重新 dry-run 审核差异。
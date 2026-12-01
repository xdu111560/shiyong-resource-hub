# 内容维护与清单同步

后台是当前实例的即时编辑入口；`content/websites.json` 是版本化的受控清单。两者不能互相覆盖：后台改动要先导出、审查、回写清单并提交 Git，清单同步也不能整库覆盖后台内容。

## 推荐流程

1. 后台修改资源（名称、简介、推荐理由、费用、核验、步骤、教程等）。
2. 导出当前内容（管理员或受控 CLI）：

   ```bash
   node scripts/export-content.js --out content/export-$(date +%Y%m%d).json
   ```

   导出只包含资源与分类的公开维护字段，不含管理员、投稿联系方式、私有附件或修改记录。

3. 人工审查导出文件，把确认过的字段回写到 `content/websites.json`（或对应维护清单）。
4. 运行同步预览，检查差异计划：

   ```bash
   node scripts/sync-content-fields.js --dry-run
   ```

   dry-run 会写 `content/round3-sync-plan.json`，其中记录基线指纹与逐条差异。

5. 确认计划后再执行：

   ```bash
   node scripts/sync-content-fields.js --apply
   ```

   apply 会重新计算基线指纹；若 dry-run 之后后台又改过数据，会以 `BASELINE_CONFLICT` 退出（退出码 2），必须重新 dry-run。软删除的条目不会被清单复活，歧义/重复来源会被跳过。

6. 核对修改记录与线上页面，提交清单与导出文件的审查结果到 Git。

## 约束

- 同步只更新内容字段，不改名称/简介/正文/状态/分类/教程。
- 身份匹配使用「类型 + 完整规范化 URL + 平台」；仅支持显式 `aliases`，不做模糊匹配。
- 后台、投稿批准与 CLI 同步都会写入修改记录，来源分别为 `admin`、`submission`、`cli`。
- 不提供公开远程命令，也不自动推送 Git。

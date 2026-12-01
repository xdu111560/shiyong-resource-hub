# 交接：后台/前台筛选下拉统一（tasks/admin-filter-dropdown）

> 因用户限时（15 分钟）暂停，按指令在第 12 分钟收尾：**未部署、未改生产**。当前实现与验证状态如下。

## 已完成并验证

- 后台（D1–D6）：上一轮已完成并上线，线上对应提交 `58167e9`，本工作流再次回归 **26/26 通过**。
- 前台（D7–D9，按用户追加要求实现，SPEC 正文尚未含 D7–D9 条目）：
  - `/` 首页「类型」下拉、`/websites` 分类与排序、`/software` 平台/分类/排序、`/submit` 平台与建议分类，全部复用同一个 `public/assets/filter-select.js`，原 `<select>` 仍是唯一值源。
  - 各页触发器沿用该页原尺寸与圆角（前台脚本新增 `inherit`/`block` 两种样式继承模式：先量后藏，避免隐藏后量到 1px）。
  - 前台回归脚本 `scripts/front-filter-dropdown-evidence.js`：**13/13 通过，EXIT=0**，覆盖增强/菜单/写回/地址栏/后退/键盘/外点/390/320 触摸/减少动效/隐藏必填 select 可聚焦。
  - 证据：`evidence/admin-filter-dropdown/front-ui-regression.txt`、`front-ui-regression.json`、截图 `13/14/15-*.png`。
- `npm test` 全链 EXIT=0（72/28/7/17/6/31/63/10）；`git diff --check` 无空白错误。

## 未完成（下次继续）

1. **未部署**：前台新增尚未发布；生产仍是 `58167e9`（后台下拉版）。下一次需按已推 SHA 走一次同流程：备份 → 隔离演练 → 覆盖 → 重启 → 核对计数 32/8/24/3/1、health 200、admin 401、文件哈希，并在**公开页面**截图 `/websites` 全部分类真实展开菜单。
2. `tasks/admin-filter-dropdown/SPEC.md` 里的 D7–D9 条目（由 Codex 追加）需要与其对齐后再做最终验收表。
3. `evidence/admin-filter-dropdown/README.md` 尚未补 D7–D9 章节与行号。
4. 一个已知的测试脚本细节：投稿页触发器在视口坐标下偶发被字段标签遮挡，回归脚本改用「聚焦 + Space」打开（产品本身点击正常，后台/前台其它页均为真实鼠标点击）。

## 变更清单（本次未提交/已提交见 git log）

- `public/assets/filter-select.js`：`measureInheritedStyle()` / `applyInheritedStyle()`、`data-filter-select="inherit|block"`、先量后藏。
- `public/assets/app.css`：`select.select-native` 与 `.select.select-native` 并列（后台 `.select-compact` 特异性更高，只写元素选择器会把原生 select 露出来）、`.select-trigger.is-inherit` 间距。
- `public/index.html`、`public/websites.html`、`public/software.html`、`public/submit.html`：引入 `filter-select.js` 并标注 `data-filter-select`。
- `scripts/front-filter-dropdown-evidence.js`（新增）。
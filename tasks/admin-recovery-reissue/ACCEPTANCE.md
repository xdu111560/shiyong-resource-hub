# 管理员补发访客恢复凭证 · 验收记录（第二轮）

- 任务规格：`tasks/admin-recovery-reissue/SPEC.md`（含「Codex 第一轮验收退回」4 点）
- 范围：本地实现 + 本地测试 + 截图证据；**未提交、未推送、未部署**，未调用真实用户补发接口。
- 数据库：全部测试与截图使用隔离目录（`tests/.tmp-admin-reissue`、`tests/.tmp-reissue-ui`），测试结束由进程自行删除（已实测两个目录均不存在）；`data/shiyong.db` 未被读写。
- 凭证与密码：日志、截图、回复中均未出现明文恢复凭证或管理员密码；截图前把凭证输入框内容替换为同长度圆点；测试只断言凭证长度/格式，不读取明文。
- 保留用户既有改动：`README.md`、`docs/local-online-operations.md`、`tasks/local-online-maintenance-guide/` 未改动内容。

## Codex 第一轮退回 4 点 · 修复对照

| 退回项 | 修复 | 证据 |
| --- | --- | --- |
| 1. 迟到响应不得复活/串号，成功接力不能依赖弹窗 open；需真实前端行为测试 | `admin.js:1911` 每次提交记录代次 `attempt`；`admin.js:1914` `stale()` 同时校验代次、目标 ID、确认框是否仍打开，成功/失败都在 `admin.js:1922`、`admin.js:1931` 先行丢弃；成功路径用显式接力标记 `suppressCloseClear`（`admin.js:1926`），不再依赖弹窗 `open` 判断；关闭/退出/切换目标分别作废代次（`admin.js:1857`、`admin.js:74`、`admin.js:2001`）；`admin.js:1859` 在每次打开弹窗时复位接力标记；`admin.js:1992`、`admin.js:2000` 处理异步 close 事件迟到（同弹窗已重开、另一弹窗已承载新状态时不清空新状态） | `tests/admin-reissue-ui-test.js` 5 个 check 全通过（真实 Chrome + 真实请求 + CDP Fetch 在响应交付前暂停）：成功接力；请求中关窗；退出登录；切换目标；迟到 403。`npm test` 输出 `5/5 项通过` |
| 2. 手机截图 X 原生灰方块 | `app.css:5031-5072` 新增作用域 `.reissue-modal .modal-close`：40px 圆形细描边、15px 叉线、hover/focus-visible、`pointer: coarse` 下 44px 触达；不影响其他弹窗 | 10 张截图全部重拍（`tasks/admin-recovery-reissue/evidence/`）：确认弹窗与结果弹窗的关闭按钮均为圆形细描边；手机弹窗实测 `top 108.9 / bottom 735.1 / innerHeight 844`，完整在屏 |
| 3. 管理员补发审计 action 与用户自助混淆；原 `visitor.recovery` 说明错误 | 新增独立动作 `visitor.recoveryReissue`（`server/audit.js:62-63`），管理员补发写该动作（`server/visitors.js:1162`）；用户自助仍写原有 `visitor.recovery`（`server/visitors.js:839`）；后台标签区分（`admin.js:326`：`visitor.recovery`→「用户再生成凭证」、`visitor.recoveryReissue`→「管理员补发恢复凭证」）；修改记录筛选两项（`public/admin.html:183-184`）；测试断言补发后 `visitor.recovery` 行数为 0 | 测试 check「R3+R6 专用审计…」；`tests/admin-recovery-reissue-test.js` 14/14 |
| 4. 先验密码再载入目标；测错误密码 + 不存在 ID | `server/visitors.js:1114` 起：限流 → 原因/密码必填 → 读管理员并校验口令（错误 403 `INVALID_CREDENTIALS`）→ 清登录失败计数 → 才 `adminLoadVisitor` → 状态/原因校验 → 事务；错误口令与不存在/非法 ID 返回一致的 403，不泄漏目标存在性 | 测试 check「R2 先校验口令再载入目标：错误密码 + 不存在/非法 ID 返回 403，不泄漏目标存在性」；`npm test` 全绿 |

## 改动文件清单

| 文件 | 关键行 | 说明 |
| --- | --- | --- |
| `server/visitors.js` | 35、1101、1114–1164、1162、1166、839 | `REISSUE_NOTE_MAX`、`reissuePasswordKey`、`reissueVisitorRecovery`（双重限流→先校验口令→再载入目标→封禁拒绝→事务内替换 hash + 专用审计 `visitor.recoveryReissue`）；口令错误 403 而非 401 |
| `server/routes/admin.js` | 42、386–402 | `POST /api/admin/visitors/:id/recovery`；只注册 POST；成功 `Cache-Control: no-store`、`Pragma: no-cache`；429 带 `Retry-After` |
| `server/config.js` | 81–82 | `ADMIN_REISSUE_RATE_MAX`（默认 10/窗口）、`ADMIN_REISSUE_RATE_WINDOW_MINUTES`（默认 60 分钟） |
| `server/audit.js` | 61–63 | 原有 `visitor.recovery`（用户自助）+ 新增 `visitor.recoveryReissue`（管理员补发） |
| `public/admin.html` | 183–184、366–411 | 修改记录筛选区分两个动作；确认弹窗（目标昵称/公开 ID、旧凭证失效提示、必填原因 ≤200 字、当前管理员密码、错误区、防重复提交）与结果弹窗（只读凭证、复制、下载 .txt、我已保存） |
| `public/assets/admin.js` | 8、74–78、326、1662、1813–1846、1855–1871、1875–1888、1890–1947、1949–1979、1981–2007 | 代次 `reissueAttemptSeq`；登出清理；动作标签；封禁禁用 + `reissue-trigger` 类；打开/结果/提交（stale 丢弃 + 接力标记，打开时复位）/复制/下载/close 事件防迟到清理 |
| `public/assets/app.css` | 4908–4909、5031–5072、5075–5083 | 补发弹窗目标行与警告条；补发弹窗圆形关闭按钮（桌面 40px / 触屏 44px）；封禁身份禁用按钮的可见禁用态（颜色/光标/透明度） |
| `package.json` | 14 | `npm test` 末尾接入 `tests/admin-recovery-reissue-test.js && tests/admin-reissue-ui-test.js` |
| `tests/admin-recovery-reissue-test.js` | 全文件，14 个 check | 安全边界集成测试（隔离库；结束时删除临时目录） |
| `tests/admin-reissue-ui-test.js` | 全文件，5 个 check + 截图 | 真实浏览器行为测试（隔离库 + 系统 Chrome + CDP；找不到 Chrome 默认失败，可显式 `REISSUE_ALLOW_NO_BROWSER=1` 跳过；结束等待 Chrome 退出并重试删除临时目录） |

## R1–R8 验收

| 需求 | 结论 | 证据 |
| --- | --- | --- |
| R1 后台入口 + 确认弹窗文案 + 封禁不可补发 + 可访问性 | 通过 | `public/admin.html:366`（确认弹窗）、`:382`（密码框）、`:402`（只读凭证）；`public/assets/admin.js:1662`（`reissue-trigger`）、`:1664-1666`（`disabled` + `title` + `aria-disabled`）；`app.css:5075`（禁用态样式）；截图 `evidence/reissue-desktop-2-confirm.png`、`mobile-3-confirm.png`、`reissue-desktop-6-banned-disabled.png`（封禁行按钮明显灰化）；关闭按钮为作用域圆形按钮，键盘关闭沿用原生 `<dialog>` |
| R2 鉴权/同源/CSRF/密码/限流/ID 与状态校验（先验密码再载入目标） | 通过 | `server/visitors.js:1114-1164`；`server/routes/admin.js:387`；测试 check：未登录/CSRF/跨源/密码错误 403/参数 400/未知 ID 404/封禁 403/密码限流/接口限流，以及「先校验口令再载入目标：错误密码 + 不存在/非法 ID 返回 403」 |
| R3 事务替换凭证 + 专用审计 + 保留资料/会话 + 回滚 | 通过 | `server/visitors.js:1152-1163`；测试 check：“成功补发…旧会话保留…库内只有 hash”“重复补发…”“事务失败整体回滚…” |
| R4 仅当次返回 + no-store + 明文不落库/日志/存储 + GET/HEAD 无副作用 | 通过 | `server/routes/admin.js:395-397`；`server/visitors.js:1167`；测试 check：“GET/HEAD 不生成凭证…”“列表接口与回复不含凭证明文…”“审计…不含凭证/密码”；`npm run check:secrets` 退出码 0 |
| R5 结果弹窗只读/复制/下载 + 关窗清理 + 防重复 + 迟到响应不复活/不串号 | 通过 | `public/admin.html:394-411`；`public/assets/admin.js:1813`（状态）、`:1817`（清理）、`:1875`（结果展示）、`:1911-1947`（代次与 stale）、`:1949`（复制）、`:1962`（下载）、`:1989-2007`（close 迟到保护：`:1992` 同弹窗重开、`:2000` 另一弹窗已承载新状态）；`tests/admin-reissue-ui-test.js` 5/5：成功接力、请求中关窗不复活、退出不复活、切换目标不串号、迟到 403 不污染；截图 `reissue-desktop-4-result-masked.png`、`mobile-4-result-masked.png`（凭证为圆点） |
| R6 不新增管理员/权限，不改前台入口，审计可读 | 通过 | `server/audit.js:61-63`（两个动作区分）；`public/assets/admin.js:326`（动作标签）；`public/admin.html:183-184`（筛选两项）；测试 check：“专用审计…后台修改记录可读”、且断言补发后 `visitor.recovery` 行数为 0；`npm test` 全绿（含 `visitors-test.js` 前台自助恢复） |
| R7 自动测试纳入 npm test + 完整输出 + 桌面/手机证据 | 通过 | `package.json:14`；`npm test` 退出码 0（14/14 + 5/5）；UI 测试多次 5/5；`npm run check:secrets` 退出码 0；10 张截图由 `REISSUE_EVIDENCE_DIR=... node tests/admin-reissue-ui-test.js` 在隔离库上重新生成（2026-12-09 18:48），不再依赖一次性脚本 |
| R8 交付清单 + 行号 + 测试与截图路径，保留用户改动、不提交不部署 | 通过 | 本文件；`git status --short` 见下；未 `git add/commit/push`；未部署 |

## 测试与命令证据

```text
npm test              → 退出码 0（admin-recovery-reissue-test.js 14/14；admin-reissue-ui-test.js 5/5）
                       运行后 tests/.tmp-admin-reissue 与 tests/.tmp-reissue-ui 均不存在（Test-Path=False）
npm run check:secrets → 退出码 0（138 commits / 5.86 MB，no leaks found）
REISSUE_EVIDENCE_DIR=tasks/admin-recovery-reissue/evidence node tests/admin-reissue-ui-test.js
                      → 5/5，退出码 0，重拍 10 张截图
```

`npm test` 尾部关键输出（同一次运行）：

```text
PASS  R2 未登录 401、缺 CSRF 403、跨源 403：凭证 hash 均不变
PASS  R2 管理员密码错误 403（会话仍有效，前端不会误退出）、不回显密码、不写成功审计、凭证不变
PASS  R2 参数校验：缺原因/原因超长/缺密码 400、非法 ID 400、未知 ID 404
PASS  R2 先校验口令再载入目标：错误密码 + 不存在/非法 ID 返回 403，不泄漏目标存在性
PASS  R2 封禁身份 403 安全拒绝，凭证不变
PASS  R3+R4 成功补发：200、no-store、格式合法、旧凭证失效、新凭证恢复同一身份、旧会话保留…
PASS  R3+R6 专用审计：记录管理员、公开 ID、原因与动作，后台修改记录可读，且不含凭证/密码
PASS  R3 重复补发：第二次后第一次新凭证失效，只保留最新有效；旧会话仍不受影响
PASS  R4 GET/HEAD 不生成凭证、不改 hash，只接受 POST
PASS  R3 事务失败整体回滚：审计写入失败时凭证 hash 不变
PASS  R2 管理员密码错误限流：连续错误后 429 + Retry-After，且不生成凭证
PASS  R2 接口调用限流：同一管理员超限后 429 + Retry-After，且不生成新凭证
PASS  R4 列表接口与回复不含凭证明文；下载文件可被 recovery-file.js 解析回同一凭证
PASS  R5 前端静态守卫：确认弹窗、结果弹窗、密码框、只读凭证、关闭清理与文件兼容
14/14 项通过
PASS  R5 成功接力：关闭确认框后结果弹窗显示凭证，密码/原因已清空，关闭结果框后凭证清空
PASS  R5 请求中关闭确认框：迟到成功不打开结果、不回填凭证/目标
PASS  R5 退出登录后迟到响应不复活凭证；登录界面保持
PASS  R5 请求中切换目标：迟到响应不串号，新目标弹窗保持自身信息
PASS  R5 请求中关闭后迟到失败：不显示错误、不污染下一次打开
5/5 项通过
```

（事务回滚用例会故意让审计写入失败，因此 stderr 里有一条 `[shiyong] request failed POST /api/admin/visitors/1/recovery Error: unknown audit action: visitor.recoveryReissue`，属预期输出，不影响结果。）

## 截图证据（`tasks/admin-recovery-reissue/evidence/`，2026-12-09 18:48–18:49 重拍）

- `reissue-desktop-1-visitors.png`：桌面访客列表与「补发凭证」入口
- `reissue-desktop-2-confirm.png`：桌面确认弹窗（圆形关闭按钮）
- `reissue-desktop-3-filled.png`：填写原因与密码（密码为掩码）
- `reissue-desktop-4-result-masked.png`：桌面结果弹窗，凭证已替换为圆点
- `reissue-desktop-5-error.png`：密码错误提示，弹窗保持打开且管理员仍登录
- `reissue-desktop-6-banned-disabled.png`：封禁身份按钮禁用且明显灰化
- `mobile-1-visitors.png`：390×844 访客列表
- `mobile-2-visitors-actions.png`：390×844 横向滚动到操作列，「补发凭证」可触达
- `mobile-3-confirm.png`：390×844 确认弹窗（圆形细描边关闭按钮，弹窗完整在屏）
- `mobile-4-result-masked.png`：390×844 结果弹窗，凭证已遮盖

## 工作区状态

```text
 M README.md                     ← 用户既有改动，保留
 M package.json
 M public/admin.html
 M public/assets/admin.js
 M public/assets/app.css
 M server/audit.js
 M server/config.js
 M server/routes/admin.js
 M server/visitors.js
?? docs/local-online-operations.md        ← 用户既有
?? tasks/admin-recovery-reissue/          ← 本任务（规格 + 验收 + 截图）
?? tasks/local-online-maintenance-guide/  ← 用户既有
?? tests/admin-recovery-reissue-test.js
?? tests/admin-reissue-ui-test.js
```

`git diff --stat`：9 个文件（实现相关），不含未跟踪的任务目录与两个新测试文件。

## 已知边界与说明

## Codex 最终复核（2026-12-09）

结论：本地实现通过验收，未提交、未部署线上。DSH 第一轮问题已退回修正。

| R | 结论 | Codex 核对的证据 |
|---|---|---|
| R1 | 通过 | admin.html:366 确认表单及必填项；app.css:5031 局部圆形关闭按钮；已目视 mobile-3-confirm.png，桌面证据由 DSH 提供 |
| R2 | 通过 | visitors.js:1141 验证当前管理员密码，:1148 才载入目标；routes/admin.js:387 受保护 POST；baton 独立运行全量测试退出码 0 |
| R3 | 通过 | visitors.js:1155 事务及 :1162 专用审计；14项 API 测试覆盖旧凭证失效、新凭证恢复、会话保留、隔离及回滚，baton 全量执行通过 |
| R4 | 通过 | routes/admin.js:393 禁缓存；visitors.js 复用只保存哈希的发行函数；全量集成及密钥扫描退出码 0 |
| R5 | 通过 | admin.js:1911 操作代次、:1914 stale、:1922/:1931 丢弃过期成功/失败，:1926 显式接力；Codex 独立执行 tests/admin-reissue-ui-test.js，真实 Chrome 五项 5/5、退出码 0 |
| R6 | 通过 | audit.js:63 visitor.recoveryReissue；admin.js:326 区分用户再生成与管理员补发；原有自助恢复回归随 npm test 通过 |
| R7 | 通过 | package.json:14 纳入两个新测试；baton 独立 npm test 退出码 0（62.5秒），check:secrets 退出码 0；Codex 另跑 UI 行为测试 5/5 |
| R8 | 通过 | git status -sb 已核对，原用户 README/docs/维护流程修改保留，新测试与本任务文件未提交；没有部署和真实用户补发操作 |

机械设计扫描已执行：提示集中在既有隐藏图标预览、字体及背景样式；本次仅保留作用域 UI 修改，不扩展改版。
两轮 DSH 执行共自动允许 40 次本地权限请求（沙箱 ACL 故障的文件读取/测试/截图等）；未要求用户提供密码或恢复凭证明文。

- 补发只替换 `visitor_credentials` 中该访客的一行 hash，不新增/删除会话，因此原设备保持登录符合规格。
- 口令错误采用 403（`INVALID_CREDENTIALS`）：管理员会话依然有效，仅本次敏感操作口令不符；401 仅用于真正未登录，避免前端 `adminFetch` 误触发退出。
- 口令先于目标载入校验：错误口令者无法通过 400/404 探测访客是否存在。
- 审计动作区分：用户自助恢复写 `visitor.recovery`，管理员补发写 `visitor.recoveryReissue`；旧动作说明已在 `audit.js` 注释中修正。
- 手机端沿用现有后台表格横向滚动交互，未改版式。
- 接力标记 `suppressCloseClear` 在每次打开确认弹窗时复位（`admin.js:1859`），避免残留标记跳过真实取消/关闭时的敏感清理；close 事件另有双重迟到保护。
- 封禁按钮除 `disabled`/`aria-disabled`/title 外，新增作用域禁用态样式（`app.css:5075-5083`），禁用与可用肉眼可辨。
- 行为测试找不到 Chrome/Edge 时默认 **失败**（避免 CI 静默跳过）；仅在显式设置 `REISSUE_ALLOW_NO_BROWSER=1` 时跳过。
- 测试结束自动删除隔离目录；UI 测试会等待 Chrome 退出后重试删除，失败时输出 `WARN`。




# 第一期实现验收

由 Codex 直接实现与检查，未交给 DSH。实际发布结果单独保存在 `evidence/admin-icon-discovery/deploy/`，成功部署后以该记录为准。

| 编号 | 本地验收 | 核对证据 |
| --- | --- | --- |
| R1 | 通过 | `public/assets/admin.js:530` 取消和代次；`:541` 候选；`:562` 抓取；`public/admin.html:507` 候选区域；四尺寸截图及 browser-check.txt |
| R2 | 通过 | `server/icon-discovery.js:7` 页面解析；`:22` manifest/同源/去重/排序；`server/icon-image.js:6` ICO；新增测试及现有 icon-admin-test.js 的动画拒绝测试 |
| R3 | 通过 | `server/icon-network.js:6` URL；`:18` DNS固定、跳转与读流限额；`server/routes/admin.js:231` 频率/并发；鉴权/CSRF/DNS/压缩/超时/429 原始断言见日志 |
| R4 | 通过 | `server/db.js:177` 添加式迁移；`server/icons.js:279` 私有暂存，`:345` 保存来源；`server/routes/admin.js:296` 暂存归属；取消/过期/保存/审计/手动上传/异步隔离均有测试 |
| R5 | 本地通过，部署后核对 | npm-test.txt 全套零失败；browser-check.txt 为17组API/安全测试加真实Chrome四尺寸及交互；Git/生产SHA、备份演练、数据计数和HTTP校验由部署日志及 verification.json 记录 |

已目视查看 1440 与 390 截图：候选与原有后台圆角/蓝色控件协调，手机纵排，不撑破弹窗。768 与320也经过浏览器溢出断言并留图。未更换Logo、首页背景或前台资源内容。

额外真实网络检查：本机安全读取 Excalidraw 官网首页成功，发现同源 Apple Touch Icon、32/16 PNG及Webmanifest；测试本身没有绑定或替换正式图标。

本地已有4173预览进程不属于本次隔离测试服务。此前自动审批拒绝过重启该进程，本次未绕过；打开旧预览仍可能需要用户手动重启。新增代码由自启自停的临时服务完成浏览器验收。

保留用户自有的 README.md、docs/local-online-operations.md 与 tasks/local-online-maintenance-guide/ 未提交改动，不纳入本次提交和部署包。

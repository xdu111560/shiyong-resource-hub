# 链接导入第一期验收

Codex直接实现并验收，未交给DSH。发布后以 `evidence/link-import/deploy/verification.json` 和 `deploy-log.txt` 为线上凭据。

| 编号 | 本地结论 | 实际核对的文件与证据 |
| --- | --- | --- |
| L1 | 通过 | `public/assets/admin-import.js:58` 入口；`:71` 读取流程；`public/admin.html:463` 专用弹窗；`public/assets/admin.js:836` 保留原编辑与刷新；4尺寸截图，真实Chrome网站草稿/发布与软件选择测试 |
| L2 | 通过 | `server/link-import.js:37` 元数据与JSON-LD；`:64` GitHub固定API、受限网站手动路径及图标复用；live-sources.json中Excalidraw和ollama真实读取成功、创建资源0条 |
| L3 | 通过 | `server/link-import.js:13` URL键、`:24` 重复；`:116` 事务内再次检查；后端12组测试含409并发/缺必填/审计回滚；Chrome验证取消清理、失败保留编辑、旧响应不污染新弹窗、重复入口打开原条目 |
| L4 | 通过 | `server/routes/admin.js:232` 共享限额、`:249` 预览、`:250` 保存、`:254` 导出；沿用鉴权/CSRF及安全读流；既有17组图标安全测试仍通过；不可信网页文本注入浏览器测试未执行；导出无会话、管理员信息及图标原件 |
| L5 | 本地通过，发布后核对 | npm-test.txt全套零失败；browser-check.txt包含12组专项与真实Chrome交互；生产数据计数、备份演练及准确SHA文件哈希由部署凭据记录 |

已目视查看1440和390截图并据此调整：默认只预选图标，不铺开候选卡；来源、其他图标与更多设置折叠，手机首屏可看到名称与简介。768和320也有溢出断言及截图。

机械设计扫描已运行一次。隐藏且由JS赋src的图标预览被静态规则报缺src，实际有hidden控制，浏览器图像正常。其余告警为原有全局字体、背景和弹窗样式；本次保持既有视觉，不重做首页。

本地旧4173预览此前重启被自动审批拦截，本次未绕过；功能与界面在隔离、自启自停实例中验证。新安装与下载不涉及额外软件，测试目录位于D盘。

用户原有README.md、docs/local-online-operations.md、tasks/local-online-maintenance-guide/不纳入提交。未修改前台资源条目或生产个人数据。

连续添加复核：保存后重新读取同一URL，切换到重复提示时清除旧成功面板，避免旧「继续编辑」按钮指向错误状态；新增真实浏览器回归断言通过，全套npm test再次通过。

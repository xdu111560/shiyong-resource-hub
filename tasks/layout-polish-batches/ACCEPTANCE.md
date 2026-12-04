# Codex分批验收

## B1（2026-12-04）

验收提交：0242b02780f965622069498395c78f00ed54b36b

| R | 结论 | Codex实际核对的证据 |
| --- | --- | --- |
| B1-R1 | 通过 | sy-neon.css:13、74、178；report.md实测间距与四断点卡高；home-390-first-screen.png及home-1440-first-screen.png：取消固定比例，长文本自然增长 |
| B1-R2 | 通过 | app.css:5066、5113；home-390-first-screen.png首张卡可见名称和用途；320/390无横向溢出指标 |
| B1-R3 | 通过 | app.css:5173、submit.html:128；submit-390-first-screen.png名称框可填；隔离真实投稿回执、错误可见性报告 |
| B1-R4 | 通过 | app.js:145–179（逐资源平台去重及兼容回退）、db.js:330/411（只更新旧默认描述），software-390-first-screen.png、metrics.json平台总数与跨平台样本 |
| B1-R5 | 通过 | dsh-baton独立运行npm test exit0（74.8秒）；npm-test.log末尾EXITCODE:0、55项浏览器断言；git diff --check通过；用户原有三项文件仍保留未提交状态 |

范围：未部署，未推送，不触碰生产数据库；本地旧4173未重启。DSH的20次插件自动允许审批已向用户披露。

交给B2的视觉跟进：五平台快捷入口现占多行、软件统计说明偏长，应在保留B1真实统计和可达性的前提下分组、降低次要信息权重。不要恢复旧固定比例，也不要把平台重新限为两个。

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

## B2初验（2026-12-05）

实现8f536ff6d4e08cce25c3857c54724b10f721016e，报告HEAD81805534c665984353c1e7e2691e6afb148cd8c1。dsh-baton独立npm test exit0，45.4秒；用户三个自有脏文件未被提交。20次插件自动允许审批已披露。

| R | 结论 | Codex核对 |
| --- | --- | --- |
| B2-R1 | 未过 | software-320-first.png新增“分平台明细”深色字在深色背景几乎不可读；app.css:5271–5273用var(--ink-2)和--muted但未适配星空；须明确深色场景前景色、正常/悬浮/键盘态及实际对比度 |
| B2-R2 | 通过 | home-390-first.png、home-320-first.png；179项日志含长中文编辑、清除、类型、Enter/鼠标/触屏；保留搜索组件署名与结构 |
| B2-R3 | 未过 | site.js:333–375显示实名平台、移除零留言占位、无嵌套链接通过；但摘要与推荐仍双重裁切，断言仅验证clamp=3，未证明完整用途和重要限制可读；需至少一句完整、非疑问的用途说明，不能只截掉句尾 |
| B2-R4 | 通过 | 首页两处问句保留，列表英文眉题中文化，真实统计折叠；截图与源码匹配 |
| B2-R5 | 存疑 | npm test与无溢出指标通过；需补R1可读性和R3完整用途的实际截图/语义断言后才能全批通过 |

返工范围：只修B2-R1/R3及对应证据，不扩大重构；修完再执行B3，最终由Codex核对修正与B3证据，任何未过不得部署。

## B2返工复验（2026-12-05）

返工提交65b98e67933b9457c0358e5d9889e9a9d99a1181。Codex查看software-320-details-open.png、software-390-first.png，统计及展开内容已清晰；site.js的summary-lead完整呈现提问后的事实句，summary-rest才允许省略，重复推荐块已移出列表。249项浏览器断言及dsh-baton独立npm test exit0（44.9秒）通过。B2-R1/R3/R5由未过/存疑改为通过。Git文件清单确认用户自有三项未混入提交。

## B3实现与验收（Codex，2026-12-05）

| R | 结论 | 文件与实际证据 |
| --- | --- | --- |
| B3-R1 | 通过 | detail.js、resource-experience.js：平台CTA保留简介后，侧栏改为项目主页及次要按钮，网站不再重复主CTA，时间信息后移；b3/detail-1440/768/390/320-first.png与metrics.json |
| B3-R2 | 通过（本地；线上导入后复核） | official-icons.json、import-official-icons.js：8项第一方来源、64px以上图片解码、私有format2资产包，复用现有稳定键/预检/事务/审计导入；本地2项新增绑定、6项校验无变化，所有8项图片浏览器解码成功，Blender绑定与DSH备份逐字段一致；私有图像不提交Git |
| B3-R3 | 通过 | home.js保留apply→load的focus选项，list.js翻页后聚焦并禁用无效链接，site.js菜单名称与aria-expanded同步；真实Enter操作、前进后退保留平台筛选、Escape返回按钮的浏览器断言通过 |
| B3-R4 | 通过 | detail.js、404.html、comments.js：真实服务端404复用安全目录返回，API500/断网可重试且不臆测数据状态，异常时隐藏留言区；外部URL及恶意sessionStorage不产生外跳；原始浏览器日志和三种错误截图 |
| B3-R5 | 本地通过，待线上验收 | 隔离浏览器四个断点与真实交互通过，最终npm test退出码0，官方图标新增三组单元测试通过；发布及生产图标导入后追加线上结论 |

本地清单原缺Excalidraw与diagrams.net；按已提交网站清单仅补入这两项，先做数据与资产备份，其他条目不覆盖。本地资源由43到45，线上既有45不受此操作影响。出处和前后计数见b3/local-curated-sync.json。

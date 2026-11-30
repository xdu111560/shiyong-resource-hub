# 新增 Excalidraw 与 diagrams.net 网站资源

## 目标

将用户指定的两个在线绘图工具收录进拾用「网站导航」，通过现有网站收录源与导入流程发布，并按既有阿里云运维流程同步线上。生产数据库变更前必须备份并核对备份。

## 验收条目

- [ ] R1 在 `content/websites.json` 新增 Excalidraw 与 diagrams.net 两条唯一网站资源，名称清晰、slug 不冲突、状态为 `published`、分类使用现有合适分类，标签准确；保留现有条目和 `removed[]` 下线记录不变。
      验证：解析 JSON 后总数为 8；两个新增项分别指向 `https://excalidraw.com/` 与 `https://app.diagrams.net/`，状态均为 `published`，slug 与 URL 均无重复。
- [ ] R2 两条资源均提供易懂且准确的简介与 2–3 步使用说明。Excalidraw 可描述为无需账号即可开始使用的在线白板/手绘式图表工具；diagrams.net（draw.io）可描述为支持流程图、UML 等图表的免费在线绘图工具。不得把付费功能写成免费功能。
      验证：逐条检查 `summary`、`steps`；依据对应官方页面核实关键功能：[Excalidraw](https://plus.excalidraw.com/how-to-start)、[draw.io 新建图表说明](https://www.drawio.com/docs/manual/new-diagram/)；在资源来源字段按项目既有格式记录核对说明。
- [ ] R3 同步导入器、网站收录测试及相关文档中依赖“6 条”的约束/断言，使其支持 8 条；保留针对 wymp3 下线清理和软件/管理员/投稿数据不受影响的既有保护。
      验证：`rg -n "6 条|6 条在册|创建 6 条|其余 6 条|EXPECTED_SITES = 6" scripts tests content README.md` 不再命中仍代表当前数量的硬编码；`node scripts/import-websites.js --dry-run` 成功并报告两条新增；相关测试断言覆盖两个新增站点及 URL。
- [ ] R4 完成隔离数据目录中的网站导入回归检查，并附真实命令输出和退出码；确认首次导入包含 8 条网站，重复导入不重复新增，移除旧站逻辑仍只删除 wymp3，软件与管理数据保持不变。
      验证：`npm test` 退出码为 0；提供 website-source-test 对隔离数据库的实际输出。
- [ ] R5 按 `docs/deploy-aliyun.md` 既有流程发布本次内容与代码：先在生产服务器创建带时间戳的数据库备份并确认备份文件可读，再在服务器的正确应用目录执行网站收录 `--apply`，确认实际新增两项且软件、管理员、投稿计数不变；完成部署后核对线上网站导航能显示两个条目、详情可打开、外链地址准确。
      验证：提供备份位置与可读性、生产 `--apply` 输出（不得包含秘密）、部署版本/提交标识、线上页面或 HTTP 核对结果；两个目标 URL 在生产库各恰有一条 `published` 网站资源。不得创建、重置或修改管理员，不得变更 DNS。

## 预期改动范围

- `content/websites.json`
- `scripts/import-websites.js`
- `tests/website-source-test.js`
- `content/README.md`、`README.md` 中仍需维护的站点数量说明
- 必要时新增或更新网站收录研究记录
- `public/websites.html` 中网站导航页头展示用的真实资源行

交给 DeepSeek Harness 去做。

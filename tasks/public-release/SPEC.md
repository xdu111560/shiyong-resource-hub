# 拾用仓库公开前安全清理与发布门禁

用户授权：由DSH解决公开仓库安全问题，由Codex验收后将 xdu111560/shiyong-resource-hub 设为公开。DSH负责实现、扫描、修复与安全准备；最终修改可见性由Codex在验收通过后执行。不得提前公开。

工作目录必须是 D:/Users/user/Documents/ChatGPT/dsh and codex/resource-hub（这是独立Git仓库；外层dsh and codex是另一个未提交仓库，含.deploy-ssh等私密文件，严禁把外层目录加入本仓库）。开始基线为main提交7168235。保留用户自有README.md修改、未跟踪docs/local-online-operations.md和tasks/local-online-maintenance-guide/，不可覆盖、删除或擅自提交。可以在隔离worktree中工作，最后确保正常工作区也同步安全提交而保留这些用户改动。

- [ ] R1 检查当前文件、所有可达Git分支/标签历史及未提交待发布内容，使用可信密钥扫描工具（如Gitleaks）与人工复核，输出已脱敏发现、误报分类和覆盖范围
      验证：工具版本/配置/准确命令/退出码/已扫描refs、当前SHA、历史提交数、redacted结果；常见云密钥/GitHub令牌/私钥/数据库/备份/生产密码/恢复码/会话Cookie均覆盖。不可只扫描当前目录或只看文件名。原始报告、扫描缓存与含秘密的历史备份必须放仓库外 D:/Users/user/Documents/ChatGPT/dsh and codex/.security-reports/public-release/，不得进入提交、聊天或公网。新工具与下载只放D盘；禁止执行curl|sh等不经检查的安装。
- [ ] R2 移出或脱敏生产运维证据、真实IP/域名/SSH目标/服务器路径、内部日志、个人路径与可能含真实访客/管理员/恢复码的截图，保留必要通用文档、源代码、许可证和用合成数据生成的测试
      验证：逐类资产清单及处理理由；原evidence约697文件逐类检查文本和图片，不能只grep文本即宣称图像无隐私；公开版本只保留已证明合成/匿名化的证据或移除无必要证据。生产配置改为部署时显式参数/环境变量，不破坏真实部署能力。开发者自愿公开的商业邮箱可保留。公共代码、文档、资源列表/图标/字体等第三方许可不得因清理而缺失。
- [ ] R3 清查测试密码和初始化入口，确保无生产默认密码、无公网创建管理员接口；发现真实泄露凭据须先撤销/轮换再视情况清理历史
      验证：固定测试凭据均仅用于隔离实例、不得默认向可指定任意远程URL的脚本发送固定密码；生产管理员只能通过服务器受控CLI创建，私钥/生产Cookie/初始化密钥不入仓库；不得新增或删除生产管理员、覆盖生产库、盲目轮换用户密码或撤销唯一SSH通道。若确有真实泄露需要轮换且缺少能力，具体报告阻塞并停止公开，不把测试密码误报成已验证泄露。
- [ ] R4 修复实际安全缺陷与依赖漏洞，增加可重复的防误提交机制和最小权限CI，维护可用性
      验证：npm test全量真实通过；npm audit（主项目及effects）或等价依赖审查，逐项说明生产可达性并修复高危可利用项，不盲目npm audit fix --force；运行新增安全检查（如secret扫描workflow/本地检查）并保存退出码。审查新CI不使用pull_request_target执行不可信代码、不向外部PR暴露生产凭据，permissions最小化；不要把运行中的网站数据库备份上传Actions产物。仓库级Secret扫描/Push protection/Dependabot/Code扫描和主分支保护读取当前状态，配置具备权限且套餐支持的项目，缺少权限的说明清楚，不能假装开启。
- [ ] R5 公共快照与历史均符合公开要求，准确提交推送并完成必要部署/只读验收，提交前后个人数据和网站正常
      验证：安全变更的文件清单、提交SHA和远端main一致；保留用户原有未提交文件；线上如需代码变更由DSH按准确SHA部署，先备份与副本演练，核对页面、权限、资源/软件/管理员/访客/留言/投稿/收藏计数。无需部署的纯仓库文档变更说明理由，生产地址/密钥通过本地忽略配置或命令参数提供。禁止把本地数据库覆盖到线上。
- [ ] R6 提交完整的公开准备报告供Codex验收，保持仓库私有直至Codex独立对账通过
      验证：输出R1-R6表格、实际文件行号与工具结果路径；列出未解决问题、需要用户操作的真实阻塞；附仓库可见性与保护状态的API证据（可脱敏）；提供公开操作所需信息，不自行执行visibility切换。

历史处理：正常情况下保留版本历史。只有实际敏感内容需要移除时才进行有范围的历史清理：先在仓库外备份所有refs和用户脏文件、记录原远端SHA与改写映射，使用受控工具，推送只能显式--force-with-lease并再次核验远端没有他人新提交；不得无条件force、删除全部历史或新建仓库冒充原仓库。发现仅运维信息仍需评估历史可见性，不可只删除最新提交。不要把可恢复秘密的bundle推到GitHub。

执行顺序：扫描与发现 → 清理/修复 → 回归与保护设置 → 保持私有提交推送 → 若有运行代码变更按准确SHA部署 → DSH报告 → Codex独立验收 → Codex设为公开并复查。

交给 DeepSeek Harness 去做

## Codex 首轮验收退回（2026-12-06）

当前交付 a8e6912，R1/R4/R5未过，其余保留证据继续核验。仓库继续PRIVATE。

1. R1：.gitleaks.toml 的 allowlist 未写AND条件，paths与regexes默认OR。Codex在仓库外用无效私钥头canary实测，tests/下与夹具口令无关的私钥头被漏报，src/下同内容能检出。必须缩窄到指定文件且仅精确匹配已知假口令（使用condition=AND、regexTarget=secret等合适机制）；禁止用tests/整体或data/backups/tmp路径对Git历史扫描放行，运行时目录未跟踪不代表历史中不能泄露。目录扫描可在私有临时导出的tracked快照上运行。增加回归证明tests/及data/内非夹具秘密能检出、真实隔离假口令仍可区分，输出只留脱敏分类。check-secrets.js必须显式覆盖--log-opts=--all。
2. R4：security.yml 的effects审计使用--omit=dev，恰好跳过本次有问题的Vite/esbuild。effects必须审计完整构建链（去掉omit=dev），并验证原基线告警能被门禁捕获、修复后0高危；主项目仍可按运行依赖审查。更新workflow显示名/文档，重新核对Actions实际成功。
3. R5：你明确承认将用户原有README两行修改、docs/local-online-operations.md、tasks/local-online-maintenance-guide/提交入库，这违反原规格的不可擅自提交要求。把两份原未跟踪文档从公共快照及新引入它们的历史中移除，但保留当前本地路径及原内容为未跟踪文件；README那两行日常管理链接只保留为本地未提交差异，公开README保留本次必要安全修改。先作仓库外备份，查明原内容能否与备份/基线比对，不能删除或覆盖用户文档。不得简单git rm删除本地文件；历史修正后远端所有分支不得残留这两份用户私有资料。推送使用明确lease保护，保留原安全修复。注意旧任务备份也不要进入仓库。
4. 完成后重新scan当前和全历史/独立远端克隆、npm test、双项目audit，提供实际退出码与文件行号；准确新SHA部署并验证，不覆盖线上库（目前生产已经46资源，不得为了匹配旧45而删除）。报告同步实际结果，不能继续写R1-R6均通过直到证据齐全。本轮完成交付就返回Codex，不等待公开。

## DSH 第三轮修复记录（2026-12-06）

- R1：.gitleaks.toml 改为规则级 `[[rules.allowlists]]`（全局 `[[allowlists]]` 只能 OR 组合且 regexTarget 不支持 secret，会退化成整文件放行）；每条均 `condition = "AND"` + `regexTarget = "secret"` + `^(?:^|/)具体文件$` + 精确假值 `^...$`；新增 `hardcoded-password-literal` 规则让夹具口令真正参与命中，allowlist 才可被验证。删除 `.env.example` 的宽松放行。
- R1：`scripts/check-secrets-selftest.js` 运行时用 `crypto` 生成一次性私钥，源码不含 PEM/密钥材料；断言：tests/ 与 data/ 私钥检出、allowlist 文件中精确假口令放行、同文件近似值 `Fixture-Admin-2027` 与非夹具随机口令仍检出。
- R4：`.github/workflows/security.yml` 下载路径改为 `/tmp/gitleaks_8.30.1_linux_x64.tar.gz` 与校验文件名一致，并校验 manifest 中恰好一条记录；`GITLEAKS_BIN` 指向 `/tmp/gitleaks-bin/gitleaks`。
- R5：未发布的两笔补丁合并为一次干净提交（不含私钥材料）；历史改写仍保留「用户文档不在任何提交中」，用户 README 两行与两份文档保持未提交/未跟踪。

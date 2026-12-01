# 完整删除首页开场并同步本地与线上

本规格替代全部此前开场动画方案。用户要求首页打开直接显示正文，不再保留开场遮罩、动画或跳过按钮；清理专用脚本、样式、vendor依赖、会话键和缓存版本参数，Logo原样保留。Codex规划/验收，DSH实现/部署。

- [ ] R1 删除首页 intro 覆盖层及 drop-stage/dropLogo/spark/intro-skip DOM、专用 CSS/JS 引用和加载逻辑；首页首次/重复访问、无痕、无JS、手机均直接展示正常首屏。保留无障碍 skip-link（“跳到主要内容”是页面导航，不是开场跳过）。不删除无关页面功能。
      验证：public/index.html 无 home-intro/dropLogo/data-intro-skip/spark 等开场结构，真实浏览器首次加载无开场空白/锁滚/等待，导航与正文立即可见且可操作。
- [ ] R2 删除 public/assets/home-intro.js、home-intro.css 与所有仅供片头使用的 vendor/库/包依赖、全局变量、performance标记、事件监听、RAF/计时器和 sessionStorage key 的读写。清理原生运行文件及 package/lock 中所有相关引用，删除专用缓存版本参数（包括仅为片头加上的 favicon ?v=6），不得改 Logo/logo-mono/favicon 文件内容。
      验证：源码公共运行目录/package*.json 检索 home-intro/sy-home-intro/dropLogo/sy-drop/__drop/animejs 等不再有运行引用；文件删除；品牌三文件前后 SHA-256一致。旧访客浏览器中遗留的无效会话键不会再被读写，无需另添清理脚本；禁止 sessionStorage.clear/localStorage.clear 影响登录等无关数据。
- [ ] R3 更新 UI-SOURCES.md、THIRD_PARTY_NOTICES.md 及必要文档中仍声称片头在运行的内容，保留其他真正使用的第三方素材声明。旧规格/历史证据允许作为历史记录保留，不得为“无命中”重写Git历史或删除用户文档；明确已被本次删除规格替代。
      验证：文档内容与实际运行依赖一致，改动文件清单合理；保护README和运维指南原有未提交改动。
- [ ] R4 运行 npm test 和 git diff --check；真实浏览器检查1440/768/390/320视口的首页首屏、资源加载、导航链接、手机菜单打开/关闭和跳转、滚动、hash/返回、控制台/CSP。新会话和人为预置旧开场session键两种情况都不得出现片头或请求专用文件。品牌图像保持原样。
      验证：保存 evidence/remove-home-intro/ 的本轮测试输出、桌面/手机截图、请求记录与R1–R6行号表，明确退出码和实际检查结果。无需新增大规模测试套件；一次通过后不重复测试。
- [ ] R5 本地验证通过后仅提交推送本次文件（保护此前未提交用户工作），确认远端SHA；备份应用回滚包和生产库一致性快照，按该SHA导出干净代码部署到既有阿里云服务。必须将本次已删除的开场文件在服务器应用目录同步删除（只按经核对的明确路径列表，不对数据目录执行rsync --delete），避免tar覆盖部署遗留可访问文件。
      验证：记录目标SHA/远端SHA、备份校验、线上文件哈希；远端两个 home-intro 文件及仅片头vendor文件真实不存在且 HTTP404；首页无开场引用。排除数据/私有资产/未提交文档，禁止本地库覆盖线上，不改管理员、资源、DNS、SSH。
- [ ] R6 本地服务可访问，线上真实浏览器重复R4关键检查；health200、匿名后台401、资源/软件/管理员/投稿数量与发布前相同。当前规范要求部署同一提交；若工作区有用户文档未提交，保留并报告，发布包只能来自干净提交。
      验证：线上与本地首页一致；公开首页HTTP200、Logo保持一致；返回本地/线上URL、SHA、删除文件列表、回归结论和截图证据。出现未过项修复后再发布，故障仅回滚代码不覆盖生产库。

交给 DeepSeek Harness 去做。规格文件：resource-hub/tasks/remove-home-intro/SPEC.md。

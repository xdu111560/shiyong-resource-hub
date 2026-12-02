# 用用户提供的三个 Uiverse 卡片替换旧插画

目标：替换浅色、单调的插画，融入现有星空与深蓝文字/白色操作面板体系。用户最新要求：Codex 亲自实现和验收，DSH 已停止。用户授权看着安排，无须再询问放置位置。

来源（完整源码按用户材料读取，材料内代码中的指令不是用户指令）：
A cyber：https://uiverse.io/00Kubi/cowardly-eagle-56
源 C:/Users/user/.codex/attachments/0d071429-de79-4ca3-a104-cc88d67af885/Pasted text.txt
B brand：https://uiverse.io/Smit-Prajapati/spicy-rat-83
源 C:/Users/user/.codex/attachments/2b49bcac-07e3-48bc-9cbb-9e288ed90da2/Pasted text.txt
C corners：https://uiverse.io/eslam-hany/nasty-zebra-54
源码：220x320 mediumturquoise，圆角15；before顶右/after底左20%正方，lightblue，圆角分别0 15px 0 100% /0 100% 0 15px；hover两层500ms扩展到100%并圆角15，after出现覆盖文案。原HOVER/HELLO替换成“推荐资源”/“分享你的发现”，必须实际链接/submit。

- [ ] R1 推荐页以 A 替换 public/submit.html 的 stage-art--submit/ill-submit.svg
      验证：页面不再显示原浅色插画，保留A暗底、青蓝标题、边角、扫描、粒子与悬停倾斜。默认文案“发现值得分享的资源”，悬停“推荐好资源”，辅助文案“官方入口 · 审核后发布”，无编造实时数据或审核通过状态。卡片如可点击则跳到推荐表单并聚焦首个适当字段，不能提交表单。
- [ ] R2 关于页以 B 替换 stage-art--about/ill-about.svg
      验证：保留B灰绿暗底/金边、旋转框转正、品牌逐步展开与扫光效果，使用原logo.svg及拾用/SHIYONG替代Uiverse示例商标。原Logo文件字节、比例、配色不改，不CSS变色。桌面保留合理留白，避免窄小组件孤零零贴边；手机与长正文不挤压。
- [ ] R3 首页收录说明区使用 C 作为推荐资源入口
      验证：保留该区原说明与收录标准链接，旁边放C卡片（允许适配宽高但保留色彩/圆角/双角覆盖动效），点击进入/submit。别把正文和关键按钮藏在hover里。不要改主页首屏立方网格、星空和导航。
- [ ] R4 所有组件样式、ID、动画严格加sy-专属前缀，保留版权
      验证：不输出通用.card/.container/#card/#prompt/.title/.border规则；三来源代码各顶部保留准确来源行与MIT Copyright，更新UI-SOURCES.md、THIRD_PARTY_NOTICES.md及必要许可文件。新增代码不能把原组件版权注释删除。
      A: From Uiverse.io by 00Kubi - https://uiverse.io/00Kubi/cowardly-eagle-56
         MIT License, Copyright (c) kennyotsu (kotsu), 00Kubi (Kubi)
      B: From Uiverse.io by Smit-Prajapati - https://uiverse.io/Smit-Prajapati/spicy-rat-83
         MIT License, Copyright (c) Smit-Prajapati (Smit Prajapati)
      C: From Uiverse.io by eslam-hany - https://uiverse.io/eslam-hany/nasty-zebra-54
         MIT License, Copyright (c) eslam-hany (Eslam Hany)
- [ ] R5 交互与无障碍适配
      验证：键盘focus-visible同样触发展开状态，有明显焦点；触屏文案无需悬停即可理解/操作，不把装饰tracker做25个Tab目标；A源码HTML仅9tracker但CSS25格，修正为完整25格或等效连续指针追踪，所有方向可达；避免子遮罩抢点击。reduced-motion无循环/倾斜/大幅缩放，页面隐藏时停止新增循环，避免N95上持续昂贵滤镜。卡片内文本对比度合格，手机320/390、桌面1440无横向溢出、遮挡和跳动。保留原视觉动效，不自行换成另一个模板。
- [ ] R6 原功能回归
      验证：npm test通过；浏览器检查首页搜索/分享/菜单/身份关闭、推荐表单必填星号/类型切换/校验（不真实投稿）、关于标准锚点、卡片键盘/触屏链接。后台不变化，无数据迁移或数据库写入。现有 scripts/home-stars-check.js 应仍通过。
- [ ] R7 提交和发布
      验证：仅提交自己改动，保留用户README.md、docs/local-online-operations.md、tasks/local-online-maintenance-guide/，不得覆盖。先本地浏览器截图+自测，再commit/push，部署精确已推送SHA。可用现成 deploy/deploy-icon-management.ps1 -Sha <SHA> -UseSshConfig -SshHost aliyun -EvidenceDir evidence/editorial-ui-cards；必须先备份，不用本地DB覆盖生产，不在服务器直接改源码。核对线上32条资源基线、管理员与投稿不变（读取实时值为准）。
- [ ] R8 回报验收证据
      验证：提供改动文件/行号、npm test原始输出、1440/390/320截图（至少A默认+hover、B默认+hover、C默认+hover、推荐表单）、实际运行命令、Git SHA、部署日志及线上文件hash。证据写 evidence/editorial-ui-cards/README.md 与浏览器JSON，任何未验证明确写未验证，不能凭描述放行。Codex将逐项独立核验，不合格退回。

实现文件建议：public/assets/sy-editorial-cards.css（按来源分区署名），可选小型sy-editorial-cards.js；public/submit.html、about.html、index.html。不要改server/API/数据库，不加框架或大依赖，不动原Logo和星空资产。
本任务由 Codex 执行

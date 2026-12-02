# 五项视觉与互动升级（身份功能完成后执行）

先完成tasks/visitor-identities/SPEC.md V1–V9并交付验收证据，再执行本阶段。用户已追加授权Codex实现两项：#3 Logo鼠标互动和#5分享由Codex负责，DSH负责#1/#2/#4和最终整合发布。不得跨文件覆盖Codex尚未提交工作。保留访客/游客权限、恢复、留言/审核、图标管理、下拉菜单、资源/搜索、Logo图像字节与无开场状态。

## 设计与分阶段验收

- [ ] A1 DSH：真实执行并应用 `npx shadcn@latest add @aceternity/squiggly-text`，保留CLI退出码、解析版本/registry路径、安装/生成源文件与组件许可证，不用自写近似效果冒充。官方文档https://ui.aceternity.com/components/squiggly-text 。当前主站是Express静态HTML+vanilla JS，允许独立子目录的React组件岛/小型构建输出，不重建整站为Next.js/不改服务器路由和SEO。CLI若必须初始化可在D盘项目内隔离前端子目录配置shadcn，不污染既有CSS全局。真实组件挂载首页主标题的一段关键词（如“值得用”），中文用现有系统无衬线字体，撤销猫啃珠圆体的font-face/引用/preload与专属字体下载，正文/导航正常。字体文件不再用可删除，但更新UI-SOURCES/THIRD_PARTY_NOTICES按仍分发内容准确保留其他许可，不误删Uiverse/Logo许可。Squiggly是效果而非字体，不将其设font-family；轻微SVG位移，保证中文可读不持续糊字，焦点/鼠标可短时触发，减少动效时静态。原始H1/正文/SEO与无JS可读不丢失，不能先闪空或重复文本/读屏。
      验证：CLI日志/锁文件/源组件与实际运行调用、首页DOM/截图/字体请求0/无JS标题、低动效静态、中文清晰；单独完成一阶段后再A2。
- [ ] A2 DSH：真实执行并应用 `npx shadcn@latest add @aceternity/background-cubes-grid`，官方https://ui.aceternity.com/components/background-cubes-grid 。同一组件岛构建，首页首屏右侧/背景用浅蓝深蓝青色立体方块，鼠标扫过产生波纹，文字搜索表单在上层清晰可读且可操作；不覆盖全站/后台，不拦pointer/focus，不恢复任何开场罩。无WebGL/加载失败时静态网格回退，触屏和低性能减少格子/动画，prefers-reduced-motion完全静态，页面隐藏/首屏离屏时停动画/释放不必要帧循环，避免window监听器重复和context泄漏。只有首页按需加载Three/React相关大依赖，不让后台/详情/列表加载3D包，所有资源自托管无生产CDN/CDN token；不因tailwind preflight覆盖原系统。记录新增JS构建/压缩体积和浏览器短时性能，避免无界帧循环/过高DPR/网格数量。
      验证：CLI真实日志/源代码调用、首屏鼠标波纹视频或帧序列、鼠标搜索点击不拦截、离屏隐藏停止、移动/低动效/无WebGL回退、控制台无error，首页以外network无3D依赖。
- [ ] A3 Codex：左上角Logo鼠标互动，仅公共header内品牌图像外层，不动原logo.svg/favicon/logo-mono字节、不旋转拉伸或改配色造型、不替换文字字体。稳定外部命中区域内依据指针位置做轻微透视倾斜（约±7度）、位移<=2px、抬升<=2px，外层低强度随鼠标移动的高光/阴影，离开/blur/页面隐藏平稳归零。效果只给26px图标外包，不挪整条导航/昵称入口；点击仍回首页，不捕获pointer、不preventDefault、不全屏canvas。keyboard focus提供静态清晰焦点提示，触摸/粗指针/reduced-motion不做跟随，不闲时RAF轮询，事件合并每帧一次，重复初始化幂等、系统偏好改变可切换。Codex拥有public/assets/logo-interaction.js和logo-interaction.css及最小公共入口接入，DSH不得覆写或另实现一套。
      验证：真实鼠标位置改变transform/高光、离开复位、点击/键盘导航正常、静态图像文件hash不变、触摸/reduced-motion零transform、任意公共页无溢出、截图；在DSH身份代码完成后接入与提交。
- [ ] A4 DSH：按用户提供Uiverse卡片https://uiverse.io/Pravins01/odd-fly-66应用，放在首页“精选推荐”资源组，可替换该组现有最多6张资源卡（内容必须来自数据库实际featured/既有推荐，不假造“本月最热”热度）；网站/软件全部列表先不铺满黑卡。保留原组件黑底白字、紫青渐变边/外层柔光、悬停边框旋转形变与加大模糊的外观行为；原190×254逻辑按网格等比合理响应，不能裁字/压成窄条。卡片类/heading及动画全部限定sy-neon-resource等命名空间，不用全局.card/.heading/p样式。安全重构伪元素负z-index层叠保持渐变在卡后且不逃逸页面，必要包装隔离，不让光层挡点击/字。原资源真实图标、摘要、用途/费用/核验信息和留言入口/计数继续保留，避免整卡链接内嵌套留言链接；鼠标/触屏/键盘可正常进入。所有标题/昵称数据安全textContent，不写innerHTML。
      必须在新增代码顶部保留用户要求的注释两行（内容完全一致）：
      From Uiverse.io by Pravins01 - https://uiverse.io/Pravins01/odd-fly-66
      MIT License, Copyright (c) gharsh11032000, gharsh11032000 (Harsh Gupta), Pravins01
      原源码关键参数用于忠实核对：黑底padding12 gap12 radius8；before外框linear-gradient(-45deg,#e81cff,#40c9ff)、transition .6s cubic-bezier(.175,.885,.32,1.275)，hover rotate(-90deg) scaleX(1.34) scaleY(.77)；after linear-gradient(-45deg,#fc00ff,#00dbde) scale(.95) blur20→hover30；heading20/700，正文14，末行#e81cff/600。源HTML有三个p，示例文案可换真实资源内容。DSH需查看用户给的URL核对原source，只做必要scope/响应/语义/可访问性适配，不改成普通白色卡片。reduced-motion允许静止但保留外观。
      验证：同源截图对照/hover前后、原样credit/许可证/来源记录、真实推荐内容/留言入口/32条资源仍在、窄屏布局/文字对比度/层叠无破图。
- [ ] A5 Codex：用户分享组件https://uiverse.io/Mohammad-Rahme-576/hard-starfish-64用于首页主视觉操作区“分享网站”和资源详情操作区“分享资源”，不挤占右上角头像/昵称，不在后台或身份恢复面板出现。保留原紫蓝渐变胶囊/分享SVG旋转/hover升起、pulse/ripple、白色小浮层及3个圆形社交入口的外观行为，全部scope为sy-share-*，keyframes加前缀，字体跟本站系统栈。原placeholder href=#替换有效X/Facebook/LinkedIn分享链接，另提供复制链接（桌面必须可用）、支持时系统分享（只由用户点击调用，取消无错误提示）；不实现假“微信直发”或第三方脚本追踪。分享首页canonical站点URL或当前公开资源规范URL及纯文本title，不分享管理员路径、恢复/会话token、敏感query/hash；文本URL参数正确encode。window.open安全noopener/noreferrer，Clipboard失败提供可选中文本链接并有清楚反馈。
      支持hover保持可移入浮层，button+aria-expanded、focus-within/点击触屏开关、Escape/点击外部关闭/边缘翻转，浮层隐藏不可Tab进，不挡资料面板，320宽不越界。保留用户CSS的reduced-motion与print隐藏，新增active ripple也须停动。源组件可见社交图标必须真的分享，不能只演示动画。
      新增代码顶部必须原样保留：
      From Uiverse.io by Mohammad-Rahme-576 - https://uiverse.io/Mohammad-Rahme-576/hard-starfish-64
      MIT License, Copyright (c) Mohammad-Rahme-576
      原source外观核对：按钮linear-gradient(135deg,#6e8efb,#a777e3)、padding14 28/radius50/hover反向渐变translateY(-4px) scale1.03，icon rotate180 scale1.1，浮层top102%/radius15/padding22/opacity0 scale.8→1，social48px/hover-5px scale1.1，pulse3s无限及active ripple .6s，768/480px响应与深色浮层。按用户源与链接逐项scope适配，不换成不相干纯图标按钮。
      验证：鼠标hover/移入/点击/键盘/手机交互、真实复制与回退/系统分享成功取消模拟/外链参数编码、敏感页面无分享、不带身份恢复值；credit与许可可查。
- [ ] A6 阶段顺序：访客V全部完成→A1接入验证→A2接入性能验证→A4精选卡→A5真实分享→合并Codex已测A3；DSH每阶段可单独提交并继续，不反复全链大测试，必要相关浏览器检查通过再整体验证npm test。源组件CLI/React岛新增依赖进入lockfile，构建可重现、有明确npm build:effects等入口，不发布node_modules或临时脚手架垃圾。CPU重活预计>5分钟转远程按AGENTS，不在N95跑长视频转码；短浏览器截帧可本地。
      验证：evidence/visual-interactions/README.md按A1–A8输出实际文件行号/命令退出码/CLI日志/许可证/分阶段截图/性能数据，无证据未过，保留用户源许可原文；UI-SOURCES/THIRD_PARTY_NOTICES新旧依赖与字体实际分发一致。
- [ ] A7 完成后运行npm test与必要真实浏览器回归：游客/建身份/留言权限/退出恢复（隔离假身份）、后台、搜索/筛选/资源图标/留言入口；首页1440/768/390/320、所有效果reduced-motion/触屏、share浮层/访客导航/下拉共存、无JS与失败回退。原Logo文件hash相同、无开场遮罩/跳过键、无额外全屏阻挡，不泄露凭据。不要用只比截图像素的测试代替功能检查，也不写镜像纯样式单测。
      验证：git diff --check与真实日志，控制台error0、公开文字可读、分享真实动作与方块/文字实际挂载，截图/短视频/DevTools测量证据，问题返修后再发布。
- [ ] A8 集成Codex A3后按推送的精确SHA备份DB+访客头像+resource-icons/private-icons+应用，同一既有合法SSH通道部署（不改DNS/SSH，不绕拦截），生产不造访客或留言测试数据、不改数据库清单或覆盖本地库。核对实时资源/管理员/投稿/图标/访客/留言数量保留合法新增、health200/admin401/静态发布文件hash与SHA。无新功能迁移则不强加DB迁移，只备份保护。更新本地4173同版。禁止提交用户README.md修改/旧docs/local-online-operations.md和tasks/local-online-maintenance-guide、真实图标、私钥/凭据。文档证据提交与功能部署SHA明确区分。
      验证：部署包/文件hash/备份路径/数量/页面/媒体/实际构建JS与CSS可访问，生产公开浏览器截图，不把未部署说上线。

## 最新分工（用户追加授权）

Codex现在负责A3 Logo与A5分享两项；DSH仅实现A1/A2/A4，其余A6–A8协同验收发布。A5已有DSH草稿，Codex接管现有`public/assets/share-ui.js`和`sy-share.css`及独立`scripts/share-widget-check.js`、`evidence/share-widget/`，不新造第二套组件。DSH保持index/resource/detail中的既有data-sy-share槽、JS/CSS接入，勿覆盖Codex负责文件，最终包含已交付的两项代码再部署。

交给 DeepSeek Harness 去做（A3、A5由Codex按用户授权实现）

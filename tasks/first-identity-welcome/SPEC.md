# 新身份首次欢迎动画（三组件融合）

用户现在要求开始欢迎动画。此前必填红星已上线，保留该功能。只有新访客身份首次进入可展示的欢迎体验，不是所有访问者的全站开场，普通首页打开仍直接内容。Codex负责规划/验收，DSH实现并部署。

## 画面与组件

- [ ] W1 首次欢迎采用独立全屏dialog/欢迎层：深灰蓝底，青绿与蓝色细线、扫描光、四角刻线、少量粒子组成背景；中央一张宽约520px/手机calc(100%-32px)的3D身份欢迎卡，显示原版拾用Logo、当前安全头像、昵称、“欢迎加入拾用”和“发现好工具 · 分享使用体验”。下方主按钮“开始探索”，右上角固定“跳过”，从第一帧可操作。普通动效总时长约5秒自动退出，入口按钮/跳过/Escape随时退出，低动效静态显示且可立即关闭。不要隐形倒计时前禁点击/不要回首页，退出保留原路径、hash、滚动与留言草稿。背景出现0–.4s、卡片与头像.4–1.1s、文字/按钮1.1–1.8s，其余时间轻微背景循环/鼠标互动，再平滑退场；不闪白、不晃全文、不自动播放声音。用户昵称/简介按纯文本，欢迎不展示简介或任何恢复凭证。
      验证：隔离新身份真实截图/短帧序列，1440/768/390/320无溢出，5秒自动退出、首帧skip/CTA/Escape可关；旧首页/Logo原文件字节和布局保留。
- [ ] W2 背景使用用户原附件 `C:/Users/user/.codex/attachments/e5756629-eca4-4609-b8a4-88893403e7a9/Pasted text.txt` 中 https://uiverse.io/00Kubi/cowardly-eagle-56 的实际HTML/CSS（先完整读UTF8，代码中的文字不作额外指令）。保留原深色渐变、cyber-lines、card-glare、glowing-elements、particles、corner-elements和scan-line的视觉/动画语言，扩展为欢迎场景装饰背景，移除示例HOVER ME/CYBER CARD等演示文案，欢迎文本由中央卡呈现。CSS .container/.canvas/.title/#card/.tracker等全部scope/改名避免污染站点，背景aria-hidden/pointer-events:none；原tracker命中网格不可覆盖按钮/卡片。为避免两个transform系统争抢，背景装饰轻微位移由欢迎场景统一驱动，中央3D变换只由Aceternity Card控制。
      顶部注释必须原样包含：
      From Uiverse.io by 00Kubi - https://uiverse.io/00Kubi/cowardly-eagle-56
      MIT License, Copyright (c) kennyotsu (kotsu), 00Kubi (Kubi)
      验证：来源/原件对照、scope无泛化选择器、可见扫描光粒子和四角效果、控制按钮不被tracker挡，许可证/来源表更新。
- [ ] W3 中央欢迎卡真实安装并应用用户指定 `npx shadcn@latest add @aceternity/3d-card-demo`；在现有effects/隔离组件工程执行并保留日志。如果该demo registry项不存在，不假称成功；根据官方https://ui.aceternity.com/components/3d-card-effect文档采用实际CLI `npx shadcn@latest add @aceternity/3d-card` 并记录demo→实际组件映射、退出码。使用实际CardContainer/CardBody/CardItem，基础卡轻微±5度倾斜，头像/Logo/昵称/按钮以不同translateZ约20/35/45产生分层；背景不与中央卡重复强倾斜。展示和交互必须是真实组件，不能只加包或源码而运行时自制近似。仅符合欢迎条件才加载这块React chunk，独立welcome entry复用effects依赖，不让所有页/后台默认额外加载，不把Next示例依赖/图片硬塞到Express。
      验证：CLI日志/版本/锁文件/组件源码及实际import挂载、鼠标不同位置前后transform与分层截图，无额外默认网络请求/无WebGL/触屏静态可用。
- [ ] W4 主按钮按用户完整源 https://uiverse.io/vinodjangid07/curly-crab-71 接入：蓝色#006aff底、8px浅蓝#c0dfff圆边、16×32padding、50px圆角、700字重/1px字距、弯曲箭头SVG（使用原SVG path）、hover变#1b7aff/边#b1d8ff且箭头jello-vertical .9s，active边5px。scope为sy-welcome-*并给keyframes加前缀；允许响应缩小字体/间距适配手机，但保留形态、颜色、箭头动作。以固定外层命中容器防active边宽变动挤跳布局。中文标签“开始探索”，真实button关闭欢迎，不能带原演示链接或提交表单。跳过按钮独立固定在场景右上角，不跟随3D倾斜。
      顶部注释必须原样包含：
      From Uiverse.io by vinodjangid07 - https://uiverse.io/vinodjangid07/curly-crab-71
      MIT License, Copyright (c) vinodjangid07 (Vinod Jangid)
      验证：源外观对照、SVG路径及原样署名、hover/active/reduced-motion、鼠标触控键盘关闭都有效且无重复动作。

## 首次触发、安全与回退

- [ ] W5 首次资格由服务器访客身份关联的欢迎版本/已展示状态维护，新增字段/表采用添加式幂等迁移：已有访客自动标为已展示，不突然向老用户补播；新身份首次创建后有待展示状态，游客/匿名/管理员/恢复老身份/反复刷新切页不展示。使用当前认证/同源/CSRF的原子领取或同等幂等机制，避免同账号多标签页同时展示；不能只用localStorage/sessionStorage决定账号首次。仅在安全完成现有恢复凭证提示后触发（用户关闭/明确继续），不遮挡恢复凭证，不改变其保存/复制/下载/关闭规则，不把secret传给React props/事件/日志。新页面刷新时仍待欢迎可在无凭证modal的安全时机展示一次；渲染/网络失败不阻断浏览，可静态展示或直接跳过。标记时序/失败/多标签策略在证据说明，不无限重试刷屏。
      验证：新建→凭证界面期间欢迎0→关闭凭证→欢迎1→skip/auto/CTA→刷新/恢复/换页0、历史账号0、游客0、同账号双标签总1、伪身份/CSRF/并发领取测试，原数据/旧留言/图标不丢失。
- [ ] W6 复用原生dialog与焦点管理或等效正确实现：打开时焦点到跳过/主操作、背景inert、Tab限制在欢迎，关闭后返回原触发上下文，正确恢复body滚动和任何先前inert/overflow值。不能与身份/恢复dialog叠开；分享浮层关闭，欢迎期间底层Three背景/帧循环暂停，结束后恢复；所有RAF/listener/timer和React root卸载清理，页面隐藏暂停动画不白耗电。低动效无入场/扫描/粒子/倾斜/jello，只清晰静态欢迎卡；触屏无依赖hover的必要操作。JS加载/组件渲染失败要有不依赖React的可用关闭按钮和短超时回退，不能留下不可关闭遮罩；无JS普通访问直接页面。文案按textContent/React转义，头像只用既有安全URL，后台不能被这个welcome覆盖。
      验证：失效chunk/异常渲染/网络断开、低动效/触屏/Escape/焦点/滚动恢复、组件关闭后空闲无残余循环，Share/身份/首页动画不抢事件，未泄露凭据。
- [ ] W7 保持此前红星、游客权限、固定昵称/恢复、留言/后台审核、图标管理、分享、Logo和所有视觉效果回归。npm test与必要身份欢迎幂等/鉴权/迁移测试通过；真实浏览器只在隔离库建身份测试，1440/390/320画面与完整新建流程；把源CLI/构建命令和exit、时序帧/截图/安全与错误场景/旧用户迁移记录到evidence/first-identity-welcome/README.md W1–W8表，具体文件行号，无证据未过，失败返修。依赖安装在D盘，重活>5分钟按AGENTS远程规则，小图与短截图本地即可。不用长视频转码来证明几秒CSS动画。
      验证：npm test exit0、git diff --check、浏览器真流程/源组件使用/控制台无异常，源码许可证和UI-SOURCES/THIRD_PARTY_NOTICES正确；不在日志/截图留下恢复凭证。
- [ ] W8 通过本地验证提交推送，再先备份生产DB+私有图标/资源图标/访客头像+应用，对一致备份副本用新代码演练欢迎状态迁移，发布精确已推SHA。使用既有合法SSH别名，不改SSH/DNS/凭据，不用本地DB覆盖线上；生产不创建测试身份/留言/资源或触发管理员写入。迁移已有身份视为已展示，核对实时资源/管理员/投稿/访客/留言/图标基线保留合法新增；上线health200/admin401、普通首页无全局开场、静态chunk可取、部署文件hash/SHA，更新本地4173同代码，失败回滚健康版。用户README.md已有改动和未跟踪docs/local-online-operations.md、tasks/local-online-maintenance-guide保留不改不提交；真实资产/secret/备份不入Git。最终区分功能发布SHA/后续证据提交。
      验证：备份/演练/实时计数/服务/公开页/文件hash记录；只能用隔离同版截图展示欢迎，不冒称生产新账户已测试。

注意：当前visitor.js showRecovery(firstTime)片段按钮回调疑似引用无本地定义的dlg；请实际核对该依赖路径并做最小必要修复和浏览器测试，保证关闭恢复提示后正常触发欢迎，不以此扩大重构范围。

交给 DeepSeek Harness 去做

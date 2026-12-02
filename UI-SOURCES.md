# 界面素材来源与落地位置（UI SOURCES）

> 首页片头（Anime.js / Magic UI）已在提交 `bb8f233` 一并移除，相关声明不再适用；本文件其余来源与许可继续有效。

本文件逐条记录公开界面里每个「非原创但受启发」的交互：原始 URL、作者、许可、本站选择器、改动说明与降级策略。
许可证全文见 `THIRD_PARTY_NOTICES.md`。

## 总览

| # | 组件 | 来源 | 作者 | 许可 | 本站落地选择器 | 实现文件 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 资源卡光标高光（自写） | 无外部代码；常见「鼠标跟随高光」交互 | 本站 | 随项目许可 | `.grid-res .res` + `.spot-light` / `.spot-edge` | `public/assets/effects.js`（第 1 节）、`public/assets/app.css`（「交互层」段） |
| 2 | 首页分类入口倾斜（自写） | 无外部代码 | 本站 | 随项目许可 | `.hero-cats .cat.has-tilt` | `public/assets/effects.js`（第 2 节） |
| 3 | 首页标题逐字入场（自写） | 无外部代码；逐字拆分是通用做法 | 本站 | 随项目许可 | `#stmt`、`#split-h2` 的 `.ch` | `public/assets/site.js`（`splitChars`、`paintChars`） |
| 4 | 描边按钮扫光 | https://uiverse.io/adamgiebl/ugly-robin-41 | Adam Giebl | MIT | `.btn.ghost::after` / `.btn-line::after` | `public/assets/app.css`（第 4 节） |
| 5 | 立方加载器 | https://uiverse.io/alexruix/white-cat-50 | Alex Ruiz | MIT | `#list-status .loader-cube`、投稿状态行 | `public/assets/effects.js`（第 3 节 `showLoading`）、`public/assets/list.js`、`public/assets/submit.js` |
| 6 | 浮动标签输入框 | https://uiverse.io/alexruix/slippery-snail-18 | Alex Ruiz | MIT | `.search-box.search-float` + `label[for="q"]` | `public/assets/app.css`（第 5 节）、`public/websites.html`、`public/software.html`、`public/assets/list.js`（`syncSearchFloat()`） |
| 7 | 卡片层次与背景肌理（视觉原则参考） | https://uiverse.io/cards · https://uiverse.io/patterns | Uiverse 社区作者（未复制具体组件代码） | MIT（平台组件许可） | `.scene-row` hover/press、`.statement` 网格、`.split` 点阵 | `public/assets/app.css`（首页两幕段）、`public/assets/home.js` |
| 8 | 首页标题 Squiggly Text（A1） | https://ui.aceternity.com/components/squiggly-text | Manu Arora / Aceternity UI | MIT | `#hero-title [data-squiggly-text]` + `.sy-squiggle` | `effects/src/squiggly.tsx`、`effects/src/components/ui/squiggly-text.tsx`、`public/assets/effects/island.js` |
| 9 | 首屏立体方块网格（A2） | https://ui.aceternity.com/components/background-cubes-grid | Manu Arora / Aceternity UI | MIT | `.home-hero-cubes` / `[data-cubes-grid]` | `effects/src/cubes.tsx`、`effects/src/components/ui/background-cubes-grid.tsx`、`public/assets/effects/chunk-cubes.js` |
| 10 | 首页精选霓虹资源卡（A4） | https://uiverse.io/Pravins01/odd-fly-66 | Pravins01（Harsh Gupta / gharsh11032000） | MIT | `.sy-neon-grid` / `.sy-neon-resource` | `public/assets/neon-featured.js`、`public/assets/sy-neon.css` |
| 11 | 分享按钮与浮层（A5） | https://uiverse.io/Mohammad-Rahme-576/hard-starfish-64 | Mohammad-Rahme-576 | MIT | `.sy-share` / `[data-sy-share]` | `public/assets/share-ui.js`、`public/assets/sy-share.css` |
| 12 | 资源卡图标 | 本站自写生成脚本 | 本站 | 随项目许可 | `.res-icon-img` | `public/assets/icons/*.svg`、`scripts/build-icons.js`、`scripts/build-app-icons.js` |
| 13 | 新身份欢迎层 3D 卡（W3） | https://ui.aceternity.com/components/3d-card | Manu Arora / Aceternity UI | MIT | `#sy-welcome-card` + `.sy-welcome-card-*` | `effects/src/welcome.tsx`、`effects/src/components/ui/3d-card.tsx`、`effects/src/components/3d-card-demo.tsx`、`public/assets/effects/welcome.js` |
| 14 | 欢迎层赛博背景装饰（W2） | https://uiverse.io/00Kubi/cowardly-eagle-56 | 00Kubi（kennyotsu / kotsu） | MIT | `.sy-welcome-bg` 及其 `sy-welcome-*` 子元素 | `public/assets/welcome.css`、`public/assets/welcome.js` |
| 15 | 欢迎层弯箭头主按钮（W4） | https://uiverse.io/vinodjangid07/curly-crab-71 | vinodjangid07（Vinod Jangid） | MIT | `.sy-welcome-cta` / `.sy-welcome-cta-svg` | `public/assets/welcome.css`、`effects/src/welcome.tsx`（原 SVG 路径） |
| 16 | 前台共享三层星空 | https://uiverse.io/amir_6539/red-duck-82 | amir_6539（Amir_Code_09） | MIT | `.sy-home-stars` 及其三层星点 | `public/assets/home-stars.css`、`public/assets/home-stars.js` |

## 源码获取记录

首页星空取自用户提供的原始HTML/CSS。700/200/100个星点坐标、1/2/3px尺寸及50/100/150秒上移动画原样保留；重复拼接段通过`box-shadow: inherit`复用同一组坐标。选择器与动画名称已限定，未采用示例中未使用的`#title`字体/入场动画。作为新增底层与原Aceternity方块网格叠加，原网格组件、DOM和互动保留；首页、网站、软件、关于、推荐资源与详情页共享CSS/JS；浅色卡片保留深色文字。低动效静态、标签页隐藏及欢迎层打开时暂停；无手动暂停按钮，清理旧暂停偏好，无新增服务器请求或依赖。

| 组件 | 组件页 | 源码文件 | 许可文件 | 获取时间 |
| --- | --- | --- | --- | --- |
| Uiverse 描边按钮 | https://uiverse.io/adamgiebl/ugly-robin-41 | 页面内嵌 JSON-LD 的 `@graph[0].text` | 同页 `license` 字段（MIT，Copyright 2026 adamgiebl） | 2026-11-29 16:35 +08:00 |
| Uiverse 立方加载器 | https://uiverse.io/alexruix/white-cat-50 | 同上 | 同页（MIT，Alex Ruiz） | 2026-11-29 16:35 +08:00 |
| Uiverse 浮动标签输入框 | https://uiverse.io/alexruix/slippery-snail-18 | 同上 | 同页（MIT，Alex Ruiz） | 2026-11-29 16:35 +08:00 |
| Aceternity Squiggly Text | https://ui.aceternity.com/components/squiggly-text | `npx shadcn@latest add @aceternity/squiggly-text` → `effects/src/components/ui/squiggly-text.tsx`（registry `https://ui.aceternity.com/registry/squiggly-text.json`，shadcn 4.23.1，日志 `evidence/visual-interactions/cli/a1-shadcn-add-squiggly-text.log`） | MIT（Aceternity UI，作者 Manu Arora） | 2026-12-02 |
| Aceternity Background Cubes Grid | https://ui.aceternity.com/components/background-cubes-grid | `npx shadcn@latest add @aceternity/background-cubes-grid` → `effects/src/components/ui/background-cubes-grid.tsx`（日志 `evidence/visual-interactions/cli/a2-shadcn-add-background-cubes-grid.log`） | MIT（Aceternity UI） | 2026-12-02 |
| Uiverse 霓虹资源卡 | https://uiverse.io/Pravins01/odd-fly-66 | 组件页源码（MIT），两行署名原样保留在 `public/assets/neon-featured.js`、`public/assets/sy-neon.css` 顶部注释 | 同页（MIT，Copyright (c) gharsh11032000、Pravins01） | 2026-12-02 |
| Uiverse 分享按钮 | https://uiverse.io/Mohammad-Rahme-576/hard-starfish-64 | 组件页源码（MIT），两行署名原样保留在 `public/assets/share-ui.js`、`public/assets/sy-share.css` 顶部注释 | 同页（MIT，Copyright (c) Mohammad-Rahme-576） | 2026-12-02 |
| Aceternity 3D Card | https://ui.aceternity.com/components/3d-card | `npx shadcn@latest add @aceternity/3d-card-demo` → `effects/src/components/3d-card-demo.tsx`、`effects/src/components/ui/3d-card.tsx`（registry `https://ui.aceternity.com/registry/3d-card-demo.json`，日志 `evidence/first-identity-welcome/cli/w3-shadcn-add-3d-card-demo.log`） | MIT（Aceternity UI，作者 Manu Arora） | 2026-12-02 |
| Uiverse 欢迎层赛博背景卡 | https://uiverse.io/00Kubi/cowardly-eagle-56 | 用户提供的组件源码（MIT），两行署名原样保留在 `public/assets/welcome.css`、`public/assets/welcome.js` 顶部注释 | 同页（MIT，Copyright (c) kennyotsu (kotsu), 00Kubi (Kubi)） | 2026-12-02 |
| Uiverse 弯箭头主按钮 | https://uiverse.io/vinodjangid07/curly-crab-71 | 用户提供的组件源码（MIT），两行署名原样保留在 `public/assets/welcome.css` 顶部注释，原 SVG 路径在 `effects/src/welcome.tsx` | 同页（MIT，Copyright (c) vinodjangid07 (Vinod Jangid)） | 2026-12-02 |

## 关于早期版本的说明

在公开仓库准备阶段，以下内容因**再分发授权不明确**被替换：

- 19 个 Windows 软件图标与 5 个 Android 应用图标（来源为本地安装器静态提取、官网 favicon 或第三方信息站，
  其中 1 项来源本身「未证实」）——已删除 `public/assets/icons/real/`、`public/assets/icons/android/`，
  改为站内自制 SVG，映射由 `scripts/build-icon-manifest.js` 重新生成。
- 资源卡高光与分类倾斜早期参考过 React Bits 的 SpotlightCard / TiltedCard（MIT + Commons Clause，
  该许可限制「再分发组件本身或其移植版本」）。为避免把移植版放进公开仓库，这两个效果已按独立思路重写：
  指针位置直接换算、透明度与变换交给 CSS transition，不再使用逐帧插值循环，也不再包含 React Bits 代码。
- 首页逐字入场原本登记为参考 React Bits 的 Split Text；现版本是本站自己的滚动进度调色实现，
  不依赖 GSAP/React，也不再声明为改编。

`tmp/` 是本地工作目录（已在 `.gitignore` 中忽略）。组件页可能随版本更新，若重读发现结构变化，
以本站源码与 `THIRD_PARTY_NOTICES.md` 的声明为准。

## 10. 页头工作台与指针光（本站自写）

- 位置：`public/software.html`、`public/websites.html` 的 `.stage-lab`，样式 `public/assets/stage.css`，脚本 `public/assets/stage.js`。
- 来源：没有复制第三方组件代码。构图沿用本站既有的「细线网格 + 纵深面板 + 局部光」语言；
  条目、版本与域名取自 `content/` 的正式收录数据，链接直达官网。
- 许可：随本站代码以 MIT 发布；无第三方署名义务。
- 降级：`hover: none`、`pointer: coarse`、`prefers-reduced-motion: reduce` 下不绑定指针光，面板保持静态层次。

## 11. 首页互动升级（A1/A2/A4/A5，2026-12-02）

四项均为**真实组件源码**落地，不是自写近似：

- **A1 Squiggly Text**：由 `npx shadcn@latest add @aceternity/squiggly-text` 生成 `effects/src/components/ui/squiggly-text.tsx`，
  经 `effects/src/squiggly.tsx` 用 `createRoot` 只挂到首页主标题里的「值得用」`<span data-squiggly-text>`，
  效果是 SVG `feTurbulence` + `feDisplacementMap` 位移（原组件默认 steps=5、baseFrequency=0.02、numOctaves=3），
  **不作为 font-family**，CSS 只给 `.sy-squiggle{position:relative}`；鼠标悬停/搜索框键盘聚焦触发一次，2.4s 后自动卸载复原为纯文本，
  减小动效时永不挂载，禁用 JS 时标题仍是服务端 HTML 原文。
- **A2 Background Cubes Grid**：同一 `npx shadcn@latest add` 流程生成 `background-cubes-grid.tsx`（isometric 变体，
  three.js 实例化几何 + 自定义着色器），只挂在首页首屏 `.home-hero-cubes`，`pointer-events:none`、
  `IntersectionObserver` + `visibilitychange` 双向挂载/销毁，无 WebGL 或加载失败切静态网格 `.is-static`，
  reduced-motion 完全不加载 three，触屏/窄屏减少格子数与 idle 涟漪。整站只有首页这一个页面 import 该岛。
- **A4 霓虹资源卡**：`public/assets/neon-featured.js` + `sy-neon.css`，全部规则限制在 `sy-neon-*` 命名空间，
  数据来自 `/api/resources?featured=1&pageSize=6`（为空时回落最近更新并在标题处说明），
  保留原组件黑底、紫青渐变外框、hover 边框旋转与柔光；原两行 credit 原样保留在两文件顶部注释。
- **A5 分享按钮**：`public/assets/share-ui.js` + `sy-share.css`，全部规则限制在 `sy-share-*`，
  首页「分享网站」与资源详情「分享资源」各一个入口，提供真实复制、系统分享（可用时）与 X/Facebook/LinkedIn 预填分享，
  浮层可用键盘与触屏开关、Escape/外点关闭；不读取身份恢复凭证或后台地址。原两行 credit 原样保留在两文件顶部注释。

依赖：`effects/` 子工程（React 18、three、motion、clsx、tailwind-merge，均 **MIT**）只在**首页**按需加载，
构建产物在 `public/assets/effects/`（`island.js` 3.44KB、`island.css` 3.34KB，`chunk-cubes.js` 496.7KB 懒加载），
全部自托管，无 CDN。构建入口 `npm run build:effects`，依赖版本锁定在 `effects/package-lock.json`。

## 12. 新身份首次欢迎层（W1–W6，2026-12-02）

三处均为**真实组件源码**落地，不是自写近似：

- **W3 中央 3D 卡**：由 `npx shadcn@latest add @aceternity/3d-card-demo` 生成
  `effects/src/components/3d-card-demo.tsx` 与 `effects/src/components/ui/3d-card.tsx`（registry `3d-card-demo.json`，
  shadcn CLI 4.23.1，日志 `evidence/first-identity-welcome/cli/w3-shadcn-add-3d-card-demo.log`）。
  `effects/src/welcome.tsx` 直接复用 `CardContainer`/`CardBody`/`CardItem`，只为「轻微倾斜」给 `CardContainer`
  增加可选 `rotateFactor`（默认 25 = 上游行为，欢迎层传 50 ≈ ±5°）；头像/昵称/按钮用不同 `translateZ` 分层。
- **W2 赛博背景装饰**：取自 Uiverse `00Kubi/cowardly-eagle-56`（深色渐变、cyber-lines、card-glare、
  glowing-elements、particles、corner-elements、scan-line），类名统一改为 `sy-welcome-*` 且只在欢迎层内生效，
  背景层 `pointer-events:none`，不遮挡卡片与按钮。
- **W4 主按钮**：取自 Uiverse `vinodjangid07/curly-crab-71`，保留 `#006aff` 底、8px `#c0dfff` 边、50px 圆角、
  hover 变亮 + jello 抖动与原始 SVG 弯箭头路径。

运行时：`public/assets/welcome.js` 是 ES module，只有在服务器确认「这个身份还没看过欢迎」
（`GET /api/visitor/session` 的 `welcomePending`）且恢复凭证提示已关闭后才动态 import；
领取由 `POST /api/visitor/welcome/claim` 原子完成（`UPDATE … WHERE welcome_pending = 1`，多标签只有一个成功）。
普通首页、游客、老账号、恢复身份都不加载欢迎脚本；React 岛失败时退回同结构静态卡，跳过/Escape 始终可用。

## 前台交互卡片替换（2026-12-03）

| 放置位置 | 来源 | 署名 | 实现 |
|---|---|---|---|
| 推荐资源页，替换 ill-submit 插画 | https://uiverse.io/00Kubi/cowardly-eagle-56 | MIT, Copyright (c) kennyotsu (kotsu), 00Kubi (Kubi) | sy-cyber-*，补齐25个区域，保留扫描、粒子和倾斜，点击聚焦表单 |
| 关于拾用页，替换 ill-about 插画 | https://uiverse.io/Smit-Prajapati/spicy-rat-83 | MIT, Copyright (c) Smit-Prajapati (Smit Prajapati) | sy-brand-*，保留金边展开，使用原拾用Logo，点击收录标准 |
| 首页收录说明旁，推荐资源入口 | https://uiverse.io/eslam-hany/nasty-zebra-54 | MIT, Copyright (c) eslam-hany (Eslam Hany) | sy-corners-*，保留原青色双角覆盖500ms效果，跳转/submit |

代码 public/assets/sy-editorial-cards.css 各分区顶部均保留精确来源版权；原始源码来自用户附件。文案本地化，尺寸响应式适配；键盘焦点等效、触屏默认可读、减少动态与隐藏页面暂停，无框架新增。三个组件用途明确，旧首屏立方网格与星空保持。

## 首页搜索输入框（2026-12-03）

来源：https://uiverse.io/Lakshay-art/curvy-earwig-22

From Uiverse.io by Lakshay-art - https://uiverse.io/Lakshay-art/curvy-earwig-22
MIT License, Copyright (c) Lakshay-art (Lakshay Gupta)

实现：public/assets/sy-search-input.css、public/index.html。保留黑底、紫粉conic边框、六层装饰、hover/focus旋转过渡、粉色光晕、原放大镜与漏斗图形。仅首页引用；不导入原示例800px网格。宽度适配首页680px搜索区，输入56px高、16px字体；输入、类型和按钮同处一条搜索栏，手机紧凑显示。漏斗容纳原类型select及现有站内自绘下拉，显示当前类型，非装饰按钮。保留q/type/表单ID和GET协议。所有新增类名/动画/SVG渐变ID限定sy-search-，没有新增依赖。清理源码无效//注释；输入后隐藏示例遮罩以免遮住用户文字。低动效静态，隐藏页面或欢迎层打开时停止筛选按钮装饰旋转。

首页搜索按钮同时适配 https://uiverse.io/doniaskima/wicked-eagle-30：From Uiverse.io by doniaskima - https://uiverse.io/doniaskima/wicked-eagle-30；MIT License, Copyright (c) doniaskima (doniaskima)。public/assets/sy-search-submit.css 保留原黑白胶囊、双斜面滑入、difference文字和300ms上下翻动；文字“搜索”，真实type=submit，名称/动画限定sy-search-submit-*，尺寸与输入区适配；键盘焦点等效触发，减少动态时静态。

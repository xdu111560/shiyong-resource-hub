# 界面素材来源与落地位置（UI SOURCES）

本文件逐条记录公开界面里每个「非原创但受启发」的交互：原始 URL、作者、许可、本站选择器、改动说明与降级策略。
许可证全文见 `THIRD_PARTY_NOTICES.md`。

## 总览

| # | 组件 | 来源 | 作者 | 许可 | 本站落地选择器 | 实现文件 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Spotlight Card | https://reactbits.dev/components/spotlight-card（React Bits） | David Haz | MIT + Commons Clause v1.0 | `.grid-res .res` + `.spot-light` / `.spot-edge` | `public/assets/effects.js`（第 1 节）、`public/assets/app.css`（「交互层」段） |
| 2 | Tilted Card | https://reactbits.dev/components/tilted-card（React Bits） | David Haz | MIT + Commons Clause v1.0 | `.hero-cats .cat.has-tilt` | `public/assets/effects.js`（第 2 节） |
| 3 | 描边按钮扫光 | https://uiverse.io/adamgiebl/ugly-robin-41 | Adam Giebl | MIT | `.btn.ghost::after` / `.btn-line::after` | `public/assets/app.css`（第 4 节） |
| 4 | 立方加载器 | https://uiverse.io/alexruix/white-cat-50 | Alex Ruiz | MIT | `#list-status .loader-cube`、投稿状态行 | `public/assets/effects.js`（第 3 节 `showLoading`）、`public/assets/list.js`、`public/assets/submit.js` |
| 5 | 浮动标签输入框 | https://uiverse.io/alexruix/slippery-snail-18 | Alex Ruiz | MIT | `.search-box.search-float` + `label[for="q"]` | `public/assets/app.css`（第 5 节）、`public/websites.html`、`public/software.html`、`public/assets/list.js`（`syncSearchFloat()`） |
| 6 | Split Text + Scroll Reveal（仅效果逻辑） | https://reactbits.dev/text-animations/split-text · https://reactbits.dev/text-animations/scroll-reveal | David Haz | MIT + Commons Clause v1.0 | `#stmt`、`#split-h2` 的 `.ch` 一次性逐字入场 | `public/assets/site.js`（`initHome`、`splitChars`、`paintChars`） |
| 7 | Cards / Patterns（卡片层次与背景肌理） | https://uiverse.io/cards · https://uiverse.io/patterns | Uiverse 社区作者（未复制具体组件代码） | MIT（平台组件许可） | `.scene-row` hover/press、`.statement` 网格、`.split` 点阵 | `public/assets/app.css`（首页两幕段）、`public/assets/home.js` |
| 8 | 猫啃珠圆体（子集） | https://www.maoken.com（本地包 `猫啃珠圆体_猫啃网.zip`） | MaokenZhuyuanTi / RocknRoll One Project Authors | SIL OFL 1.1 | `#stmt` 短标题 | `public/assets/fonts/maoken-zhuyuan-subset.woff2`、`public/assets/app.css`（`@font-face`） |

## 源码获取记录

| 组件 | 组件页 | 源码文件 | 许可文件 | 获取时间 |
| --- | --- | --- | --- | --- |
| Spotlight Card | https://reactbits.dev/components/spotlight-card | `tmp/vendor/spotlight.txt`（SpotlightCard.jsx，289 行，10294 字节） | `tmp/vendor/license.txt`（MIT + Commons Clause v1.0，Copyright (c) 2026 David Haz） | 2026-11-29 16:33 +08:00 |
| Tilted Card | https://reactbits.dev/components/tilted-card | `tmp/vendor/tilted.txt`（TiltedCard.jsx，19629 字节） | 同上 | 2026-11-29 16:33 +08:00 |
| Uiverse 描边按钮 | https://uiverse.io/adamgiebl/ugly-robin-41 | 页面内嵌 JSON-LD 的 `@graph[0].text` | 同页 `license` 字段（MIT，Copyright 2026 adamgiebl） | 2026-11-29 16:35 +08:00 |
| Uiverse 立方加载器 | https://uiverse.io/alexruix/white-cat-50 | 同上 | 同页（MIT，Alex Ruiz） | 2026-11-29 16:35 +08:00 |
| Uiverse 浮动标签输入框 | https://uiverse.io/alexruix/slippery-snail-18 | 同上 | 同页（MIT，Alex Ruiz） | 2026-11-29 16:35 +08:00 |

`tmp/` 是本地工作目录（已在 `.gitignore` 中忽略），上面记录的字节数与行数用于复核「读的是哪一份」；
组件页可能随版本更新，若重读发现结构变化，以本站 `public/assets/effects.js` 的改编说明为准。

## 1. Spotlight Card（资源卡光照）

- 原实现：React 组件，`THEMES.light/dark`、`falloff()` 生成 radial 渐变、`presence` 淡入、
  `follow = 1 - Math.exp(-dt / (0.015 + smoothing * 0.22))`、`proximity` 命中判定、`focusin` 跟随焦点、
  `prefers-reduced-motion` 时不做漂移、settled 后停止 rAF。
- 本站改编：
  - 去掉 React、Canvas 与 `color-mix`，改为纯 DOM 覆盖层（`.spot-light` 光照 + `.spot-edge` 边框环），
    由 `background: radial-gradient(...)` 直接写 CSSOM。
  - 光照强度大幅降低（中心 `rgba(91,124,240,0.07)`，38% 处 `rgba(143,213,241,0.05)`），确保正文对比度
    仍然过 4.5:1；边缘环 `rgba(47,224,208,0.55)` 只画 1px，用 `mask-composite` 裁出边框。
  - 指针事件只在 `hover: hover` 且 `pointer: fine` 时绑定；`(pointer: coarse)` 或 `(hover: none)` 直接不绑，
    触屏不出现「先点才亮」。
  - 全局 `pointermove` / `pointerdown` / `pointerout` / `scroll` / `visibilitychange` **只绑定一次**；
    列表筛选或分页触发的 `refresh()` 只补绑新卡片，并把已离开文档的旧卡片从集合里淘汰。
  - 所有计算合并到一个共享 rAF；**位置与透明度同时收敛后立即停帧**（指针停在卡片上不动也不会持续排帧），
    下一次真实 `pointermove` 再唤醒；`document.hidden` 时取消帧并停摆。
- 降级：`prefers-reduced-motion` 或粗指针时就地停用（撤掉 `has-spot`、光照透明度归零、取消 rAF），
  不刷新页面；媒体查询恢复后再就地启用，投稿表单里已填的内容不会丢。

## 2. Tilted Card（首页分类入口）

- 原实现：React 组件，`rotateAmplitude=12`、`perspective=800`、glare、shadow、parallax、弹簧积分。
- 本站改编：
  - 幅度压到 **≤3°**（`Math.max(-3, Math.min(3, (px - 0.5) * 6))`，py 同理），抬升固定 **4px**，
    没有 glare、没有翻转、没有 parallax，避免遮挡点击与文字。
  - 指数缓动 `1 - Math.exp(-dt / 0.12)` 收敛，settled 后移除 inline transform。
  - 只作用于首页 `.hero-cats .cat`；列表资源卡 `.res` 悬停只做 4px 位移，**不旋转**
    （`interaction-check.js` 有断言：列表卡 transform 的 m13/m23 必须为 0）。
- 降级：触屏、无悬停、`prefers-reduced-motion` 就地停用（transform 与阴影复位、取消 rAF），键盘 `focus` 时把倾斜归零；
  媒体查询变化不刷新页面，恢复后重新启用。

## 3. Uiverse 描边按钮扫光

- 原实现：`button:before` 高光条 `translateX(15em)`。
- 本站改编：改成 `::after` 的 45% 宽 `linear-gradient(90deg, transparent, rgba(143,213,241,.35), transparent)`，
  `animation: sweep .8s` 一次性扫过；不改变按钮尺寸、不遮挡 `:focus-visible` 轮廓（轮廓画在元素外侧）。
- 降级：只在 `@media (hover: hover) and (pointer: fine)` 生效；`prefers-reduced-motion` 下 `display: none`。

## 4. Uiverse 立方加载器

- 原实现：48px 方块 + 椭圆阴影，`jump7456` / `shadow324` 两个无限动画。
- 本站改编：18px，品牌渐变（`#8fd5f1 → #2fe0d0`），1.05s 循环；**只有真实请求超过 260ms 才插入 DOM**
  （`SYEffect.showLoading(container, label, { delay })`），请求结束立即移除，空闲时页面没有任何循环动画。
- 接入点：列表页 `#list-status`（`public/assets/list.js`）、投稿提交状态行（`public/assets/submit.js`）。
- 降级：`prefers-reduced-motion` 下 `animation: none`（只剩静态方块，文案仍表达「正在加载」）。

## 5. Uiverse 浮动标签输入框

- 原实现：`.input-group` + `.user-label`，`:focus ~ label` / `:valid ~ label` 时上移缩小。
- 本站改编：复用列表页已有的 `.search-box` 结构与放大镜图标，标签用 `:focus-within` 与 JS 维护的
  `.has-value` 控制上移；焦点色改为品牌蓝 `--accent`，不使用原稿的 Google 蓝；标签对比度按 craft-floor
  要求保持 ≥4.5:1。
- 降级：纯 CSS 过渡 180ms，减少动效时由全局 `@media (prefers-reduced-motion: reduce)` 关掉过渡。

## 6. React Bits Split Text / Scroll Reveal（首页短标题）

- 参考：Split Text 的「按字符拆分 + 时间轴绘制」、Scroll Reveal 的「进入视口只触发一次」。
- 本站改编：没有引入 React 或 GSAP；`splitChars()` 把短标题拆成 `.ch` span，`paintChars()` 在
  `requestAnimationFrame` 中一次性写到最终态，`IntersectionObserver`（threshold 0.25）触发后 `unobserve`。
  不做滚动位移、不做循环动画；hero 仍沿用原 1.25s 时间轴。
- 降级：`prefers-reduced-motion: reduce` 时提前返回，不拆字、直接显示完整文本；无 IntersectionObserver
  时同样直接写入最终态。

## 7. Uiverse Cards / Patterns（材质与背景）

- 参考：卡片悬停的边框/底色层次、细网格与点阵背景。
- 本站改编：只取视觉原则，没有复制任何组件代码。`.scene-row` 的 hover 底色、左侧 2px 青条与
  `:focus-visible` 轮廓均按本站变量重写；`.statement` 的网格与 `.split` 的点阵用 CSS 渐变生成，
  不引入图片、不使用泛光堆叠或伪数据卡片。
- 降级：减少动效时取消过渡；触屏不依赖 hover 才能看到信息。

## 8. 猫啃珠圆体子集（标题字体）

- 来源：用户提供的 `猫啃珠圆体_猫啃网.zip`，内含 `猫啃珠圆体 MaokenZhuyuanTi.ttf` 与 OFL.txt。
- 版权：Copyright 2023 MaokenZhuyuanTi（https://www.maoken.com）；Copyright 2020 RocknRoll One Project Authors。
- 许可：SIL Open Font License 1.1，完整文本保存在 `public/assets/fonts/OFL-MaokenZhuyuanTi.txt`。
- 本站改动：用 fonttools 子集化为 woff2，仅保留「少花时间寻找，留出使用。拾用」13 个字符（3132 字节），
  仅用于首页短标题；正文与控件一律使用系统中文字体栈，`font-display: swap` 保证加载失败时立即可读。
- 降级：`@font-face` 后接 `"Noto Sans SC", "Microsoft YaHei", "PingFang SC", sans-serif`。

## 未采用的素材

- 没有引入 React、Three.js、WebGL、framer-motion 或任何远程运行时。
- 没有使用 React Bits Pro 组件，也没有下载付费素材。
- 没有使用整屏粒子、光标替换、无限循环的全屏动画。

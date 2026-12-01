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
| 8 | 猫啃珠圆体（子集） | https://www.maoken.com（本地包 `猫啃珠圆体_猫啃网.zip`） | MaokenZhuyuanTi / RocknRoll One Project Authors | SIL OFL 1.1 | `#stmt` 短标题 | `public/assets/fonts/maoken-zhuyuan-subset.woff2`、`public/assets/app.css`（`@font-face`） |
| 9 | 资源卡图标 | 本站自写生成脚本 | 本站 | 随项目许可 | `.res-icon-img` | `public/assets/icons/*.svg`、`scripts/build-icons.js`、`scripts/build-app-icons.js` |

## 源码获取记录

| 组件 | 组件页 | 源码文件 | 许可文件 | 获取时间 |
| --- | --- | --- | --- | --- |
| Uiverse 描边按钮 | https://uiverse.io/adamgiebl/ugly-robin-41 | 页面内嵌 JSON-LD 的 `@graph[0].text` | 同页 `license` 字段（MIT，Copyright 2026 adamgiebl） | 2026-11-29 16:35 +08:00 |
| Uiverse 立方加载器 | https://uiverse.io/alexruix/white-cat-50 | 同上 | 同页（MIT，Alex Ruiz） | 2026-11-29 16:35 +08:00 |
| Uiverse 浮动标签输入框 | https://uiverse.io/alexruix/slippery-snail-18 | 同上 | 同页（MIT，Alex Ruiz） | 2026-11-29 16:35 +08:00 |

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

# 视觉资产清单（ASSETS）

本站的插图、图标全部本地自托管：SVG 原创、无外部 CDN、不用 emoji 充当图标；全站文字使用系统字体栈，
不再加载任何第三方字体文件（早期使用的猫啃珠圆体子集已随 A1 移除）。首页另按需加载一个自托管的
React + Three 组件岛（立体方块背景与标题 Squiggly 位移），其余页面不加载该岛。
新身份首次欢迎层是独立的懒加载资源（`assets/welcome.css`、`assets/welcome.js`、`assets/effects/welcome.js`），
只有服务器确认「该身份还没看过欢迎」时才会请求，普通访问不加载。

## 1. 页头视觉（`public/assets/art/` + DOM 工作台）

四个页头各自构图：软件页与网站页用 DOM 工作台呈现真实条目，投稿页与关于页保留原创 SVG 插图。

| 文件 / 位置 | 主题 | 构图与材质 | 配色基调 | 体积 |
| --- | --- | --- | --- | --- |
| `software.html` + `assets/stage.css` | 软件下载 | 深夜蓝工作台 + 细线网格：ANDROID 5 款半透明背板（Termux / LocalSend / Ente Auth 版本号）叠 WINDOWS 19 款前景条目（Zotero / Blender / VS Code / OBS 版本与官网直链） | 深夜蓝 / 冰蓝 | CSS 约 8 KB |
| `websites.html` + `assets/stage.css` | 网站导航 | 浅色浏览器窗口：地址栏、分类页签、8 条在册站点（名称 + 域名 + 原站直链）；细线网格与指针局部光 | 青蓝 / 靛蓝 | 复用同一份 CSS |
| `ill-submit.svg` | 投稿 | 同心圆上传通道（虚线弧、托盘、下载箭头）+ 两张飞行文稿 + 三步流程条 + 回执卡 + EXE/MSI 标签 | 薄荷 / 浅蓝 | 7 346 B |
| `ill-about.svg` | 关于 | 暖砂纸面 + 装订线 + 左侧散落来源卡 + 中部整理托盘（勾选）+ 右侧装订成册发布页（印章）+ 底部尺子 | 暖砂 / 淡紫 | 7 561 B |

工作台里的条目名称、版本与域名全部来自正式收录数据（`content/*.json`），不做排行榜或使用量等站内没有的指标。
两个工作台的指针光由 `assets/stage.js` 写入 CSS 坐标，仅在 `hover: hover` + `pointer: fine` 且未开启减少动效时启用。

首页第三幕读取真实 `/api/resources` 的资源索引，不再使用陈列柜假界面。
插图均声明 `width`/`height` 与 `viewBox`，非首屏插图使用 `loading="lazy"`、`decoding="async"`。

## 2. 资源图标（`public/assets/icons/`）

全部为**本站自制的抽象几何图标**，不含任何厂商商标、产品标志或官网 favicon。

- 分类与兜底图标：`scripts/build-icons.js` 生成 `cat-*.svg`、`fallback.svg` 等原创图形。
- 条目图标：`scripts/build-app-icons.js` 生成 `public/assets/icons/<slug>.svg`（Windows 条目 19 个为仓库内既有原创 SVG，
  Android 条目 5 个由该脚本补齐；图形由名称哈希决定配色与几何形状）。
- 映射脚本：`scripts/build-icon-manifest.js` → `manifest.json`（名称 → 图标文件，31 条；缺失文件自动回落 `fallback.svg`）。
- 前端使用：`public/assets/site.js` 的 `iconFor()` / `iconImage()`，图片带 `loading="lazy"`、`decoding="async"`、
  显式宽高，`onerror` 自动降级到 `fallback.svg`。
- `manifest.json` 中的名称只用于条目索引，不对应任何厂商资产。

### 真实产品图标：私有图标包（不进仓库）

公开仓库准备阶段，仓库里曾有 19 个 Windows 产品图标与 5 个 Android 应用图标：来源包括本地安装器静态提取、
官网 favicon 与一个第三方信息站（其中 1 项来源本身标注「未证实」）。这些图片的**再分发授权不明确**
（商标与产品图版权归厂商，且部分来自非官方站点），因此不再进入 Git：

- 删除 `public/assets/icons/real/`、`public/assets/icons/android/`、`real-icons-report.json`、`preview.html`、`preview.css`；
- 删除机器可读的来源记录 `content/official-icon-sources.json`；
- 仓库内统一使用站内自制 SVG，映射由 `scripts/build-icon-manifest.js` 重新生成。

体验上仍保留「真实产品图标」：部署方可以把自备的真实图标放进仓库外的私有目录
（默认 `<DATA_DIR>/private-icons`，或 `PRIVATE_ICONS_DIR`），由 `icons.json` 建立「资源名称 → 文件」映射。
服务端 `/assets/icons/manifest.json` 会动态覆盖同名条目，`/assets/icons/real/<文件>` 只提供登记且存在的文件；
私有目录缺失、文件缺失或映射非法时自动回退到仓库内 SVG。映射可用
`node scripts/private-icons.js extract --from-git <旧提交>` 从历史清单恢复，或用 `import` 导入现成图标包，
详见 README「私有真实图标包」一节与 `scripts/private-icons.js`。

这样公开仓库只包含可确认由本站创作的图形，而运行环境仍可显示真实图标；私有图标不得提交进仓库。

## 3. 交互组件

| 组件 | 来源 | 作者 | 许可 | 本站落点 |
| --- | --- | --- | --- | --- |
| 资源卡光标高光 | 本站自写（无外部代码） | 本站 | 随项目许可 | `public/assets/effects.js`、`public/assets/app.css` |
| 首页分类入口倾斜 | 本站自写（无外部代码） | 本站 | 随项目许可 | `public/assets/effects.js` |
| 首页标题逐字入场 | 本站自写（无外部代码） | 本站 | 随项目许可 | `public/assets/site.js` |
| 描边按钮扫光 | `https://uiverse.io/adamgiebl/ugly-robin-41` | Adam Giebl | MIT | 主 CTA 边缘扫光 |
| 立方加载器 | `https://uiverse.io/alexruix/white-cat-50` | Alex Ruiz | MIT | 列表慢请求加载器 |
| 浮动标签输入框 | `https://uiverse.io/alexruix/slippery-snail-18` | Alex Ruiz | MIT | 检索控制台输入框 |

许可原文与逐条说明见 `THIRD_PARTY_NOTICES.md` 与 `UI-SOURCES.md`。Uiverse 三项为纯 MIT，随源码保留版权声明即可。

## 4. 体积与性能约定

- 静态资产（插图 + 图标 + 字体子集）合计 ≈ 90 KB，远低于 1.5 MB 上限。
- 无外部网络请求加载的字体、脚本、图片；CSP 仍为 `default-src 'self'`。
- 指针动效只在 `(hover: hover) and (pointer: fine)` 且未开启「减少动效」时挂载；页面隐藏时清除活动状态
  （实现见 `public/assets/effects.js`，浏览器验收断言见 `scripts/interaction-check.js`）。

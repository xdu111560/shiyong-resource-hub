# UI 来源与复用说明（首页片头）

本片头组合以下成熟开源实现，均为本地打包、由站点自身域名加载（满足现有 CSP `script-src 'self'`、无远端执行脚本）。

## 1. Anime.js 4.5.0（MIT）

- 官网：https://animejs.com/
- createDrawable 文档：https://animejs.com/documentation/svg/createdrawable/
- 官方可运行示例：`examples/svg-line-drawing/index.html`、`index.js`
  - 仓库：https://github.com/juliangarnier/anime/tree/master/examples/svg-line-drawing
  - 示例提交：`f1ad5c957e85a04eb92aedebde68faacb825de92`
  - 原始示例逻辑：`createTimeline().add(svg.createDrawable(...), { draw: [...] }, stagger(...))`
- 许可证：https://github.com/juliangarnier/anime/blob/master/LICENSE.md（MIT）
- 本地文件：`public/assets/vendor/anime-4.5.0.umd.min.js`（npm `animejs@4.5.0` 的 UMD bundle，SHA-256 `8d5b3a58a1f64023a04a4cedeef135a2263b18da04b35177ac13438a0bad033b`）
- 实际复用：
  - `createTimeline` 组织光束、描边、分层填充、扫光时间线（`public/assets/home-intro.js`）。
  - `svg.createDrawable('#introOutline')` + `draw: ['0 0', '0 1']` 驱动 Logo 轮廓描边，直接改编自官方 svg-line-drawing 示例的 draw 时间线；图形换成拾用自身轮廓，未复制 Anime 品牌图形。
  - `animate` 用于 4–5s 收束到导航的 translate/scale；`stagger` 用于四条光束错峰。

## 2. Magic UI Animated Beam（MIT）

- 文档：https://magicui.design/docs/components/animated-beam
- 源码：`apps/www/registry/magicui/animated-beam.tsx`
  - 仓库：https://github.com/magicuidesign/magicui
  - 文件提交：`243b835167e10d87044efe659753bcb6f4717929`
- 许可证：https://github.com/magicuidesign/magicui/blob/main/LICENSE.md（MIT）
- 实际复用（原生 SVG 适配，不引入 React/motion）：
  - 曲线路径容器 + 线性渐变描边 + 路径 `pathLength="1"` + `stroke-dasharray/offset` 的“光束生长”结构；
  - 四条贝塞尔曲线由画面外缘汇聚到 Logo 中心（`public/index.html` 的 `.intro-beams`）。
  - 去掉了组件里的 DOM 测量与 React 生命周期，改为固定 viewBox 与时间线控制。

## 3. Magic UI Particles（MIT）

- 文档：https://magicui.design/docs/components/particles
- 源码：`apps/www/registry/magicui/particles.tsx`
  - 文件提交：`6e8aebd1cf9ae4309515660173e815c5dd6babba`
- 许可证：同上（MIT）
- 实际复用（原生 Canvas 适配）：
  - Canvas 粒子场、按视口尺寸与 DPR（上限 2）重建画布；
  - 粒子数量桌面 60、手机 26（低于规格上限 80/30），向中心轻微聚集、前后层透明度差异；
  - 跳过/结束/页面隐藏时取消 RAF。

## 4. React Bits Light Rays（仅评估，不采用）

- 文档：https://reactbits.dev/backgrounds/light-rays
- 许可证：https://github.com/DavidHDev/react-bits/blob/main/LICENSE.md（MIT + Commons Clause）
- 结论：Commons Clause 对“组件再分发/销售”有限制，本轮**未复制、未打包、未运行**；仅参考其“斜向柔光”质感，用 CSS 渐变与自绘光束实现。

## 未使用

- 无 Google Fonts、无 CDN 运行时、无第三方统计或跟踪请求；所有资源同源加载。
- 未使用未授权付费素材；未把概念展示板整图裁为线上资产。

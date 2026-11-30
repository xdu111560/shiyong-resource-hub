# 第三方组件与许可（THIRD PARTY NOTICES）

本站公开界面里有 8 项交互/视觉实现改编自开源组件或字体。它们不是「引用 CDN」，而是把原始 CSS/JS 逻辑用本站原本的
原生实现重写后本地自托管（`public/assets/effects.js`、`public/assets/site.js` 与 `public/assets/app.css`），运行时没有加载 React、Three、
WebGL 或任何远程脚本。

改编保留原作者版权与许可，逐个组件的落地位置、改动说明见 `UI-SOURCES.md`。

---

## 1. React Bits · SpotlightCard

- 来源：https://reactbits.dev/get-started/index （组件 Spotlight Card）
- 仓库：https://github.com/DavidHDev/react-bits
- 许可证文件：https://github.com/DavidHDev/react-bits/blob/main/LICENSE.md
- 许可：**MIT + Commons Clause License Condition v1.0**（不是纯 MIT）
- 本站用途：资源卡光标跟随光照与边缘反馈（`public/assets/effects.js` 第 1 节）

## 2. React Bits · TiltedCard

- 来源：同上（组件 Tilted Card）
- 许可：**MIT + Commons Clause License Condition v1.0**
- 本站用途：仅首页分类入口的轻微倾斜（≤3°、抬升 ≤4px），列表卡片不倾斜

### 上述两项共同适用的完整许可文本

```
MIT + Commons Clause License Condition v1.0

Copyright (c) 2026 David Haz

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, and distribute the Software **as part of an application, website, or product**, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

## Commons Clause Restriction

You may use this Software, including for any commercial purpose, **so long as you do not sell, sublicense, or redistribute the components themselves-whether alone, in a bundle, or as a ported version.**

The same restriction covers the React Bits tools (Background Studio, Texture Lab, Shape Magic, Center Stage, Sound Lab and any tools added later) and the sounds in the sound library. **You may not sell, sublicense, or redistribute the tools or the sounds themselves, or offer the tools or a substantially similar copy of them as a hosted service-whether alone, in a bundle, or as a ported version.**

What you make with the tools is yours to use. You can use exported code, images, videos, and audio files in any personal or commercial application, website, or product, including paid ones. **You may not sell or redistribute the exports on their own, either individually or as the product itself, such as a sound, texture, background, or template pack.**

## No Warranty

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 3. Uiverse · adamgiebl/ugly-robin-41（描边胶囊按钮扫光）

- 来源：https://uiverse.io/adamgiebl/ugly-robin-41
- 作者：Adam Giebl（https://uiverse.io/profile/adamgiebl）
- 许可：MIT（页面内嵌 JSON-LD 声明 `license: https://opensource.org/licenses/MIT`）
- 本站用途：`.btn.ghost` / `.btn-line` 悬停时的横向扫光，只在 `hover: hover` + `pointer: fine` 下启用

## 4. Uiverse · alexruix/white-cat-50（立方加载器）

- 来源：https://uiverse.io/alexruix/white-cat-50
- 作者：Alex Ruiz（https://uiverse.io/profile/alexruix）
- 许可：MIT
- 本站用途：列表/投稿的真实慢请求加载指示（`.loader-cube`），请求结束即移除

## 5. Uiverse · alexruix/slippery-snail-18（浮动标签输入框）

- 来源：https://uiverse.io/alexruix/slippery-snail-18
- 作者：Alex Ruiz
- 许可：MIT
- 本站用途：列表页搜索框的浮动标签（`.search-float`），聚焦或已有内容时标签上移

### 上述三项共同适用的 MIT 文本

```
MIT License

Copyright (c) 2026 Adam Giebl（ugly-robin-41）
Copyright (c) 2026 Alex Ruiz（white-cat-50、slippery-snail-18）

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 6. React Bits · Split Text / Scroll Reveal（仅效果逻辑）

- 来源：https://reactbits.dev/text-animations/split-text · https://reactbits.dev/text-animations/scroll-reveal
- 作者：David Haz（与第 1、2 项相同）
- 许可：**MIT + Commons Clause License Condition v1.0**（全文见第 2 节后的许可块）
- 本站用途：首页 `#stmt` 与 `#split-h2` 的短标题一次性逐字入场；没有引入 React/GSAP，也不随滚动重复播放。
  减少动效时直接显示完整文本。

## 7. Uiverse · Cards / Patterns（视觉原则参考）

- 来源：https://uiverse.io/cards · https://uiverse.io/patterns
- 作者：Uiverse 社区作者；本站**没有复制具体组件代码**，只参考卡片层次、悬停材质与细网格/点阵背景的组织方式。
- 许可：Uiverse 公开组件以 MIT 为主；因未复制代码，不在此附具体作者版权行。
- 本站用途：`.scene-row` 的 hover/press/focus 材质，`.statement` 网格纸与 `.split` 点阵背景均用 CSS 渐变重写。

## 8. 猫啃珠圆体（MaokenZhuyuanTi）子集

- 来源：用户提供的 `猫啃珠圆体_猫啃网.zip`；项目主页 https://www.maoken.com
- 版权：Copyright 2023 MaokenZhuyuanTi（https://www.maoken.com）；Copyright 2020 RocknRoll One Project Authors
- 许可：**SIL Open Font License 1.1**；完整许可文本见 `public/assets/fonts/OFL-MaokenZhuyuanTi.txt`
- 本站改动：使用 fonttools 子集化为 WOFF2，仅保留首页标题所需 13 个字符（3132 字节），
  文件为 `public/assets/fonts/maoken-zhuyuan-subset.woff2`；仅用于短标题，正文使用系统中文字体栈。
  该子集不单独售卖或再分发，保留原始版权与许可文本。

---

## 站内其它第三方资源

| 资源 | 许可/说明 |
| --- | --- |
| 站点 Logo（`public/assets/logo.svg`、`logo-mono.svg`、`favicon.svg`） | 本站原创 SVG，无第三方来源 |
| 首页两幕的网格/点阵/圆环与真实资源图标 | 网格与点阵为 CSS 渐变，图标来自本地 `public/assets/icons/`（原创或已记录的第三方图标） |
| 字体 | 仅首页短标题自托管猫啃珠圆体子集（OFL 1.1，见第 8 项）；其余使用系统字体栈（Segoe UI / 微软雅黑 / system-ui） |
| 站点收录的资源条目 | 版权归各自厂商与作者，本站只做介绍并指向官方页面，不托管安装包；许可与授权以厂商条款为准 |
| 站点收录的网站 | 仅收录链接与简介，内容版权归各站所有 |

## 使用边界

React Bits 的三项改编在**本站内部使用**：作为拾用这个网站自身界面的一部分。本项目不分发、不售卖、不再分发
React Bits 组件本身或其移植版本，也不把组件作为独立库发布到 npm 或任何组件市场。

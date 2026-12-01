# 第三方组件与许可（THIRD PARTY NOTICES）

> 首页片头（Anime.js / Magic UI）已在提交 `bb8f233` 一并移除，相关声明不再适用；本文件其余来源与许可继续有效。

本站公开界面里有少数交互/字体实现受开源社区作品启发，均为把思路用本站原生代码重写后本地自托管
（`public/assets/effects.js`、`public/assets/site.js`、`public/assets/app.css`），运行时没有加载 React、Three、
WebGL 或任何远程脚本。

- 资源卡高光、首页分类入口倾斜、首页标题逐字入场：**本站自写**，未复制第三方组件代码（实现说明见 `UI-SOURCES.md`）。
- 立方加载器、描边按钮扫光、浮动标签输入框：改编自 Uiverse 公开组件，许可为 **MIT**，保留作者版权与许可文本。
- 猫啃珠圆体子集：**SIL OFL 1.1**，保留原始版权与许可文本。
- 资源卡图标：**本站自制 SVG**，不含任何厂商商标或产品标志。

逐个组件的落地位置、改动说明见 `UI-SOURCES.md`。

---

## 1. Uiverse · adamgiebl/ugly-robin-41（描边胶囊按钮扫光）

- 来源：https://uiverse.io/adamgiebl/ugly-robin-41
- 作者：Adam Giebl（https://uiverse.io/profile/adamgiebl）
- 许可：MIT（页面内嵌 JSON-LD 声明 `license: https://opensource.org/licenses/MIT`）
- 本站用途：`.btn.ghost` / `.btn-line` 悬停时的横向扫光，只在 `hover: hover` + `pointer: fine` 下启用

## 2. Uiverse · alexruix/white-cat-50（立方加载器）

- 来源：https://uiverse.io/alexruix/white-cat-50
- 作者：Alex Ruiz（https://uiverse.io/profile/alexruix）
- 许可：MIT
- 本站用途：列表/投稿的真实慢请求加载指示（`.loader-cube`），请求结束即移除

## 3. Uiverse · alexruix/slippery-snail-18（浮动标签输入框）

- 来源：https://uiverse.io/alexruix/slippery-snail-18
- 作者：Alex Ruiz
- 许可：MIT
- 本站用途：列表页搜索框的浮动标签（`.search-float`），聚焦或已有内容时标签上移

### 上述三项共同适用的 MIT 文本

```
MIT License

Copyright (c) Adam Giebl（ugly-robin-41）
Copyright (c) Alex Ruiz（white-cat-50、slippery-snail-18）

（原页面未标注版权年份，此处不臆造年份；以 Uiverse 原页面记录为准。）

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

## 4. 猫啃珠圆体（MaokenZhuyuanTi）子集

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
| 资源图标（`public/assets/icons/*.svg`） | 本站自制抽象图形，不含任何厂商商标；脚本见 `scripts/build-icons.js`、`scripts/build-app-icons.js` |
| 图标来源映射（`public/assets/icons/manifest.json`） | 仅按条目名称索引到站内文件，不引用第三方图片 |
| 字体 | 仅首页短标题自托管猫啃珠圆体子集（OFL 1.1，见第 4 项）；其余使用系统字体栈（Segoe UI / 微软雅黑 / system-ui） |
| 站点收录的资源条目 | 版权归各自厂商与作者，本站只做介绍并指向官方页面，不托管安装包；许可与授权以厂商条款为准 |
| 站点收录的网站 | 仅收录链接与简介，内容版权归各站所有 |

## 服务端运行时依赖

| 依赖 | 版本 | 许可 | 说明 |
| --- | --- | --- | --- |
| express | 4.22.3（package.json `^4.21.2`） | MIT | HTTP 服务与路由 |
| busboy | 1.6.0（`^1.6.0`） | MIT（npm 包元数据） | multipart 上传解析 |

上述依赖随 `npm install` 安装，不在仓库内再分发源码。

## 说明

- 本站不使用第三方产品标志图片；早期版本曾放入从本地安装器提取或官网下载的产品图标，因再分发授权不明确，
  已在公开仓库准备时全部移除，改为 `scripts/build-app-icons.js` 生成的抽象图标。
- 运行环境可选加载「私有真实图标包」：真实产品图标只存放在部署机器的仓库外目录（`PRIVATE_ICONS_DIR`），
  不随本仓库分发；其版权与再分发许可仍归各厂商，部署方需自行确认使用权，本站不对此类图标授予任何许可。
- Uiverse 三项组件以 MIT 许可随本站源码一并提供，若再分发本站源码，请保留本文件与其中的版权声明。

# 第三方组件与许可（THIRD PARTY NOTICES）

> 首页片头（Anime.js / Magic UI）已在提交 `bb8f233` 一并移除，相关声明不再适用；本文件其余来源与许可继续有效。

本站公开界面里有少数交互实现来自开源社区组件，均已把源码落地到仓库并本地自托管
（`public/assets/effects/`、`public/assets/neon-featured.js`、`public/assets/sy-neon.css`、
`public/assets/share-ui.js`、`public/assets/sy-share.css`）。**只有首页**会按需加载 React 18 / three.js / motion
组件岛（`public/assets/effects/island.js` 与懒加载 chunk），服务端仍是 Express 静态托管；不使用 CDN、不加载远程脚本。

- 资源卡高光、首页分类入口倾斜、首页标题逐字入场：**本站自写**，未复制第三方组件代码（实现说明见 `UI-SOURCES.md`）。
- 立方加载器、描边按钮扫光、浮动标签输入框、霓虹精选卡、分享按钮、欢迎层赛博背景卡、弯箭头主按钮、首页星空背景：来自 Uiverse 公开组件，许可为 **MIT**，保留作者版权与许可文本。
- Squiggly Text、Background Cubes Grid、3D Card（欢迎层中央卡）：来自 **Aceternity UI**（MIT），由官方 shadcn registry 命令真实生成，保留作者版权与许可文本。
- 资源卡图标：**本站自制 SVG**，不含任何厂商商标或产品标志。
- 字体：全部使用系统字体栈（Segoe UI / 微软雅黑 / PingFang SC / system-ui），**不再自托管任何字体文件**；
  早期版本的猫啃珠圆体子集已随 A1 提交移除。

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

## 4. Aceternity UI · squiggly-text（首页标题 Squiggly Text）

- 来源：https://ui.aceternity.com/components/squiggly-text
- 获取方式：`npx shadcn@latest add @aceternity/squiggly-text`（registry `https://ui.aceternity.com/registry/squiggly-text.json`，shadcn CLI 4.23.1，日志见 `evidence/visual-interactions/cli/a1-shadcn-add-squiggly-text.log`）
- 作者：Manu Arora / Aceternity UI
- 许可：MIT
- 本站用途：首页主标题「值得用」的短时 SVG 位移效果（`effects/src/components/ui/squiggly-text.tsx`），不参与字体设置

## 5. Aceternity UI · background-cubes-grid（首屏立体方块网格）

- 来源：https://ui.aceternity.com/components/background-cubes-grid
- 获取方式：`npx shadcn@latest add @aceternity/background-cubes-grid`（日志 `evidence/visual-interactions/cli/a2-shadcn-add-background-cubes-grid.log`）
- 作者：Manu Arora / Aceternity UI
- 许可：MIT
- 本站用途：首页首屏右侧等距方块网格（three.js 实例化几何 + 自定义着色器），无 WebGL/低动效时静态回退

## 6. Uiverse · Pravins01/odd-fly-66（首页精选霓虹资源卡）

- 来源：https://uiverse.io/Pravins01/odd-fly-66
- 作者：Pravins01（原始署名亦记录 gharsh11032000 / Harsh Gupta）
- 许可：MIT
- 本站用途：首页「精选推荐」最多 6 张资源卡，黑底紫青渐变框与 hover 边框旋转；
  原两行署名原样保留在 `public/assets/neon-featured.js`、`public/assets/sy-neon.css` 顶部注释

## 7. Uiverse · Mohammad-Rahme-576/hard-starfish-64（分享按钮与浮层）

- 来源：https://uiverse.io/Mohammad-Rahme-576/hard-starfish-64
- 作者：Mohammad-Rahme-576
- 许可：MIT
- 本站用途：首页「分享网站」与资源详情「分享资源」的紫蓝胶囊按钮、浮层与社交入口；
  原两行署名原样保留在 `public/assets/share-ui.js`、`public/assets/sy-share.css` 顶部注释

## 8. Aceternity UI · 3d-card-demo（新身份欢迎层中央 3D 卡）

- 来源：https://ui.aceternity.com/components/3d-card
- 获取方式：`npx shadcn@latest add @aceternity/3d-card-demo`
  （registry `https://ui.aceternity.com/registry/3d-card-demo.json`，shadcn CLI 4.23.1，
  生成 `effects/src/components/3d-card-demo.tsx` 与 `effects/src/components/ui/3d-card.tsx`，
  日志见 `evidence/first-identity-welcome/cli/w3-shadcn-add-3d-card-demo.log`）
- 作者：Manu Arora / Aceternity UI
- 许可：MIT
- 本站改动：仅给 `CardContainer` 增加一个可选的 `rotateFactor` 参数（默认 25，与上游行为一致），
  欢迎层传 50 得到约 ±5° 的轻微倾斜；`CardContainer`/`CardBody`/`CardItem` 组件本体按 CLI 生成内容使用
- 本站用途：`effects/src/welcome.tsx`，只在符合欢迎条件时懒加载，不进入首页/后台默认加载路径

## 9. Uiverse · 00Kubi/cowardly-eagle-56（欢迎层赛博背景装饰）

- 来源：https://uiverse.io/00Kubi/cowardly-eagle-56
- 作者：00Kubi（原始署名亦记录 kennyotsu / kotsu）
- 许可：MIT
- 本站用途：欢迎层的深色渐变、cyber-lines、card-glare、glowing-elements、particles、
  corner-elements、scan-line 视觉语言；类名统一改为 `sy-welcome-*` 并限定在欢迎层内，
  背景层 `pointer-events:none` 不挡操作；
  原两行署名原样保留在 `public/assets/welcome.css`、`public/assets/welcome.js` 顶部注释

## 10. Uiverse · vinodjangid07/curly-crab-71（欢迎层弯箭头主按钮）

- 来源：https://uiverse.io/vinodjangid07/curly-crab-71
- 作者：vinodjangid07（Vinod Jangid）
- 许可：MIT
- 本站用途：欢迎层「开始探索」主按钮（`#006aff` 底、8px `#c0dfff` 边、50px 圆角、
  hover 变亮 + jello 抖动），保留原 SVG 箭头路径；
  原两行署名原样保留在 `public/assets/welcome.css` 顶部注释

### 第 4–10 项共同适用的 MIT 文本

```
MIT License

Copyright (c) Manu Arora（Aceternity UI）
Copyright (c) gharsh11032000、Pravins01（odd-fly-66）
Copyright (c) Mohammad-Rahme-576（hard-starfish-64）
Copyright (c) kennyotsu (kotsu)、00Kubi（cowardly-eagle-56）
Copyright (c) vinodjangid07（Vinod Jangid）（curly-crab-71）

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

## 11. 首页互动岛的前端构建依赖（仅首页按需加载）

| 依赖 | 许可 | 说明 |
| --- | --- | --- |
| react / react-dom 18.3.1 | MIT | 首页组件岛运行时 |
| three 0.170.0 | MIT | 首屏方块网格 WebGL 渲染 |
| motion 12.x | MIT | Squiggly Text 的逐帧位移驱动 |
| clsx / tailwind-merge | MIT | 组件 className 合并工具 |
| vite / tailwindcss（devDependencies） | MIT | 构建 `public/assets/effects/`，不随运行时分发 |

源码与锁文件在 `effects/package.json`、`effects/package-lock.json`；构建入口 `npm run build:effects`。

---

## 12. Uiverse · amir_6539/red-duck-82（前台三层星空背景）

- 来源：https://uiverse.io/amir_6539/red-duck-82 （用户提供完整HTML/CSS）
- Copyright (c) amir_6539 (Amir_Code_09)
- 许可：MIT；适用上文第4–10项共同列出的MIT许可全文。
- 实现：`public/assets/home-stars.css`、`public/assets/home-stars.js`；代码顶部保留原作者要求的来源与版权注释。
- 保留原有星点数据、尺寸、滚动节奏与渐变，重复段复用相同box-shadow；仅增加命名空间、可访问性、暂停/低动效和首页配色适配。原Aceternity方块网格仍保留，不移除其源码或许可。

## 站内其它第三方资源

| 资源 | 许可/说明 |
| --- | --- |
| 站点 Logo（`public/assets/logo.svg`、`logo-mono.svg`、`favicon.svg`） | 本站原创 SVG，无第三方来源 |
| 资源图标（`public/assets/icons/*.svg`） | 本站自制抽象图形，不含任何厂商商标；脚本见 `scripts/build-icons.js`、`scripts/build-app-icons.js` |
| 图标来源映射（`public/assets/icons/manifest.json`） | 仅按条目名称索引到站内文件，不引用第三方图片 |
| 字体 | 不再自托管字体文件：标题与正文统一使用系统字体栈（Segoe UI / 微软雅黑 / PingFang SC / system-ui） |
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
- Uiverse 八项组件与 Aceternity 三项组件均以 MIT 许可随本站源码一并提供，若再分发本站源码，请保留本文件与其中的版权声明。

## 前台交互卡片新增使用（2026-12-03）

来源与实现：
- https://uiverse.io/00Kubi/cowardly-eagle-56 — public/assets/sy-editorial-cards.css 的 sy-cyber-*，推荐资源页
- https://uiverse.io/Smit-Prajapati/spicy-rat-83 — 同文件 sy-brand-*，关于页
- https://uiverse.io/eslam-hany/nasty-zebra-54 — 同文件 sy-corners-*，首页收录说明

MIT License

Copyright (c) kennyotsu (kotsu), 00Kubi (Kubi)
Copyright (c) Smit-Prajapati (Smit Prajapati)
Copyright (c) eslam-hany (Eslam Hany)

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

## 首页搜索输入框 · Lakshay-art/curvy-earwig-22

来源：https://uiverse.io/Lakshay-art/curvy-earwig-22
实现：public/assets/sy-search-input.css（sy-search-*），public/index.html；来源与版权注释保留在代码顶部。

MIT License

Copyright (c) Lakshay-art (Lakshay Gupta)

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

## 首页搜索按钮 · doniaskima/wicked-eagle-30

来源：https://uiverse.io/doniaskima/wicked-eagle-30
实现：public/assets/sy-search-submit.css 与 public/index.html

MIT License

Copyright (c) doniaskima (doniaskima)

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

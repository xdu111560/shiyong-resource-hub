# 视觉资产清单（ASSETS）

本轮 W 任务的插图、图标与自检产物。全部是本地自托管的 SVG，无外部运行时、无 WebGL、无 emoji 充当图标；
首页标题使用自托管的猫啃珠圆体子集（OFL 1.1），其余文字使用系统字体。

## 1. 主题插图（`public/assets/art/`）

四张插图各自独立构图与配色，不是同一线框换色。

| 文件 | 主题 | 构图与材质 | 配色基调 | 体积 |
| --- | --- | --- | --- | --- |
| `ill-website.svg` | 网站导航 | 倾斜陈列墙（渐变缩略图展板）+ 居中浏览器展台（青绿渐变主图、三张白卡、三枚彩色入口）+ 悬浮搜索控制台 + 角标尺与刻度 | 青蓝 → 淡紫 | 8 245 B |
| `ill-software.svg` | 软件下载 | 深夜蓝舞台 + 双光柱 + 网格地平线 + 浅框显示器（四色应用磁贴、进度条）+ 深色手机（2×2 应用）+ 下载浮卡 | 深夜蓝 / 冰蓝 | 8 140 B |
| `ill-submit.svg` | 投稿 | 同心圆上传通道（虚线弧、托盘、下载箭头）+ 两张飞行文稿 + 三步流程条 + 回执卡 + EXE/MSI 标签 | 薄荷 / 浅蓝 | 7 346 B |
| `ill-about.svg` | 关于 | 暖砂纸面 + 装订线 + 左侧散落来源卡 + 中部整理托盘（勾选）+ 右侧装订成册发布页（印章）+ 底部尺子 | 暖砂 / 淡紫 | 7 561 B |

首页第三幕已改为读取真实 `/api/resources` 的资源索引，不再使用陈列柜假界面；`hero-scene.svg` 仅作为历史文件保留，未被任何页面引用。
插图合计 **31 292 B**，单张均远低于 250 KB 限制；均声明 `width`/`height` 与 `viewBox`，非首屏插图使用 `loading="lazy"`，`decoding="async"`。

## 2. 资源图标（`public/assets/icons/`）

- 生成脚本：`scripts/build-icons.js`（26 个资源图标 + `fallback.svg` + 13 个分类兜底图标 `cat-*.svg`）。
- 映射脚本：`scripts/build-icon-manifest.js` → `manifest.json`（名称 → 图标文件，26 条；缺失文件自动回落 `fallback.svg`）。
- 前端使用：`public/assets/site.js` 的 `iconFor()` / `iconImage()`，图片带 `loading="lazy"`、`decoding="async"`、显式宽高，`onerror` 自动降级到 `fallback.svg`。
- 体积：40 个 SVG 共 **50 416 B**。
- 自检预览页：`public/assets/icons/preview.html` + `preview.css`（仅本地核对用，不在导航中暴露）。

图标为**原创分类/功能图形**：按条目类型画（终端、云、盾、立方、书、双屏、芯片、垃圾桶、相机、音符、下载箭头、分享节点等），**不使用、也不伪造任何厂商商标**。未登记条目使用 `fallback.svg`（四宫格图形），不会出现坏图。

## 3. 三次方组件（沿用上一轮 V 任务）

| 组件 | 来源 | 作者 | 许可 | 本站落点 |
| --- | --- | --- | --- | --- |
| Spotlight Card | `https://reactbits.dev/components/spotlight-card` | David Haz | MIT + Commons Clause v1.0 | 资源卡光源层（`public/assets/effects.js`） |
| Tilted Card | `https://reactbits.dev/components/tilted-card` | David Haz | MIT + Commons Clause v1.0 | 首页分类入口倾斜（≤3°） |
| 扫描按钮 | `https://uiverse.io/adamgiebl/ugly-robin-41` | Adam Giebl | MIT | 主 CTA 边缘扫光 |
| 立方加载器 | `https://uiverse.io/alexruix/white-cat-50` | Alex Ruiz | MIT | 列表慢请求加载器 |
| 浮动标签输入框 | `https://uiverse.io/alexruix/slippery-snail-18` | Alex Ruiz | MIT | 检索控制台输入框 |

许可原文与逐条改编说明见 `THIRD_PARTY_NOTICES.md` 与 `UI-SOURCES.md`。React Bits 为 **MIT + Commons Clause**，不是纯 MIT：允许作为本站功能的一部分使用与修改，禁止把组件本身单独售卖或再分发。

## 4. 体积与性能约定

- 本轮新增静态资产（插图 + 图标）合计 ≈ **90 KB**，远低于 1.5 MB 上限。
- 无外部网络请求加载的字体、脚本、图片；CSP 仍为 `default-src 'self'`。
- 动效只在 `(hover: hover) and (pointer: fine)` 下挂载，`prefers-reduced-motion` 与页面隐藏时停帧（详见 `UI-SOURCES.md` 的降级说明，以及 `scripts/interaction-check.js` 的实测断言）。



共 19 个 PNG，均为 128×128 透明底。**判据：安装器自带资源不等于产品标志**——凡是安装器里只有通用 NSIS 盒子/光盘图标的，一律改用官方站点发布的标志（哪怕只有 16–32 像素），并在下面逐条记录来源 URL、源尺寸与获取方式。

| 条目 | 来源 | 来源 URL | 源尺寸 | 产出 |
| --- | --- | --- | --- | --- |
| blender | **Blender 官方扩展站 favicon（橙色标志）** | `https://extensions.blender.org/favicon.ico` | 48x48 | `assets/icons/real/blender.png` |
| cc-switch | 本地安装器静态提取（安装器自带即产品标志） | `D:\个人网站开发\exe安装包\CC-Switch-v4.0.42-Windows.msi` | 256x256 | `assets/icons/real/cc-switch.png` |
| chatgpt | **OpenAI 官方站点 favicon（OpenAI 结形标）** | `https://openai.com/favicon.ico` | 48x48 | `assets/icons/real/chatgpt.png` |
| clash-verge | 本地安装器静态提取 | 同源 EXE | 256x256 | `assets/icons/real/clash-verge.png` |
| claude | 本地安装器静态提取 | 同源 EXE | 256x256 | `assets/icons/real/claude.png` |
| crossdesk | 本地安装器静态提取 | 同源 EXE | 512x512 | `assets/icons/real/crossdesk.png` |
| deepseek-harness | 本地安装器静态提取 | 同源 EXE | 256x256 | `assets/icons/real/deepseek-harness.png` |
| drivergenius | **系统总裁（sysceo.com）驱动总裁产品页截图**（drivergenius.com 是「驱动精灵」，与本条目无关，已弃用） | `https://www.sysceo.com/Uploads/soft/594de2e96b25e438945.png` | 59x59 | `assets/icons/real/drivergenius.png` |
| folia | 本地安装器静态提取 | 同源 EXE | 256x256 | `assets/icons/real/folia.png` |
| hibit-uninstaller | **未证实**：第三方信息站图标（该站自述 “Informational site about HiBit Uninstaller”，不是厂商站）；厂商站 `www.hibitsoft.ir` 在本机/代理均 TLS 重置、archive.org 返回 429，未取得官方资产 | `https://hibit-uninstaller.com/favicon.ico` | 48x48 | `assets/icons/real/hibit-uninstaller.png` |
| obs-studio | 本地安装器静态提取 | 同源 EXE | 256x256 | `assets/icons/real/obs-studio.png` |
| pycharm | 本地安装器静态提取 | 同源 EXE | 48x48 | `assets/icons/real/pycharm.png` |
| tbtool | 图吧工具箱官网 favicon（官网未提供其它标志） | `https://www.tbtool.cn/favicon.ico` | 48x48 | `assets/icons/real/tbtool.png` |
| vscode | 本地安装器静态提取 | 同源 EXE | 256x256 | `assets/icons/real/vscode.png` |
| watt-toolkit | 本地安装器静态提取 | 同源 EXE | 512x512 | `assets/icons/real/watt-toolkit.png` |
| winstep-nexus | **Winstep 官网 Nexus 产品图**（安装器里只有通用盒子，已弃用） | `https://www.winstep.net/images/logo_96_nexus.png` | 96x96 | `assets/icons/real/winstep-nexus.png` |
| workbuddy | 本地安装器静态提取 | 同源 EXE | 256x256 | `assets/icons/real/workbuddy.png` |
| yunx | 本地安装器静态提取 | 同源 EXE | 256x256 | `assets/icons/real/yunx.png` |
| zotero | **Zotero 官网 favicon（红色 Z）**（安装器里是通用 NSIS 盒子/光盘，已弃用） | `https://www.zotero.org/favicon.ico` | 32x32（最近邻放大） | `assets/icons/real/zotero.png` |

机器可读的来源记录：`content/official-icon-sources.json`（5 条官方来源 + 尺寸 + 是否放大）；19 图带名字的联系表：`evidence/icons-contact-sheet.png`。

> 说明：Blender / ChatGPT / 驱动总裁三处曾误用「组织头像 / 安装引导器 / 同名软件」的图形，已换成官方站点资产；驱动总裁改用系统总裁 sysceo.com 的产品图（`drivergenius.com` 属于驱动精灵，不采用）。HiBit 因厂商站不可达、归档站限流，暂用第三方信息站图标并明确标注**未证实**，不冒充官方。tbtool 仅官网 favicon；Winstep 用官网 96px 产品图；驱动总裁/Zotero 的小图做了最近邻放大。

# 使用成熟动画组件重做首页片头，解决大 Logo 模糊

## 目标与选型

用户持续反馈前两版美感、丰富度不足、Logo 放大模糊；要求网上寻找现成动画并规划交给 DSH。采用已核实来源的成熟组件/官方动画示例，组合成约 5 秒品牌片头；不是再给原动画多加光晕。当前项目是 Express + 原生 JS，不为片头整体迁移 React。

首选落地组合：
1. Anime.js SVG createDrawable 官方示例 + Timeline，负责精致描边、交错成形、节奏、统一清理。官方 https://animejs.com/documentation/svg/createdrawable/ 与 https://animejs.com/；许可证 https://github.com/juliangarnier/anime/blob/master/LICENSE.md（MIT，保留许可）。官方可运行示例的 draw 时间线可改为拾用轮廓，不复制示例的 anime 品牌图形。
2. Magic UI Animated Beam 负责曲线光束朝中心汇聚，来源 https://magicui.design/docs/components/animated-beam 。Magic UI Particles 负责少量前后层粒子，来源 https://magicui.design/docs/components/particles 。仓库许可 https://raw.githubusercontent.com/magicuidesign/magicui/main/LICENSE.md 为 MIT，须保留版权。适配为原生 SVG/Canvas，不引入整套 React/Next；实际复制的组件和依赖要逐项核对许可及来源。
3. React Bits Light Rays https://reactbits.dev/backgrounds/light-rays 仅作光束质感候选。https://github.com/DavidHDev/react-bits/blob/main/LICENSE.md 为 MIT + Commons Clause，有组件再分发限制；不得未经核对直接搬进本仓库，不作为本轮默认依赖。

视觉分镜：0–1.2 秒浅冰蓝空间，少量分层粒子与弯曲光束聚向中心；1.2–2.3 秒沿 Logo 轮廓描边，蓝丝带/深蓝折面依次填充，薄荷角点亮；2.3–4 秒完整 Logo 锐利正面定格，背景有轻微流动，最多一束受控扫光；4–5 秒柔和收束并缩入导航。始终白底青蓝深蓝薄荷配色，只显示图形和跳过按钮，无声音、假进度、标题、随机文字、满屏蜘蛛网或闪白。

## 验收条目

- [ ] R1 从上述官方来源实际取得和复用至少一个可运行的成熟动画示例/组件，而非仅声称“参考”。优先 Anime.js SVG 描边 + Magic UI Beam/Particles 组合；记录原始 URL、实际版本/commit、许可、改编文件和具体复用部分。运行依赖打包在本地，遵守现有 CSP。
      验证：`UI-SOURCES.md`、`THIRD_PARTY_NOTICES.md` 和 vendor 目录/依赖锁文件相互对应；开场实际使用记录的组件。无未知许可模板、远程执行脚本、未授权付费素材或站外跟踪请求。
- [ ] R2 先诊断模糊而非臆测：针对当前 SVG 各做有/无祖先 perspective/rotate/scale 与 SVG filter 的截图对照，记录真实浏览器 DPR 与 display 尺寸。清晰展示段（至少 1.2 秒）完整 Logo 无 blur/filter、无透视和小尺寸先栅格化再放大；背景光晕、阴影独立图层，不能滤镜覆盖 Logo。本轮保持现有品牌，不随意再改 S 的造型。
      验证：提供 320/390/768/1440 宽、DPR 1 与 2 的定格图和关键轮廓 1:1 像素裁切（原尺寸裁切，不能拿缩略图比较）；清晰度对照、最终 computedStyle 与祖先变换记录；现有线上旧版与新版同尺寸对比。边界无明显糊边、白色光雾或低分辨率放大块。
- [ ] R3 按分镜完成 4.5–5.5 秒动画，包含清楚可见的分层粒子、路径流光、轮廓描画、填色、完整 Logo 定格、收束六个视觉阶段，衔接连续。Logo 是视觉中心，背景层次丰富但不能干扰识别。完整图形至少清晰停留 1.2 秒。
      验证：真实浏览器自然播放录屏或连续时间帧，附 0.5/1.6/2.6/3.6/4.5/5.5 秒高分辨率截图；不可只交静态 SVG 与“动画正常”的文字。无需渲染视频，若需转码等重活遵循 AGENTS 远程算力规定。
- [ ] R4 保留向下滚轮/手机上滑/键盘/按钮 300ms 内跳过并允许正常滚动、session 一次、hash/恢复位置/reduced-motion 直接进入、JS 失败不挡首页。所有时间线和粒子 RAF 结束/跳过时停止，页面隐藏不空转；N95 上粒子数量受控（桌面不超过80、手机不超过30）并支持静态降级。
      验证：浏览器实际操作、记录时长/滚动位置/结束后活动动画数量、无 CSP/JS 错误；新版本会话键让旧访客首次看到新版本。不要用无意义的大量循环自测拖长交付。
- [ ] R5 导航落位按真实位置和相同 SVG 边界计算，偏差 ≤3px，resize 不错位；四宽无横向溢出，手机 safe-area 下跳过按钮可点击。提供本地预览 URL 与明确的复播办法（无痕窗口或在控制台仅删除动画会话键，不清理其他登录数据）。
      验证：各尺寸截图、落位测量、滚动/按钮/键盘/触摸检查，正文资源正常读取并可访问。
- [ ] R6 `npm test` 与 `git diff --check` 通过，附真实输出；将证据保存在 `evidence/home-intro-library/`。报告 R1–R7 验收表和文件行号。保护运维文档等此前未提交工作。
      验证：命令退出码、图像证据与文件清单可复核，不能仅复用旧版断言输出充当本轮证据。
- [ ] R7 延续用户已经授权的本地/阿里云同步：本地视觉与功能通过后，只提交推送本次文件，确认远端 SHA；备份应用与生产库一致性快照并校验，从同一 SHA 导出干净部署包，不包含未提交文档、数据、私有资产和临时文件。线上核对版本/关键文件哈希、自然播放/跳过、health200、匿名后台401及资源数量未变，报告公开链接、SHA 与备份证据。
      验证：本地与线上匹配的提交及哈希，生产截图与功能结果；更新静态资源参数确保缓存生效；不执行资源导入，不改管理员、数据库内容、DNS、SSH；失败只回滚代码不覆盖生产库。

文件范围：public/index.html、public/assets/home-intro.{js,css}、public/assets/vendor/（如需要）、package*.json（如需要）、UI-SOURCES.md、THIRD_PARTY_NOTICES.md，以及必要的引用版本号。保留现有品牌 SVG 源，修复只涉及渲染方式除非有明确几何错误。

交给 DeepSeek Harness 去做。规格文件：resource-hub/tasks/home-intro-library/SPEC.md。

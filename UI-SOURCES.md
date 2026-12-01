# UI 来源说明

首页开场动画已按 `tasks/remove-home-intro/SPEC.md` 完整删除：首页打开直接显示正文，不再有遮罩、动画、跳过按钮或相关脚本/样式。

- 当前运行时不包含任何片头动画库或组件。
- 品牌资源 `public/assets/logo.svg`、`logo-mono.svg`、`favicon.svg` 保持原样，未做任何重绘或改色。
- 此前评估或引入的 Anime.js、Magic UI、React Bits 均已随片头一起移除，不再运行或分发。

无第三方运行时依赖。
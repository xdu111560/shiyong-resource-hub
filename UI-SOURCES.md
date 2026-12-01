# UI 来源说明（首页 2 秒落标片头）

本轮按用户指定改为最小实现：**不使用任何第三方动画库或组件**。

- 动效仅由 `public/assets/home-intro.css` 的关键帧（下落、压缩、单次回弹、淡出）与 `public/assets/home-intro.js` 的跳过/会话控制组成。
- Logo 直接引用既有资产 `public/assets/logo.svg`，未重绘、未改色、未改比例、未加滤镜；导航与 favicon 引用保持不变。
- 上一版引入的 Anime.js、Magic UI Animated Beam/Particles 已随本轮清理，运行引用与 vendor 文件均已移除；React Bits 仅历史评估，从未引入。

无第三方运行时依赖，因此本轮无需新的第三方许可声明。
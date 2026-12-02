# 首页追加Uiverse星空背景（Codex亲自完成）

用户要求由Codex把附件amir_6539/red-duck-82作为首页背景；最新约束：不要替换原来的。保留立方网格DOM/React入口/互动及现有所有功能，在其下层追加原组件三层星空。DSH不参与实现或发布。

- [ ] B1 使用附件真实CSS星点数据与原50/100/150秒上移动画、2000px无缝拼接和原深色radial渐变，三层1/2/3px星点；选择器/动画全部命名空间化，顶部原样保留来源与MIT版权。不能以随机星点/Canvas近似冒充；不应用源码未使用的#title样式影响首页文字。
      验证：原始box-shadow坐标/尺寸/速度与落地CSS逐层机器核对，署名/许可保留，时序截图或transform变化。
- [ ] B2 新星空为首页装饰底层，aria-hidden/pointer-events:none/contain与视口裁切，不挡原立方网格、导航、搜索、分享、资源与留言。原data-cubes-grid和island.js保留，背景不相互覆盖成黑/白方块；首页文字/标题和透明区域配色适配深色，原白色控件/卡片/身份弹窗仍清晰，不修改Logo字节。只首页加载星空CSS/JS，其他页面背景保持原样。
      验证：真实浏览器同时见星空和原立方网格，网络/DOM保留；1440/1920/390/320无横向溢出，读取标题及控件颜色/搜索可用，首页外无星空资源请求。
- [ ] B3 纯CSS动画不增加依赖/RAF轮询；页面隐藏和欢迎层展示时暂停，关闭恢复；reduced-motion静态。提供简洁“暂停星空/播放星空”按钮并保存非敏感本地偏好，键盘/触屏可用；无JS时星空可显示且不留无效按钮。无新开场/遮罩/会话/服务器写请求。
      验证：真实暂停/恢复transform、动态偏好变化、visibility/welcome暂停、无JS展示，输入搜索与复制分享仍有效，身份入口及原红星/关闭按钮/欢迎预览不变。
- [ ] B4 Codex完成必要浏览器与npm test、git diff --check，证据evidence/home-star-background含B1–B5行号/源码对比/截图/命令退出码。只提交自身变更，保留用户README旧修改、docs/local-online-operations.md、tasks/local-online-maintenance-guide，不改生产数据/管理员/资源清单。
      验证：真实项目测试完整exit0，非镜像单测，browser记录/数据零写/工作区状态。
- [ ] B5 提交推送精确SHA后，Codex使用既有合法SSH受控部署脚本备份DB/所有图标头像/应用并发布；线上原网格与星空同版文件hash正确、health200/admin401、实时基线数量不变，生产不创建测试身份/留言。更新来源表/第三方版权，不清掉仍分发的Aceternity组件许可。
      验证：部署日志、备份、SHA/hash、线上公开浏览器截图，文档证据提交与运行时SHA区分。

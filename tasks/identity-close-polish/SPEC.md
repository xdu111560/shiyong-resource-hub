# 身份弹窗关闭按钮（Codex亲自实现）

用户明确要求由Codex完成，不交DSH。仅完善身份弹窗原生关闭按钮外观，保留行为与布局。

- [ ] X1 `.identity-modal .modal-close`为浅底圆形细边按钮，居中细线叉号，无原生灰方框；桌面40px，粗指针44px，hover/active/focus-visible完整，不引入晃动。
      验证：浏览器创建/恢复身份弹窗截图与计算尺寸，键盘焦点清晰。
- [ ] X2 关闭仍为原button/type=button/aria-label=关闭/原onclick，鼠标、触摸、Enter和Escape有效，不提交、不创建身份；不影响取消按钮/欢迎skip或后台。
      验证：真实浏览器操作与API写请求计数0。
- [ ] X3 390/320布局无横向溢出，粗指针44px，reduced-motion无多余动画；仅scoped CSS，不修改visitor.js或DSH预览实现。
      验证：手机真实触摸关闭，其他弹窗关闭样式不受选择器影响。
- [ ] X4 Codex完成必要浏览器/样式检查，按具体文件提交推送，保留DSH并行改动和用户README/旧文档；不让DSH代写此功能。
      验证：自身提交diff仅目标CSS与本规格/必要测试证据，diffcheck正常。
- [ ] X5 待DSH后台预览发布完成释放部署后，由Codex使用现有受控脚本与精确提交备份部署，核对线上CSS/health200/admin401，数量不变，无生产测试身份。
      验证：发布日志与CSS哈希对应提交，后台预览与关闭按钮并存。

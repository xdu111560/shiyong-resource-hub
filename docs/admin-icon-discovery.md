# 后台抓取官网图标（第一期）

在「资源 → 新建资源 / 编辑 → 资源图标」点击「抓取官网图标」。网站使用「网址」，软件使用「官网地址」。填写地址后即可抓取，不必先保存资源。

最多显示三个候选，标注真实尺寸、来源域名、推荐及清晰度较低提示。选择一个，在浅色与深色区域查看效果，最后点击表单底部「保存」。抓取、预览、关闭和取消均不会修改已保存的图标。

抓取失败时继续使用「选择图片」上传 PNG、JPEG 或 WebP。GitHub 仓库地址不会自动取 GitHub 标志或作者头像；填写项目官网或手动上传。图标位于独立 CDN 域名、网站拒绝自动访问、只有 SVG 或不支持的 ICO 编码时，也需手动上传。此功能不验证商标授权，候选应由管理员确认。

## 抓取规则

- 读取网页的 `link rel=icon`、Apple Touch Icon、同源 Web App Manifest 和 `/favicon.ico`，不使用分享封面
- 相对地址遵循同源 `base` 或 manifest 的目录；按真实尺寸排序，最多尝试六个不同地址，最多保留三个不同图片
- 支持 PNG、JPEG、WebP；ICO 仅解码内嵌 PNG 和未压缩 24/32 位 DIB，拒绝其他图像与动画
- 网页 256 KiB、manifest 64 KiB、单图 2 MiB；网络预算 20 秒，单请求最多 5 秒、DNS 最多 4 秒；压缩前后分别计量
- 全局最多两个抓取任务，每个管理员每分钟最多五次

## 安全与数据

接口沿用管理员会话、同源和 CSRF 校验。仅支持 HTTP/HTTPS 默认端口；拒绝内网、环回、保留 IPv4、云元数据、IPv6、带凭证 URL 与 HTTPS 降级。每次跳转重新检查域名和地址；解析结果固定到实际连接，混合公网/内网解析也会被拒绝。不向官网转发登录 Cookie、Authorization 或 Referer。

候选在原有私有临时图标目录中重新编码成 WebP，通过本站的已登录接口预览。新候选仅能由创建它的管理员查看、丢弃和绑定。关闭窗口、取消、更换官网地址或过期时清理；保存失败保留原图。中断的浏览器请求会取消服务器抓取，页面代次校验防止旧请求污染新弹窗。浏览器或网络突然中断而未成功清理的候选沿用临时区 24 小时回收规则。

数据库版本从 13 增至 14，只向 `resource_icons` 添加来源图片 URL、来源页面 URL 和抓取时间；原有哈希继续记录保存后图片的 SHA-256。管理员详情和修改记录可以追溯来源，公开资源接口不新增内部来源字段。手动上传、恢复历史图标或导入旧格式图标包时清空旧的抓取来源，避免误标。第一期图标包导出仍用既有 format=2，不携带新增来源字段。

## 验证与发布

```powershell
npm test
node tests/icon-discovery-test.js --browser
```

测试使用独立数据库、模拟公网 HTTP 传输和临时浏览器，不修改生产账户或资源。浏览器验收涵盖 1440/768/390/320 宽度、键盘选择、手动上传、修改官网地址、关闭后重新打开的异步隔离。

验收规格：`tasks/admin-icon-discovery/SPEC.md`。本地截图及运行日志：`evidence/admin-icon-discovery/local/`；发布日志和线上只读核对：`evidence/admin-icon-discovery/deploy/`。发布脚本先备份生产数据库及图标，使用数据库副本演练添加列，再部署已推送的准确提交，不用本地数据库替换生产库。

安全设计依据：[OWASP SSRF Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)；ICO 格式依据：[Microsoft Icons](https://learn.microsoft.com/en-us/previous-versions/ms997538(v=msdn.10))；HTML 解析使用 [htmlparser2](https://github.com/fb55/htmlparser2)。

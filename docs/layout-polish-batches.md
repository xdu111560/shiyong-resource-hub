# 三批布局改进与官方图标维护

第一批收紧精选卡及手机首屏，投稿页手机先填写，并按资源的平台入口动态计算统计。第二批统一现有控件和卡片信息，统计明细折叠；深色模式文字对比度和完整用途说明已返工验收。第三批由Codex接手，完善详情入口、八个真实图标、分页焦点和错误恢复。

## 官方图标

仓库只保存 `content/official-icons.json` 的第一方来源与资源精确网址，不提交品牌图像字节。命令：

```text
node scripts/import-official-icons.js --prepare
node scripts/import-official-icons.js --dry-run
node scripts/import-official-icons.js --apply
```

prepare只从同一第一方域名HTTPS地址获取单帧图片，至少64px、最大2MB，并重编码剥离元数据。生成私有的 `var/official-icons/` format2资产包；Windows默认使用本机Clash，服务器默认直连，可通过ICON_PROXY覆盖。不跟随未审查的跨域跳转。

遇到临时下载限制时，只允许复用带URL、SHA-256和核验时间的私有缓存；缓存损坏会拒绝，不会用第三方图或绘制占位图冒充真实图标。sources.json记录实际来源、哈希及缓存核验时间。Windows的吊销分发点临时不可达使用curl的ssl-revoke-best-effort，仍校验证书与主机名，不使用insecure。

dry-run/apply复用既有scripts/icon-assets.js的稳定键（类型、平台、规范完整网址）、目标库指纹、哈希、事务和审计。apply前做全量数据及资产备份，已有不同图标默认报冲突而不覆盖管理员选图。不能按本地自增ID导入生产。

统一发布先运行npm test、提交推送，部署精确SHA。将已验证的私有包通过SSH单独传到生产的非公开目录，只传manifest.json、sources.json和files/，不要传本地计划。生产重新dry-run生成自己的计划，核对8项稳定键和变化，再apply。导入后核对资源及个人数据计数、逐项公开图标与页面。不能用本地数据库替换生产。

## 错误与键盘

详情的平台主入口与通用项目主页分开。500和网络失败显示重试，不断言条目存在或已下架；真实404显示不存在/下架。目录返回只接受本站网站或软件列表，并白名单保留搜索筛选参数。错误期间隐藏下游留言区，恢复后正常显示。键盘翻页后聚焦结果标题，菜单状态名称与展开状态一致。

本轮仍通过自退出的隔离实例验证本地效果；原4173预览进程需要手动重启，此前自动重启被审批拦截。

实现与验收细项见tasks/layout-polish-batches/SPEC.md、ACCEPTANCE.md和evidence/layout-polish-batches/。

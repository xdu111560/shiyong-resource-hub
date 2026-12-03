# Phira、VoiceStudio、Chrome、Uptodown App Store（Codex 完成）

- [ ] R1 四条软件正确分类、平台及官方入口；Chroma 按用户更正收录 Chrome
      验证：content/additional-apps.json；Phira/Uptodown Android，VoiceStudio/Chrome Windows
- [ ] R2 真实图标、简介、步骤、费用与限制有官方依据，不托管安装包
      验证：详情及图标实际打开；VoiceStudio 区分代码和模型许可，Uptodown 明示第三方商店
- [ ] R3 新批次预检、备份、事务、幂等保护通过；旧批次不受影响
      验证：隔离导入测试、npm test，本地四条可见，无重复与其他表变动
- [ ] R4 提交推送精确SHA部署，生产独立备份导入，公开页与手机检查通过
      验证：资源41→45、软件30→34，网站11不变；管理员/用户/投稿/留言不变

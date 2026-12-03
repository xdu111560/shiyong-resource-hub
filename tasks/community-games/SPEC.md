# 魔搭、Hugging Face、GitHub、Steam、Epic、Wand 收录

- [x] R1 三个网站进入网站导航，三个 Windows 客户端进入软件；新增游戏娱乐分类
      验证：清单与公开 API 的类型、名称、分类和官网一致；Wand 为原 WeMod
- [x] R2 简介、步骤、费用及限制有官方来源，只跳官网不上传安装包，使用真实标志
      验证：对照 content/community-games.json；详情和图片实际打开，桌面/手机可读
- [x] R3 预检绑定资源和分类基线、备份、事务导入、幂等、失败清理；不复活已删条目
      验证：tests/official-apps-test.js 的旧批次与新批次、失败回滚、删除保护测试；其他表不变
- [x] R4 npm test、本地检查、GitHub 推送及精确 SHA 部署，生产单独导入并核对
      验证：生产35到41条（11网站/30软件），用户/管理员/投稿/留言不变，页面/图标/发布哈希正确

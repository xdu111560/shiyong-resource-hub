# 拾用网站 GitHub 建仓与首版上传验收规格

- [ ] R1 以 `resource-hub/` 为独立 Git 仓库根目录，保留网站源码、锁文件、测试和部署说明；仓库使用 `main` 分支，工作区外层现有 Git 仓库不作为网站远程仓库。
      验证：在 `resource-hub/` 执行 `git rev-parse --show-toplevel`、`git branch --show-current`、`git ls-files`，并核对 `package.json`、`server/`、`public/`、`tests/`、`deploy/`、`README.md`。
- [ ] R2 首次提交只包含可公开给仓库协作者的源码与文档；数据库、附件、备份、环境密钥、依赖、浏览器缓存、临时文件及含凭据的部署记录不得进入提交历史；检查源码与文档是否有真实令牌、密码、私钥、服务器登录凭据。
      验证：核对 `.gitignore`、`git ls-files`、`git status --ignored --short`；对暂存文件执行敏感信息检索，记录结果。不得输出秘密原文。
- [ ] R3 在已登录的 GitHub 账号 `xdu111560` 下新建私有仓库 `shiyong-resource-hub`，设置本地 `origin` 并推送 `main`。若同名仓库已存在，先核对其内容，避免覆盖。
      验证：`gh repo view xdu111560/shiyong-resource-hub --json url,visibility,defaultBranchRef`；`git remote -v`；`git ls-remote --heads origin main` 与本地 HEAD 相同。
- [ ] R4 运行项目现有测试，并检查首次提交与远端一致、工作树干净；给出后续修改的拉取、提交、推送最短操作说明。
      验证：记录 `npm test`（或项目已有的等效测试命令）退出码、`git status --short`、`git log -1 --oneline`，提供仓库 URL。

交给 DeepSeek Harness 去做。规格文件：`D:\Users\user\Documents\ChatGPT\dsh and codex\resource-hub\SPEC.md`。

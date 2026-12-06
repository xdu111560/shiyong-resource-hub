# 拾用 · 中文资源导航



拾用（SHIYONG）是一个中文资源导航站：按用途寻找实用网站，按平台选择 Android 与 Windows 软件。

它把这个仓库根目录的番茄钟应用看作独立产物，自身是完全独立的 Node.js 服务，代码、数据与测试都放在 `resource-hub/` 内。



- 首页 / 网站 / 软件 / 详情 / 关于 / 管理后台六个页面，服务端渲染壳 + 原生 JS 渐进增强

- Express 4 + `node:sqlite`（Node 内置 SQLite，无 ORM、无原生扩展）

- 真实可用的管理后台：资源增删改查、分类管理、站点设置、改密与登录限速

- 每条软件可带「官网」与「B 站教程」：外链只接受 https 与 bilibili 视频地址，教程显示标题、UP 主、点赞数与核查日期

- 只收录介绍与官方链接，不托管安装包；旧上传/下载接口统一返回 `410`

- 正式资源库出厂为空，不内置任何演示数据

- 项目代码以 MIT 许可开源（见 `LICENSE`）；字体与 Uiverse 组件各自遵循原许可（见 `THIRD_PARTY_NOTICES.md`）



## 快速开始



```powershell

cd resource-hub

npm install                     # 只有 express 一个运行时依赖

node scripts/init-admin.js      # 生成管理员账号与随机强密码（只在终端显示一次）

npm start                       # 默认 http://127.0.0.1:4173

```



交付时正式库处于**未初始化**状态：`data/shiyong.db` 里没有管理员账号，`/admin` 登录会返回

`401 INVALID_CREDENTIALS`。第一次部署请自己执行上面第二条命令，密码只打印在终端里，

不要重定向到文件。



管理员密码不会写进代码或日志文件：`init-admin.js` 只在终端打印一次。

如需指定账号或重置密码：



```powershell

node scripts/init-admin.js --username admin

node scripts/init-admin.js --username admin --reset

node scripts/init-admin.js --help

node scripts/reset-admin.js     # 把正式库恢复成“未初始化管理员”状态（清空账号与会话）

```



密码也可以由环境变量 `SHIYONG_ADMIN_PASSWORD` 提供（适合自动化部署），但仍建议首次登录后在后台「修改密码」里换成自己的密码。



## 环境变量



| 变量 | 默认值 | 说明 |

| --- | --- | --- |

| `PORT` | `4173` | 监听端口 |

| `HOST` | `127.0.0.1` | 监听地址；默认只在本机回环，不对外网开放 |

| `DATA_DIR` | `resource-hub/data` | SQLite 数据库所在目录 |

| `UPLOADS_DIR` | `resource-hub/uploads` | 历史附件目录；安装包上传已下线，不再写入 |

| `MAX_UPLOAD_MB` | `200` | 历史安装包上限，仅保留兼容旧配置 |

| `MAX_JSON_KB` | `256` | 接口 JSON 请求体上限 |

| `SESSION_TTL_MINUTES` | `720` | 管理会话有效期（分钟） |

| `SUBMISSION_DIR` | `data/private-submissions` | 待审核投稿附件的私有目录（不对外提供静态访问） |

| `SUBMIT_MAX_MB` | `50` | 单次投稿附件上限（MiB） |

| `SUBMIT_QUOTA_MB` | `1024` | 待审核附件总配额（MiB），超出返回 `413` |

| `SUBMIT_RATE_MAX` | `5` | 同一 IP 每窗口最多投稿次数，超出返回 `429` |

| `SUBMIT_RATE_WINDOW_MINUTES` | `60` | 投稿限速窗口（分钟） |

| `SUBMIT_CONCURRENCY` | `2` | 同时进行的投稿上传数上限 |

| `SUBMIT_MAX_FIELDS` | `30` | 单次投稿允许的表单字段数（超出返回 400 TOO_MANY_FIELDS） |

| `SUBMIT_MAX_PARTS` | `40` | 单次 multipart 的分段上限（超出返回 400 TOO_MANY_PARTS） |

| `COOKIE_SECURE` | 关闭 | 部署在 HTTPS 反向代理后面时设为 `1` |

| `TRUST_PROXY` | 关闭 | 位于反向代理后面且需要按真实 IP 限速时设为 `1` |

| `LOG_REQUESTS` | 开启 | 设为 `0` 关闭访问日志 |



参考 `.env.example`，本项目不自动读取 `.env`，请用运行环境或启动命令注入。



## 目录结构



```

resource-hub/

  server/            后端：app.js 组装、config 配置、db 建表、security 口令与会话、

                     validate 输入校验、files 上传落盘、resources 查询组装、routes/*

  public/            静态页面与脚本（index/websites/software/resource/about/admin/404）

    assets/          app.css、site.js（导航/逐字揭示/首页光晕）、home/list/detail/admin.js、logo 与 favicon

  scripts/           init-admin.js 初始化管理员、reset-admin.js 恢复未初始化、visual-check.js 多视口自检、

                     submission-check.js 投稿验收、import-local-installers.js 本地安装包导入

  tests/             run-tests.js 隔离库端到端测试

  evidence/          测试与视觉自检的输出、截图

  data/              SQLite 数据库（git 忽略）

  uploads/           安装包文件（git 忽略）

  content/           导入资料：源清单、研究结果、导入映射与导入报告

  backups/           每次 --apply 前的数据库与上传目录清单（git 忽略）

```



## 个人投稿与审核



任何访客都可以在 `/submit` 投递网站或软件的**官方下载页**，不需要注册：



1. 访客填写条目信息：网站填 `http(s)` 地址；软件填官方下载地址、平台与版本，勾选授权后提交，

   只拿到一个回执编号，投稿内容不会出现在任何公开页面。

2. 本站不再接收任何安装包：投稿入口没有文件控件，任何 multipart 请求在解析前就被 `410 UPLOAD_RETIRED` 拒绝，

   也不会写临时文件。

3. 管理员在后台「投稿审核」里查看队列（按状态筛选、分页），可补充内容，然后批准发布或填写理由拒绝。

4. 批准会在事务里创建**一个** `published` 资源并记录 `resource_id`：网站进入「网站导航」，

   软件进入 Android / Windows，并按投稿里的官方地址生成「访问官网」入口。

5. 已批准的投稿不能删除；已拒绝的投稿可以删除记录，不影响已发布条目。



投稿接口的防护：专用 `submit_token` 双提交 Cookie、同源 `Origin`/`Referer` 校验、

每 IP 5 次/小时限速（`Retry-After`）、honeypot 字段、纯文本存储、

投稿不能写入 `status`、`featured`、`fileId`、`resourceId`、`reviewer` 等管理字段，

也没有任何公开的投稿查询接口。



## 官方链接目录（O1–O8）



迁移后的自查命令：



```powershell

node scripts/audit-official-migration.js   # 只读：包残留盘点 + 元数据前后对照 + integrity_check

node tmp/verify-official-links.js           # 官方链接可达性复核（会重写 content/official-links.json）

```



19 款软件图标使用站内自制的抽象 SVG（不含任何厂商商标），生成方式与授权说明见 `ASSETS.md`。

若部署方自备了真实产品图标（再分发许可需自行确认），可通过仓库外的私有图标包覆盖显示，做法见下文「私有真实图标包」。



本站现在只做「介绍 + 官方下载入口」，不再托管或转存安装包：



- `uploads/` 已清空，`files` 表为 0，旧接口全部下线：

  `GET /api/downloads/:id` → `410 DOWNLOAD_RETIRED`，`/uploads/*` → `404`，

  `/api/admin/files`（GET/POST/DELETE）→ `410 UPLOAD_RETIRED`。

- 19 条软件条目的 `file_id` 全部置空，公开 JSON 不再包含 `file` / `downloadUrl`；

  软件条目必须填写 `officialUrl`，否则创建/发布返回 `400`。

- 19 款官方入口核对结果记录在 `content/official-links.json`：17 款可达、2 款受限

  （Blender 官网 Cloudflare 挑战、HiBit 官网连接被关闭），受限条目标注「访问受限」，不伪造直链。

- 资源图标为站内自制的抽象 SVG，不使用第三方产品标志（见 `ASSETS.md` 的说明）。



## 已下线的本地导入流程



O1–O8 之前，19 个安装包曾被复制进 `uploads/` 并由本站分发。现在这些副本已全部删除

（19 个文件 / 3 568 728 395 字节，见 `evidence/purge-and-links.log`），

`scripts/import-local-installers.js` 仅作为历史工具保留，不再参与线上业务；

原始安装器一直留在本地安装包目录（不在仓库内），未做任何改动。



## 八站收录（网站导航的 8 条在册站点，另含已下线记录）



```powershell

node scripts/import-websites.js --dry-run   # 只校验：URL 规范化、分类、字段长度、与库里已有条目比对

node scripts/import-websites.js --apply     # 备份后新增/同步在册站点，并按 removed[] 精确清理已下线记录

```



- 资料在 `content/websites.json`（名称、40–90 字简介、2–3 步使用说明、分类、标签、核对状态）；

  研究记录在 `evidence/website-research.json`（每个站点的访问方式、状态码、标题、失败原因）；

- 幂等键是**规范化后的完整 URL**（协议与主机小写，路径与查询参数原样保留）；

- 只处理在册的 8 条与 `removed[]`：已存在就只同步字段，不会重名新建，也不会碰 Windows/Android 软件、管理员与投稿；

- `--apply` 前把数据库备份到 `backups/<时间戳>-websites/`；

- `removed[]` 中每个 URL 只删除**类型为 website 且规范化 URL 完全相等**的一条记录，先记录 ID，再核对类型与 URL 后才删；

- `wymp3.com` 因内容无法核实、详情页抓取结果与实际不符，已于 2026-11-30 从收录源删除并记入 `removed[]`；

  导入脚本会拒绝它再次出现在 `sites[]`，并在 `--apply` 时清掉数据库中的同 URL 旧记录；

- `pixabay.com/videos` 与 `skillsmp.com/zh/community` 的主页面内容由浏览器工具读取第一方文本核对

  （标题、关键词搜索、Content License、Skill 实践分享与项目链接等）；本机命令行与无头浏览器遇到 Cloudflare 挑战，

  作为**方法级限制**记录在 `evidence/website-research.json`，不据此推断页面功能缺失；

- `excalidraw.com` 与 `app.diagrams.net` 的简介和步骤按官方说明撰写（`plus.excalidraw.com/how-to-start`、

  `www.drawio.com/docs/manual/new-diagram`）：两站都免费、打开网页即可用，Excalidraw+ 才是付费云工作区，

  没有把收费能力写成免费；核对记录同样写入 `evidence/website-research.json`。



## 界面交互与第三方素材



公开界面的交互全部用原生 CSS/JS 本地实现，运行时没有加载 React、Three 或任何远程脚本：



| 组件 | 落地位置 | 说明 |

| --- | --- | --- |

| 资源卡光标高光（本站自写） | `.grid-res .res` 的 `.spot-light` / `.spot-edge` | 低强度青蓝高光跟随指针，透明度交给 CSS transition |

| 首页分类入口倾斜（本站自写） | 首页 `.hero-cats .cat` | ≤3° 倾斜、抬升 4px；列表卡片不旋转 |

| 首页标题逐字入场（本站自写） | 首页 `#stmt`、`#split-h2` | 按滚动进度逐字绘制一次，减少动效时直接显示 |

| 页头工作台指针光（本站自写） | 软件页/网站页 `.stage-lab` | 指针位置写入 CSS 坐标，由 `radial-gradient` 呈现局部光；无 hover 或低动效时保持静态 |

| Uiverse 描边按钮 | `.btn.ghost` / `.btn-line` | 悬停横向扫光，不破坏焦点轮廓 |

| Uiverse 立方加载器 + 浮动标签输入框 | `#list-status`、投稿状态行、`.search-float` | 真实慢请求（>260ms）才出现加载器；搜索框标签聚焦上移 |

| Uiverse Cards / Patterns（视觉原则参考） | `.scene-row` 悬停/按压、`.statement` 网格纸、`.split` 点阵 | 真实资源行才使用悬停材质；不使用伪数据或装饰卡堆叠 |



- 指针动效只在 `hover: hover` 且 `pointer: fine` 时绑定；触屏、无悬停、`prefers-reduced-motion` 自动降级；

- 指针不动就不做计算，页面隐藏时清除活动状态；

- 许可与作者：`THIRD_PARTY_NOTICES.md`（Uiverse 三份为 MIT，字体为 SIL OFL 1.1），

  每个组件的源 URL、作者、许可、选择器与改动说明见 `UI-SOURCES.md`。

  页头工作台与指针光没有引入第三方代码，构图参考的是本站既有页面的纵深与网格语言，不需要额外署名。



## 视觉丰富度（主题插图 / 资源图标 / 科技感控件）



公开界面这一轮不再是「同一个线框换颜色」，而是两个 DOM 工作台页头 + 两张主题插图、首页两幕编辑设计 + 每个资源自己的图标 + 一套统一的控件语言：



| 位置 | 视觉处理 |

| --- | --- |

| 网站导航页头 | 青蓝渐变工作台：浏览器窗口 + 分类页签 + 8 条在册站点真实直链，细线网格与跟随指针的局部光 |

| 软件下载页头 | 深夜蓝工作台：ANDROID 5 款半透明背板 + WINDOWS 19 款前景条目（真实版本与官网域名），整段页头自带深蓝底 |

| 投稿页头 | 薄荷色上传通道：同心圆托盘、飞行文稿、三步流程条、回执卡（`ill-submit.svg`） |

| 关于页头 | 暖砂编辑台：散落来源卡 → 整理托盘 → 装订成册的发布页（`ill-about.svg`，桌面端右侧跟随滚动） |

| 首页声明幕 | 浅纸色网格：短句标题 + 阅读顺序卡，只讲「介绍与官方链接」，CTA 到真实最新收录 |

| 首页索引幕 | 深蓝索引：右侧三条真实资源行（名称/图标/类别/平台/版本/官网域名），数据来自 `/api/resources`，点击进详情；空库与读取失败都有完整状态 |

| 资源卡 | 每张卡左侧 56px 图标舱，按资源加载本地图标（40 个原创 SVG，含分类兜底），坏图自动回落 `fallback.svg` |

| 检索区 | `.console-filter` 检索控制台：标题点、提示行、内高光与选中态，搜索/分类/平台/排序收在同一个面板里 |

| 详情页 | 图标 + 类型徽标的标题区，显示平台、版本与官方入口；本站不托管安装包，也不提供本地下载按钮 |

| 投稿表单 | 资源信息表单（名称、链接、平台、版本与说明），提交后进入审核 |



这些资产全部本地自托管：插图与图标合计约 90 KB，另有首页标题用的猫啃珠圆体子集（3.1 KB，仅 13 个字符，

SIL OFL 1.1，失败时回退系统中文字体栈）；无外部字体、无 React/Three/WebGL、无远程运行时。

许可、来源、体积与降级说明见 `ASSETS.md`，逐组件改编说明见 `UI-SOURCES.md` 与 `THIRD_PARTY_NOTICES.md`。



> 管理与审核入口不再出现在任何公开页面（导航、手机菜单、页脚、404 都没有）。`/admin` 仍然可用，

> 但只能直接输入地址访问，且所有 `/api/admin/*` 接口依旧要求服务端会话与 CSRF。



## 测试



```powershell

cd resource-hub

npm test                          # 依次跑 R/I/O 与安全回归 72 条 + 投稿审核 28 条 + 收录源删除 7 条（合计 107 条断言）

node tests/run-tests.js          # 原 R1–R18 回归改为链接目录语义（隔离库，72 条断言）

node tests/submission-tests.js   # 投稿与审核（隔离库 + 独立端口，覆盖限速/迁移/链接投稿/旧端点 410）

node tests/website-source-test.js # wymp3.com 下线 + 两条新站点：源清单、图标映射、字段与 URL、精确删除与幂等（7 条断言）

npm run check:f1-f3               # F1–F3 只读验收：7 页 × 390/320 页脚声明与邮箱、4 个密码框眼睛的鼠标/键盘/复位/不提交

                                  # 需先 npm run dev（默认检查 127.0.0.1:4173），自启无头 Chrome/Edge，不写库

npm run check:home                # D1–D7 首页两幕验收：真实 API 对账、空状态、hover/press/键盘、

                                  # 字体与 OFL、五档 320–1440 截图与溢出，输出 evidence/home-redesign/

npm run check:copy                # T1–T5 公开文案验收：七页定稿文案/SEO/导航/页脚、站点设置与投稿字段，

                                  # 输出 1440 与真实 390 截图到 evidence/copy-2026-11-29/

node scripts/submission-check.js  # 真浏览器投稿验收，自建隔离实例并截图到 evidence/

node scripts/visual-check.js --base http://127.0.0.1:4173 --detail-check

node scripts/visual-richness-check.js             # W 任务视觉验收：自建隔离实例 + 无头浏览器，检查主题插图、图标舱、控制台、下载面板、拖放区、五宽度与资产体积

node scripts/visual-richness-check.js --base http://127.0.0.1:4173

                                  # 只读验收正在运行的实例（不写库、不起新实例），截图存 evidence/w-formal-*.png

node scripts/interaction-check.js # 科技立体界面验收：自建隔离实例 + 无头浏览器，覆盖指针光照、分类倾斜 ≤3°、键盘焦点、慢请求加载器、减少动效、粗指针（触屏）、五个宽度不溢出

                                 # 公开页多视口 / 三幕截图 / reduced-motion / 键盘可达性 / 详情页 1440·390·320

node scripts/visual-check.js --base http://127.0.0.1:4199 `

  --admin-user <账号> --admin-pass <密码> --log-name visual-check-admin.log `

  --settings-check --crud-check --list-check

                                 # 追加：后台手机视口、真实键盘登录、真实上传、

                                 # 资源 CRUD、设置前台生效、分页与请求竞态

```



`run-tests.js` 会自己挑一个空闲端口、在 `tests/.tmp/` 下建一套全新的 data 与 uploads、

把上传上限调成 1 MiB，然后跑完整个流程（含重启持久化），不会读写正式库。

`submission-tests.js` 同样自建隔离目录（`tests/.tmp-sub/`），单独验证限速、配额、并发与

添加式迁移，需要 `node:sqlite`；`submission-check.js` 会再起一个隔离实例和一台无头浏览器，

用真实表单投稿、真实键盘登录后台、批准/拒绝，并把截图写进 `evidence/submit-*.png`。

`visual-check.js` 用本机已安装的 Chrome/Edge 无头模式打开正在运行的站点，在

1440 / 1024 / 768 / 390 / 320 五个宽度下逐个页面断言「无横向溢出」，并把截图写进 `evidence/`；

带 `--admin-*` 时会额外登录后台做手机视口与键盘操作，这些流程会写入目标实例，

因此**只对隔离实例使用**（正式库保持未初始化、0 条资源）。



整卡点击（C1–C5）单独验收：



```bash

node scripts/card-navigation-check.js                              # 隔离实例

node scripts/card-navigation-check.js --base http://127.0.0.1:4173  # 正式实例只读

```





## 许可



- 项目代码：MIT，全文见 [`LICENSE`](LICENSE)。

- 字体「猫啃珠圆体」子集：SIL Open Font License 1.1，许可见

  `public/assets/fonts/OFL-MaokenZhuyuanTi.txt`。

- Uiverse 三个交互组件：MIT，版权与来源见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。

- 图标与插画：本项目自制，随代码按 MIT 发布；不含第三方产品标志。

- 收录的第三方网站：名称、链接与介绍文字由各站方保留权利，本站仅作导航与介绍。



再分发时请保留上述许可与署名；若要换用其它开源许可，需要同时更新 `LICENSE` 与本节。



## 版本管理（GitHub）



源码仓库（私有）：`https://github.com/xdu111560/shiyong-resource-hub`，默认分支 `main`。



日常改动的最短流程：



```bash

git pull --rebase          # 先同步远端

git add -A

git commit -m "说明这次改了什么"

git push                   # 推送到 origin/main

```



`.gitignore` 已排除数据库（`data/`）、上传附件（`uploads/`）、备份（`backups/`）、

测试临时产物与浏览器缓存（`tests/.tmp*/`、`tmp/`、`evidence/`、`.playwright-cli/`）、依赖

（`node_modules/`）和本地环境文件（`.env*`，仅保留 `.env.example`），这些内容不要强行加入提交。

提交前可先 `git status --short` 确认改动范围，再 `npm test` 确认 107 条断言仍通过；

需要复查是否误带秘密时运行 `npm run check:secrets`（全历史 Gitleaks 扫描，规则见 `.gitleaks.toml`）。



> 验收截图、部署日志与本地扫描报告只保存在运维侧私有归档，不随本仓库分发；

> 公开仓库只保留可复现的测试与文档。



## 生产部署（通用示例）



下面是单机部署的通用做法，具体域名、主机、目录、服务名请替换成自己的值。本站不附带任何线上环境信息。



- 主机：任意 Linux；Node 22 及以上（`node:sqlite` 需要 22.5+）

- 应用目录：`/srv/<app>`；运行用户：`<app-user>`

- systemd 单元：`<app>.service`；仅监听 `127.0.0.1:4173`

- 持久化：`/var/lib/<app>/data`（SQLite）与 `/var/lib/<app>/uploads`

- 环境文件：`/etc/<app>.env`（`chmod 600`、`chown root:root`），字段见 `.env.example`

- 反向代理：Nginx/Caddy 终止 TLS，反代时覆盖 `X-Forwarded-For`，并设置 `trustProxy` 只信任自己的代理

- 证书：由反向代理或 certbot 管理，与仓库无关



完整的 SSH 通道、备份、部署、私有图标与回滚步骤见 [`docs/deploy-aliyun.md`](docs/deploy-aliyun.md)。



更新应用（在仓库根目录执行）：



```bash

rsync -az --delete public server scripts package.json package-lock.json \

  <ssh-host>:/srv/<app>/

ssh <ssh-host> 'cd /srv/<app> && npm ci --omit=dev && systemctl restart <app> && systemctl is-active <app>'

curl -fsS http://127.0.0.1:4173/ >/dev/null

```



部署前先留应用回滚包：



```bash

ssh <ssh-host> 'tar czf /var/backups/<app>/app-$(date +%Y%m%d-%H%M%S).tgz -C /srv <app>'

```



回滚：停服务，解压上一个 `app-*.tgz` 覆盖应用目录，`npm ci --omit=dev`，重启并做健康检查。

数据库不要用应用回滚包覆盖；数据库回滚使用下一节的每日备份。



### 私有真实图标包（不随仓库分发）



真实产品图标的再分发许可无法确认，所以仓库里只有自制 SVG；真实图标放在**仓库外的私有目录**，运行时覆盖同名条目：



- 默认目录：`<DATA_DIR>/private-icons`（本地即 `data/private-icons`），可用环境变量 `PRIVATE_ICONS_DIR` 指向别处；

- 目录内容：`icons.json`（`{"schema":1,"icons":{"资源名称":"文件.png"}}`）+ 图标文件（png/webp/jpg/avif）；

- 映射可复现：`node scripts/private-icons.js extract --from-git <旧提交>` 从历史图标清单恢复，或用

  `node scripts/private-icons.js import --from <图标目录> --mapping <映射.json>` 导入现成图标包；

  `status` 查看可用/缺失，`verify` 校验缺失项与图片文件头；

- 服务端行为：`/assets/icons/manifest.json` 由服务端动态合并私有映射，`/assets/icons/real/<文件>` 只服务

  `icons.json` 中登记且确实存在的文件（映射文件自身不可通过 HTTP 读取）；目录未配置、文件缺失或映射非法时，

  自动回退到仓库内 SVG，不会报错或 500；

- 部署安全：私有目录位于 `/var/lib/<app>/data`（或 `PRIVATE_ICONS_DIR` 指向的位置），上面的 `rsync` 只覆盖

  `public/ server/ scripts/`，`--delete` 不会进入 `/var/lib`；`npm ci` 也不会删除它。应用更新后真实图标继续生效。

  迁移服务器时单独 `tar` 拷贝这个目录，不要放进 Git、部署包或公开备份；备份/打包工具不读 `.gitignore`，整目录归档时必须显式排除 `data/private-icons`。



### 管理员账号只能由服务器本机创建



**公开源码不等于公开的后台入口。** 任何人都可以克隆本项目并在自己的机器上部署，但那套部署里的管理员只属于他自己；

本站生产环境的管理员只存在于生产数据库，只能通过**拥有生产服务器 shell 权限**的人执行本机命令创建或重置：



```bash

sudo -u <app-user> env DATA_DIR=/var/lib/<app>/data \

  node /srv/<app>/scripts/init-admin.js --reset --username <name>

```



- `scripts/init-admin.js` 是本地 CLI，参数 `--data-dir` 指定要写入的数据库文件；它**不提供任何 HTTP 路由**，

  也没有被静态服务暴露（Web 只服务 `public/`，`scripts/` 不在其中）。

- 新口令由脚本随机生成并只打印一次，立即存入密码管理器；不要把口令粘贴到聊天、工单或提交进仓库。

- 数据库文件权限、目录权限与备份文件同样要限制为运行用户可读，避免被同机其它账号读取。

- 生产管理员不可通过公开 HTTP 注册、初始化或重置；`/admin` 只是登录页，隐藏它不能替代鉴权。



### 服务器账号与权限检查清单



1. SSH：只允许密钥登录，禁用密码与 root 直登；每个运维人员独立账号，不共享私钥。

2. 文件权限：应用目录属主为运行用户，`/etc/<app>.env` 为 `600 root`，备份目录仅 root 与运行用户可读。

3. 数据库：只允许运行用户与管理员读取；不要放进 Web 根目录，不要提交进仓库。

4. 最小权限：部署账号只需写入应用目录与重启服务，不需要无密码 sudo 全权。

5. 公开仓库不含生产地址、口令、私钥、数据库或备份；部署参数放在服务器环境文件里。



## 数据与备份



- 数据库：`data/shiyong.db`（WAL 模式，另有两个 `-wal` / `-shm` 旁文件），已在 `.gitignore` 中排除

- 本站不托管安装包；旧 `uploads/` 仅保留历史文件，公开下载接口已下线

- 服务器每日定时由 `/usr/local/sbin/<app>-backup` 执行 `VACUUM INTO`、`integrity_check`、gzip，

  保存在 `/var/backups/<app>/`，保留 14 份



恢复演练（在临时文件上验证，不覆盖生产库）：



```bash

gzip -dc /var/backups/<app>/<backup>.db.gz > /tmp/restore.db

node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('/tmp/restore.db');console.log(db.prepare('PRAGMA integrity_check').get());console.log(db.prepare('SELECT COUNT(*) n FROM resources').get())"

```



确认无误后停服务、备份当前库、替换 `/var/lib/<app>/data/shiyong.db`、修正属主、启动服务并检查首页与后台登录。

恢复后建议清理 `sessions` 与 `login_attempts`。



## 安全设计



- 口令：`scrypt`（N=16384, r=8, p=1, keylen=64）+ 每账号随机盐，`timingSafeEqual` 比对；不存明文

- 会话：服务端表存随机 session id，Cookie `HttpOnly` + `SameSite=Strict`，可配置 `Secure`；

  退出、改密都会让旧会话立即失效

- CSRF：双提交 Cookie（`csrf` cookie + `x-csrf-token` 头），所有非 GET 管理接口强制校验

- 登录限速：同一 IP + 用户名连续 5 次失败后封禁 15 分钟，返回 `429` 与 `Retry-After`

- 输入：统一 `normalizeUrl` 只接受 `http/https`，纯文本字段去掉控制字符并按长度校验，SQL 全部参数化

- 输出：公开接口不返回磁盘路径、口令哈希等字段；前端只用 `textContent`/`createElement` 组装 DOM，

  不使用 `innerHTML`，配合严格 CSP（`default-src 'self'`）阻断内联脚本

- 上传/下载：本站已下线安装包托管，旧 `POST /api/admin/files`、`POST /api/submissions`（multipart）

  与 `GET /api/downloads/:id` 统一返回 `410`，入口不再落盘

- 投稿：只接受同源 JSON 与官方链接，需要 `submit_token` Cookie 与 `x-submit-token` 双提交，按 IP 限速；

  服务端不抓取用户提交的 URL



## 已知限制



- 默认只监听 `127.0.0.1`，没有内置 HTTPS、反向代理与进程守护；对外提供服务前需要自己加一层

- 本站不托管安装包，只提供介绍与官方链接；旧上传/下载接口保留为 `410`，不会重新启用

- 搜索是 SQLite `LIKE` 匹配名称/简介/正文/标签，没有分词与相关性排序

- 单实例部署：SQLite + 本地磁盘，未做多副本或多进程共享存储

- 无头浏览器自检依赖本机安装的 Chrome 或 Edge，CI 环境需要自行准备



## 安全策略



漏洞报告渠道、支持范围与仓库安全约束见 [`SECURITY.md`](SECURITY.md)。

持续集成在 `.github/workflows/security.yml`：全历史 Gitleaks 密钥扫描与 allowlist 规则回归、主项目与 `effects/`
的完整构建链（含 Vite/esbuild）审计、以及 `npm test`；工作流只有只读权限，不使用 `pull_request_target`。

分支保护、Secret Scanning、Dependabot 等 GitHub 侧重保护在仓库公开后由维护者配置，

配置结果以 GitHub API/页面为准。
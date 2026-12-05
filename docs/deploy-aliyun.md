# 部署与运维（通用说明）

这份说明对应当前部署形态：单台 Linux 主机 + systemd 服务 + Nginx 反向代理 + 本地 SQLite。
所有主机名、目录、域名均写作占位符，真实值只保存在运维侧，不进仓库。

| 占位符 | 含义 |
| --- | --- |
| `<ssh-host>` | 已在 `~/.ssh/config` 中配置的主机别名（密钥登录，禁用密码） |
| `<app-dir>` | 应用目录，例如 `/srv/<app>` |
| `<data-dir>` | 数据目录，例如 `/var/lib/<app>/data` |
| `<service>` | systemd 服务名 |
| `<domain>` | 对外域名 |

## 部署参数（环境变量）

仓库里不保存任何生产地址、目录或私钥。部署脚本所需的真实值全部由**仓库外**的环境变量传入，
缺参数时脚本会直接报错退出，不会退回任何内置默认值：

| 变量 | 用于 | 说明 |
| --- | --- | --- |
| `SHIYONG_SSH_HOST` | `deploy/deploy-icon-management.ps1`、`deploy/rollback-code.ps1` | `~/.ssh/config` 里的主机别名或 IP |
| `SHIYONG_SSH_USER` | 同上 | 部署账号，默认 `deploy` |
| `SHIYONG_DEPLOY_KEY` | 同上 | 私钥路径，必须位于仓库外（推荐 ssh-agent，避免落盘） |
| `SHIYONG_APP_DIR` | 同上 + `install-maintenance.sh` | 应用目录，例如 `/srv/<app>` |
| `SHIYONG_DATA_DIR` | 同上 | 数据目录，例如 `/var/lib/<app>/data` |
| `SHIYONG_SERVICE` | 同上 | systemd 服务名 |
| `SHIYONG_NODE` | 同上 | 服务器上的 Node 可执行文件绝对路径 |
| `SHIYONG_APP_USER` | 同上 | 运行服务的系统用户 |
| `SHIYONG_BASE_URL` | 部署后冒烟、`scripts/online-*.js` | 对外 https 地址，例如 `https://<domain>` |
| `SHIYONG_DEPLOY_LOG_DIR` | 部署日志 | 默认写到系统临时目录，不写进仓库 |

`deploy/install-maintenance.sh` 另外要求显式传入 `APP_DIR`、`APP_USER`、`NODE_BIN`、`DATA_DIR`、`UPLOADS_DIR`，
可选 `BACKUP_DIR`（默认在数据目录同级的 `backups/snapshots`）。

示例（只写在本地 shell 或 CI Secret 里，不要提交）：

```powershell
$env:SHIYONG_SSH_HOST = '<ssh-host>'
$env:SHIYONG_APP_DIR  = '/srv/<app>'
$env:SHIYONG_DATA_DIR = '/var/lib/<app>/data'
$env:SHIYONG_SERVICE  = '<service>'
$env:SHIYONG_NODE     = '/opt/node22/bin/node'
$env:SHIYONG_APP_USER = '<app-user>'
$env:SHIYONG_BASE_URL = 'https://<domain>'
pwsh -File deploy/deploy-icon-management.ps1 -Sha <sha>
```

## 1. SSH 通道

```bash
ssh -o BatchMode=yes <ssh-host> 'whoami; hostname'
```

- 要求：`BatchMode=yes` 能直接成功，说明密钥已授权且无需交互。
- 首次连接前先核对主机指纹，确认后写入 `known_hosts`；之后用 `StrictHostKeyChecking=yes`。
- 不要开启密码登录，不要放开 `0.0.0.0/0` 的 22 端口，不要在仓库或脚本里保存私钥。
- 部署使用专用非 root 账号（例如 `deploy`）：该账号属于应用用户组、可写应用目录，并只被授予 `systemctl restart/is-active <service>` 的最小 sudo 权限；日常部署命令写成 `ssh -o User=deploy <ssh-host> ...`。
- root 密钥登录默认关闭（`PermitRootLogin no`），日常只用普通账号 + 最小 sudo；确需临时恢复 root 密钥登录时，先确认能从云控制台 VNC 进入，改后执行 `sshd -t` + reload，用完立即改回；应急优先走 VNC。

## 2. 部署前

1. 本地 `npm test` 全绿（72 + 28 + 7 条断言）。
2. 确认要部署的提交已在私有仓库 main 上，工作树干净。
3. 在服务器上备份应用与数据：

```bash
stamp=$(date -u +%Y%m%dT%H%M%S)
mkdir -p /var/backups/<app>/predeploy-$stamp
tar -czf /var/backups/<app>/predeploy-$stamp/app.tar.gz -C <app-dir> .
tar -czf /var/backups/<app>/predeploy-$stamp/data.tar.gz -C <data-dir> .
cp /etc/nginx/conf.d/<app>.conf /var/backups/<app>/predeploy-$stamp/ 2>/dev/null || true
cp /etc/systemd/system/<service>.service /var/backups/<app>/predeploy-$stamp/ 2>/dev/null || true
```

4. 数据库结构有变化时，先在备份库上跑迁移并核对行数，再对生产库执行。

## 3. 上传代码

只覆盖代码与公开静态资源，不动数据目录：

```bash
tar -czf - \
  --exclude=.git --exclude=node_modules --exclude=data --exclude=uploads \
  --exclude=backups --exclude=evidence --exclude=tmp --exclude=.playwright-cli \
  --exclude='tests/.tmp*' \
  . | ssh -o User=deploy <ssh-host> "tar -xzf - -C <app-dir> --no-same-owner"

ssh -o User=deploy <ssh-host> "find <app-dir> -type d -exec chmod 750 {} + && \
  find <app-dir> -type f -exec chmod 640 {} + && \
  sudo -n systemctl restart <service> && sudo -n systemctl is-active <service>"
```

- `data/`、`uploads/`、`backups/` 不在同步范围内；`private-icons` 位于 `<data-dir>` 下，天然不受覆盖。
- 依赖有变化时在服务器执行 `npm ci --omit=dev`（Node 版本见 `package.json` 的 `engines`）。

## 4. 私有真实图标

真实产品图标不随仓库分发，放在 `<data-dir>/private-icons/`：

```
<data-dir>/private-icons/
  icons.json          # {"schema":1,"icons":{"资源名称":"文件.png"}}
  blender.png
  termux.png
  ...
```

- 服务端读取环境变量 `PRIVATE_ICONS_DIR`（默认 `<data-dir>/private-icons`），动态合并进 `/assets/icons/manifest.json`。
- 目录缺失、文件缺失或映射非法时自动回退到仓库内的自制 SVG，不会 500。
- 备份/打包工具不读 `.gitignore`：整目录归档时必须显式排除 `private-icons`，或直接只备份数据库。
- 迁移：`node scripts/private-icons.js status|verify` 检查，`import --from <dir> --mapping <json>` 导入。

## 5. 回滚

```bash
stamp=<predeploy-时间戳>
tar -xzf /var/backups/<app>/predeploy-$stamp/app.tar.gz -C <app-dir>
tar -xzf /var/backups/<app>/predeploy-$stamp/data.tar.gz -C <data-dir>
systemctl restart <service>
```

数据回滚会覆盖部署后新增的投稿，回滚前先另存当前数据库。`systemctl` 一行在部署账号下执行时写成 `sudo -n systemctl restart <service>`。

## 6. 域名与 HTTPS

1. 域名解析前先确认：域名已备案（中国大陆主机对外提供 Web 服务需要 ICP 备案）、A 记录指向本机、没有与现有业务冲突的记录。
   - 备案需要「符合备案条件」的云产品并生成备案服务码：包年包月、剩余时长 3 个月以上、中国大陆节点、有公网 IP 的 ECS/轻量应用服务器。**仅「包年包月」并不足够**：若「服务码管理 → 可备案实例管理」为空，先确认实例是否为活动/学生/试用机、公网带宽是否按固定带宽计费，并在备案控制台开工单让阿里云核实实例资格（附实例 ID）；也可用同账号下另一台符合条件的轻量应用服务器生成服务码。
   - 备案号下来之前不要把域名解析到境内主机对外服务：未备案域名会被云厂商在网络层阻断（典型现象是 TLS 握手被重置、HTTP 偶发 301 之后无法继续），这不是 Nginx 配置问题，改配置绕不过去。
   - 如果暂时无法备案，可选：改用已完成备案的主机/接入商，或把站点部署到境外节点；不要用 CDN 或反代规避备案要求。
2. 备案通过后再加 DNS A 记录（裸域一条即可，`www` 是否添加按业务需要单独决定）。
3. Nginx 增加 `server_name <domain>;`，保留原站点配置，不要删除其他 server 块。
4. 用 certbot 申请证书并配置 80→443 跳转；不要手写私钥，不要关闭 HSTS 之外的安全头。证书签发自签名不影响备案状态，先备案再签证书可以少一次返工。
5. 生效后逐项核对：`/`、`/websites`、`/software`、`/submit`、`/admin` 返回 200，`/api/admin/stats` 未登录返回 401，静态图标返回 `image/png`。
6. 从公网连续多次请求确认稳定（不要只测一次 200，也不要只在内网用 `--resolve` 测）：`for i in 1 2 3 4 5; do curl -s -o /dev/null -w '%{http_code}\n' https://<domain>/; done`，应全部 200。

## 7. 冒烟检查

```bash
base=https://<domain>
for p in / /websites /software /submit /admin /api/health; do
  curl -s -o /dev/null -w "$p %{http_code}\n" "$base$p"
done
curl -s "$base/api/resources?q=wymp3&type=website"   # 应为 0 条
curl -s -o /dev/null -w '%{http_code}\n' "$base/api/admin/stats"  # 应为 401
curl -s "$base/assets/icons/manifest.json" | head -c 200
```

## 8. 管理员账号

管理员只能通过服务器本机命令创建或重置：

```bash
sudo -u <app-user> env DATA_DIR=<data-dir> node scripts/init-admin.js --username <name> --reset
```

该脚本不经过 HTTP，`scripts/` 也不在静态目录中。`/admin` 只是登录页，隐藏它不能代替鉴权。


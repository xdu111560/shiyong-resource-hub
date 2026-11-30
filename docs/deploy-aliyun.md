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

## 1. SSH 通道

```bash
ssh -o BatchMode=yes <ssh-host> 'whoami; hostname'
```

- 要求：`BatchMode=yes` 能直接成功，说明密钥已授权且无需交互。
- 首次连接前先核对主机指纹，确认后写入 `known_hosts`；之后用 `StrictHostKeyChecking=yes`。
- 不要开启密码登录，不要放开 `0.0.0.0/0` 的 22 端口，不要在仓库或脚本里保存私钥。
- 部署使用专用非 root 账号（例如 `deploy`）：该账号属于应用用户组、可写应用目录，并只被授予 `systemctl restart/is-active <service>` 的最小 sudo 权限；日常部署命令写成 `ssh -o User=deploy <ssh-host> ...`。
- root 的密钥登录只作为应急通道保留，不用于日常部署；如需彻底关闭，先确认能通过云控制台 VNC 进入，再设置 `PermitRootLogin no`。

## 2. 部署前

1. 本地 `npm test` 全绿（72 + 28 + 6 条断言）。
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
2. Nginx 增加 `server_name <domain>;`，保留原站点配置，不要删除其他 server 块。
3. 用 certbot 申请证书并配置 80→443 跳转；不要手写私钥，不要关闭 HSTS 之外的安全头。
4. 生效后逐项核对：`/`、`/websites`、`/software`、`/submit`、`/admin` 返回 200，`/api/admin/stats` 未登录返回 401，静态图标返回 `image/png`。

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

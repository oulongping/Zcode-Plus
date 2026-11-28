# 私有化部署脚本

本目录集中存放私有化部署的构建与运行入口，桌面端和 Web 端共用同一套构建期配置。完整部署拓扑、控制面启动、管理端 systemd 示例和 nginx 配置见 [私有化部署文档](../../docs/private-deployment.md)。

## 脚本清单

| 脚本                           | 用途                                                       | 产物                                  |
| ------------------------------ | ---------------------------------------------------------- | ------------------------------------- |
| `_common.sh`                   | 公共逻辑：定位仓库根目录、校验 Node/pnpm、准备部署环境变量 | 不单独执行                            |
| `build-web.sh`                 | 构建 Web（普通 Web UI、`/remote/v4`、分享落地页）          | `packages/web/dist`                   |
| `build-desktop-mac.sh`         | 构建 macOS 安装包，默认 `arm64`                            | `packages/desktop/dist/*.dmg`         |
| `build-desktop-win.sh`         | 构建 Windows 安装包，默认 `x64`                            | `packages/desktop/dist/*.exe`         |
| `build-desktop-linux.sh`       | 构建 Linux 安装包，默认 `x64`                              | `packages/desktop/dist/*.AppImage` 等 |
| `build-all.sh`                 | Web + 当前主机的桌面安装包                                 | 上述产物                              |
| `run-local-account-service.sh` | 前台运行账号服务（API 4780 / Authorize 4743 / Admin 4782） | 无（由 systemd/pm2 托管）             |

跨平台安装包需要在对应系统上分别执行 `build-desktop-*.sh`；`build-all.sh` 只构建当前主机可产出的桌面包。

## 完整闭环流程

以单台内网服务器为例：

| 角色                    | 示例地址                                                 |
| ----------------------- | -------------------------------------------------------- |
| Web / 控制面公开 origin | `http://zcode.intranet:8080`                             |
| 账号服务监听地址        | `192.168.1.10`（API 4780 / Authorize 4743 / Admin 4782） |
| ZCode Web 服务端        | `127.0.0.1:3030`                                         |
| 仓库目录                | `/opt/zcode`                                             |

### 1. 准备服务器

- Node.js >= 24、pnpm 10、PostgreSQL 16。
- 域名或 hosts：`zcode.intranet` → `192.168.1.10`。
- 防火墙建议：8080 对普通用户开放；4780/4743 对客户端网段开放；4782 只对管理员网段开放；3030 只允许本机访问。
- 安装依赖：

```bash
cd /opt/zcode
pnpm install --frozen-lockfile
```

### 2. 初始化数据库与首个管理员

```bash
export LOCAL_ACCOUNT_DATABASE_URL=postgres://zcode:change-me@127.0.0.1:5432/zcode_local_account

pnpm dev:local-account:db:init
pnpm dev:local-account:user add \
  --username admin --name "Admin" --role admin \
  --database-url "$LOCAL_ACCOUNT_DATABASE_URL"
```

`LOCAL_ACCOUNT_DATABASE_URL` 在后续步骤继续复用；`user add` 会按提示设置初始密码。

### 3. 启动控制面

账号服务（前台运行，生产用 systemd 托管）：

```bash
LOCAL_ACCOUNT_DATABASE_URL="$LOCAL_ACCOUNT_DATABASE_URL" \
LOCAL_ACCOUNT_HOST=192.168.1.10 \
LOCAL_ACCOUNT_WEB_ORIGIN=http://zcode.intranet:8080 \
LOCAL_ACCOUNT_CERT_DIR=/var/lib/zcode-local-account \
LOCAL_ACCOUNT_ADMIN_SECRET_KEY=<32 字节 base64url 或 64 位 hex> \
./scripts/deploy/run-local-account-service.sh
```

ZCode Web 服务端（另一个进程）：

```bash
pnpm --filter @zcode/server build
ZCODE_ENV=production \
ZCODE_BASE_URL=http://zcode.intranet:8080 \
ZCODE_SERVER_HOST=127.0.0.1 \
PORT=3030 \
node packages/server/dist/entry-http.js
```

systemd 单元示例见 [私有化部署文档 7.4](../../docs/private-deployment.md#74-管理端生产部署)。

### 4. 配置反向代理

> 只交付桌面安装包时可以跳过本节：把 `ZCODE_BASE_URL` 设为账号服务 origin（例如 `http://192.168.1.10:4780`），桌面端会直接访问账号服务与网关。**Web 端必须**有同源入口，因为 Web 产物使用相对路径 `/api/v1/oauth/*`、`/api/*`、`/ws`，而账号服务不提供 CORS。

Web、账号服务、ZCode 服务端通过同一个公开 origin 暴露：

```nginx
server {
  listen 8080;
  server_name zcode.intranet;

  root /srv/zcode/web;
  index index.html;

  location /api/v1/oauth/ { proxy_pass http://192.168.1.10:4780; }
  location = /app/oauth/login { proxy_pass http://192.168.1.10:4780; }
  location = /api/v1/me { proxy_pass http://192.168.1.10:4780; }
  location = /api/v1/me/quota { proxy_pass http://192.168.1.10:4780; }
  location = /api/v1/client/config { proxy_pass http://192.168.1.10:4780; }
  location = /api/v1/gateway/token { proxy_pass http://192.168.1.10:4780; }
  location = /api/v1/usage/report { proxy_pass http://192.168.1.10:4780; }

  # 模型网关：SSE 必须关闭代理缓冲
  location /gateway/ {
    proxy_pass http://192.168.1.10:4780;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_read_timeout 3600s;
  }

  location /api/ { proxy_pass http://127.0.0.1:3030; }
  location /ws {
    proxy_pass http://127.0.0.1:3030;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
  }

  location / { try_files $uri $uri/ /index.html; }
}
```

### 4.1 只部署桌面端（可不用反向代理）

只交付桌面安装包时，桌面端不需要 Web 静态站点和 `@zcode/server`，也不需要 nginx：

```bash
# 直接指向账号服务 origin
ZCODE_BASE_URL=http://192.168.1.10:4780 ./scripts/deploy/build-desktop-mac.sh --arch arm64
ZCODE_BASE_URL=http://192.168.1.10:4780 ./scripts/deploy/build-desktop-win.sh --arch x64
ZCODE_BASE_URL=http://192.168.1.10:4780 ./scripts/deploy/build-desktop-linux.sh --arch x64
```

这种模式下：

| 端口 | 谁访问                  | 用途                                                   | 客户端打包是否必需          |
| ---- | ----------------------- | ------------------------------------------------------ | --------------------------- |
| 4780 | 桌面客户端 + 用户浏览器 | OAuth/配置/额度/用量/模型网关、`/app/oauth/login` 中转 | 是，`ZCODE_BASE_URL` 指向它 |
| 4743 | 用户浏览器              | 账号密码授权页                                         | 是，登录时会打开            |
| 4782 | 管理员浏览器            | 管理后台                                               | 否，客户端不访问            |

- 登录：客户端使用 `http://192.168.1.10:4780/app/oauth/login` 中转，浏览器直接访问 `https://192.168.1.10:4743` 授权页。
- 配置同步、额度、用量和模型网关：直接访问 `http://192.168.1.10:4780`。
- 管理端：直接访问 `https://192.168.1.10:4782/admin`。
- 不包含 Web 登录、手机远控页面和分享落地页。

`ZCODE_BASE_URL` 只决定 API/网关 origin（4780 或同源反向代理）；4743 授权页地址由账号服务 `init` 响应返回，不能通过 `ZCODE_BASE_URL` 修改。只开 4780、不开 4743 时，客户端能启动但无法完成浏览器登录。

如果后续要加 Web 端，再按第 4 节补上同源反向代理并重新构建 Web 即可；桌面端连接地址不受影响。

### 5. 构建并发布 Web

```bash
export ZCODE_BASE_URL=http://zcode.intranet:8080
./scripts/deploy/build-web.sh

sudo mkdir -p /srv/zcode/web
sudo rsync -a --delete packages/web/dist/ /srv/zcode/web/
sudo nginx -t && sudo systemctl reload nginx
```

### 6. 构建并分发桌面安装包

在对应系统或构建机上执行：

```bash
ZCODE_BASE_URL=http://zcode.intranet:8080 ./scripts/deploy/build-desktop-mac.sh --arch arm64
ZCODE_BASE_URL=http://zcode.intranet:8080 ./scripts/deploy/build-desktop-win.sh --arch x64
ZCODE_BASE_URL=http://zcode.intranet:8080 ./scripts/deploy/build-desktop-linux.sh --arch x64
```

安装包位于 `packages/desktop/dist/`，分发给终端用户安装。

### 7. 管理端初始化

1. 浏览器打开 `https://192.168.1.10:4782/admin`，用 `admin` 登录。首次访问会提示自签名证书，需要信任或忽略；生产建议替换为包含实际 IP/域名的证书（见 [私有化部署文档 7.4](../../docs/private-deployment.md#74-管理端生产部署)）。
2. 创建组织、角色和普通用户，分配角色并设置初始密码。
3. 在“模型配置”中添加上游供应商、模型和上游 Key。
4. 发布模型配置，并推送到组织 / 角色 / 账号。
5. 在角色或组织额度中配置 RPM、日 token、周期额度；个人额度不能超过组织额度。
6. 生产建议保持网页注册关闭（默认关闭），账号由管理员统一创建。

### 8. 终端用户登录与使用

- 桌面端：安装后打开应用，浏览器会跳到 `https://192.168.1.10:4743` 授权页，用管理员创建的账号登录，完成后自动回到客户端。首次访问授权页会提示自签名证书，同样需要信任或忽略。
- Web：打开 `http://zcode.intranet:8080/remote/v4`，使用同一账号登录。
- 客户端登录后会同步管理端模型配置与 gateway token，模型请求经 `http://zcode.intranet:8080/gateway/v1` 转发；管理端“用量”和“审计”页面可看到对应记录。
- 手机远控的设备连接依赖 relay；本地账号服务未实现 relay 时只能完成登录，设备配对不可用。

### 9. 验收

```bash
curl http://192.168.1.10:4780/health
curl -k https://192.168.1.10:4782/health
curl http://zcode.intranet:8080/api/server-info
```

确认：

- 管理端能登录并创建用户、角色、组织。
- Web 与桌面端都能用新建账号完成登录。
- 客户端能拉到管理端推送的模型配置，模型请求成功。
- 管理端能看到用量、审计记录，额度限制生效。
- 重启服务器后 systemd 能自动拉起账号服务和 Web 服务端。

### 10. 日常运维

- 日志：`journalctl -u zcode-local-account -f`、`journalctl -u zcode-server -f`。
- 备份：定期 `pg_dump`，并一起备份 `LOCAL_ACCOUNT_CERT_DIR/admin-secret.key` 或 `LOCAL_ACCOUNT_ADMIN_SECRET_KEY`。
- 升级：停止服务 → 拉取新代码 → `pnpm install --frozen-lockfile` → 重启；账号服务启动时自动迁移 schema。
- 客户端升级：私有化构建默认关闭自动更新，需要重新构建并分发安装包/Web 产物。
- 多环境：每个环境使用各自的 `ZCODE_BASE_URL` 重新构建客户端和 Web，不能共用同一份产物。

## 构建前置条件

- Node.js >= 24（仓库 `mise.toml` 为 24.14.0）。
- pnpm 10（仓库 `packageManager` 为 `pnpm@10.33.2`）。
- 桌面安装包依赖 electron-builder 及对应平台的签名/打包工具链；签名配置见 [macOS 签名与公证](../../docs/desktop/macos-dmg-signing-notarization.md) 等现有文档。
- 构建前建议先执行 `node scripts/check-workspace-freshness.mjs` 检查基线。

## 环境变量

| 变量                             | 默认         | 说明                                                                                                          |
| -------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------- |
| `ZCODE_BASE_URL`                 | 无           | 自建控制面公开 origin，例如 `http://zcode.intranet:8080`；必填，也可写入 `config/private/build-defaults.json` |
| `ZCODE_ALLOW_INSECURE_AUTHORIZE` | 关闭         | 设为 `1`/`true`/`yes` 时允许 HTTP 授权页；仅私有化构建生效                                                    |
| `ZCODE_ENV`                      | `production` | 产品环境；脚本默认已是 `production`                                                                           |
| `ZCODE_DEPLOYMENT_MODE`          | `private`    | 部署形态；脚本默认已是 `private`，显式设为 `official` 可回到官方构建                                          |

构建期配置的完整优先级与校验规则见 [私有化部署文档](../../docs/private-deployment.md)。

## 常用命令

```bash
# Web
ZCODE_BASE_URL=http://zcode.intranet:8080 ./scripts/deploy/build-web.sh

# HTTP 授权页（可选）
ZCODE_BASE_URL=http://zcode.intranet:8080 \
ZCODE_ALLOW_INSECURE_AUTHORIZE=1 \
./scripts/deploy/build-web.sh

# macOS（Intel 改 --arch x64）
ZCODE_BASE_URL=http://zcode.intranet:8080 \
./scripts/deploy/build-desktop-mac.sh --arch arm64

# Windows
ZCODE_BASE_URL=http://zcode.intranet:8080 \
./scripts/deploy/build-desktop-win.sh --arch x64

# Linux
ZCODE_BASE_URL=http://zcode.intranet:8080 \
./scripts/deploy/build-desktop-linux.sh --arch x64

# 当前主机的 Web + 桌面一键构建
ZCODE_BASE_URL=http://zcode.intranet:8080 ./scripts/deploy/build-all.sh
```

也可以用根目录的 pnpm 别名：

```bash
pnpm deploy:web
pnpm deploy:desktop:mac
pnpm deploy:desktop:win
pnpm deploy:desktop:linux
pnpm deploy:all
```

桌面脚本会把 `--arch`、`--skip-build`、`--dry-run` 等参数继续透传给 `bundle:desktop`，例如只验证命令而不真正打包：

```bash
ZCODE_BASE_URL=http://zcode.intranet:8080 \
./scripts/deploy/build-desktop-mac.sh --dry-run
```

查看脚本帮助：

```bash
./scripts/deploy/build-web.sh --help
./scripts/deploy/build-desktop-mac.sh --help
./scripts/deploy/build-all.sh --help
```

## 控制面与管理端运行

管理端和账号服务是同一个进程，`run-local-account-service.sh` 用于 systemd/pm2 前台托管：

```bash
LOCAL_ACCOUNT_DATABASE_URL=postgres://zcode:zcode@127.0.0.1:5432/zcode_local_account \
LOCAL_ACCOUNT_HOST=192.168.1.10 \
LOCAL_ACCOUNT_WEB_ORIGIN=http://zcode.intranet:8080 \
LOCAL_ACCOUNT_CERT_DIR=/var/lib/zcode-local-account \
./scripts/deploy/run-local-account-service.sh
```

| 变量                               | 默认                    | 说明                                                             |
| ---------------------------------- | ----------------------- | ---------------------------------------------------------------- |
| `LOCAL_ACCOUNT_DATABASE_URL`       | 无                      | PostgreSQL 连接串，必填                                          |
| `LOCAL_ACCOUNT_WEB_ORIGIN`         | 无                      | Web 登录回调 origin，必填                                        |
| `LOCAL_ACCOUNT_HOST`               | `127.0.0.1`             | 监听地址；局域网部署填可达 IP，授权 URL 与管理端都会使用该地址   |
| `LOCAL_ACCOUNT_CERT_DIR`           | `<repo>/.local-account` | 证书与 `admin-secret.key` 目录                                   |
| `LOCAL_ACCOUNT_ADMIN_SECRET_KEY`   | 无                      | 上游 Key 加密密钥；未设置时使用 cert dir 下的 `admin-secret.key` |
| `LOCAL_ACCOUNT_ALLOW_REGISTRATION` | `0`                     | 设为 `1` 才允许网页注册                                          |

- 管理端：`https://<LOCAL_ACCOUNT_HOST>:4782/admin`；首个管理员用 `pnpm dev:local-account:user add --username admin --name "Admin" --role admin --database-url "$LOCAL_ACCOUNT_DATABASE_URL"` 创建。
- 默认自签名证书只覆盖 `localhost` / `127.0.0.1`，生产建议替换为包含实际 IP/域名的证书。
- systemd 单元、TLS、密钥备份与网络边界见 [私有化部署文档 7.4](../../docs/private-deployment.md#74-管理端生产部署)。

## 构建产物

| 产物           | 路径                                                  |
| -------------- | ----------------------------------------------------- |
| Web 静态站点   | `packages/web/dist`                                   |
| macOS 安装包   | `packages/desktop/dist/` 下的 `.dmg`                  |
| Windows 安装包 | `packages/desktop/dist/` 下的 `.exe`                  |
| Linux 安装包   | `packages/desktop/dist/` 下的 AppImage / deb / rpm 等 |

Web 产物部署时需要与账号服务、`@zcode/server` 通过同一公开 origin 反向代理，具体路径见 [私有化部署文档](../../docs/private-deployment.md)。构建期注入的地址和部署模式无法在运行时修改；多环境需要分别构建。

## 常见问题

**缺少 `ZCODE_BASE_URL`**

脚本会在构建前直接退出并提示。设置环境变量，或把默认值写入 `config/private/build-defaults.json`（仅内部仓库）。

**Web 登录后仍指向官方地址**

确认构建时 `ZCODE_DEPLOYMENT_MODE=private` 且 `ZCODE_BASE_URL` 正确；Web 的 endpoint 在 `vite build` 时写入，改环境变量后必须重新构建。

**授权页是 HTTP，登录报 "OAuth flow 初始化响应无效"**

追加 `ZCODE_ALLOW_INSECURE_AUTHORIZE=1` 后重新构建桌面端和 Web。官方构建不受该开关影响，仍强制 HTTPS。

**手机远控 `/remote/v4` 能登录但连不上设备**

远控设备连接依赖 relay，自建账号服务未实现 relay；需要另行提供 relay 能力。

**可以不用 nginx / 反向代理吗？**

只交付桌面安装包可以：把 `ZCODE_BASE_URL` 指向账号服务 origin（如 `http://192.168.1.10:4780`），桌面端会直接访问 4780/4743/4782。Web 端不可以直接跨域连账号服务，因为 Web 产物使用相对路径且账号服务没有 CORS，必须提供同源反向代理或等价的转发网关。

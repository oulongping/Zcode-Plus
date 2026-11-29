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

账号服务（前台运行，生产用 systemd 托管）。启动脚本实际读取顺序：

1. 显式进程环境变量（优先级最高）；
2. `LOCAL_ACCOUNT_ENV_FILE` 指定的单个文件（指定后不再读仓库根 dotenv）；
3. 仓库根 `.env` → `.env.local` → `.env.development.local`（后者覆盖前者）。

注意：`.env.development` / `.env.production` 是构建期/前端环境文件，**不会**注入账号服务。
当前本地开发把 `LOCAL_ACCOUNT_DATABASE_URL` 写在 `.env.development.local`；新增账号服务配置建议
继续用该文件，或改用未跟踪的 `.env.local`。生产建议使用独立 env 文件：

```bash
# 方式一：沿用仓库根 .env.local / .env.development.local
./scripts/deploy/run-local-account-service.sh

# 方式二：指定独立 env 文件（推荐生产前台调试）
LOCAL_ACCOUNT_ENV_FILE=/etc/zcode/local-account.env \
  ./scripts/deploy/run-local-account-service.sh
```

也可以全部显式传入：

```bash
LOCAL_ACCOUNT_DATABASE_URL="$LOCAL_ACCOUNT_DATABASE_URL" \
LOCAL_ACCOUNT_HOST=192.168.1.10 \
LOCAL_ACCOUNT_WEB_ORIGIN=http://zcode.intranet:8080 \
LOCAL_ACCOUNT_PUBLIC_ORIGIN=http://zcode.intranet:8080 \
LOCAL_ACCOUNT_CERT_DIR=/var/lib/zcode-local-account \
LOCAL_ACCOUNT_ADMIN_SECRET_KEY=<32 字节 base64url 或 64 位 hex> \
MINIO_ENDPOINT=http://127.0.0.1:9000 \
MINIO_ACCESS_KEY=<MinIO Access Key> \
MINIO_SECRET_KEY=<MinIO Secret Key> \
MINIO_BUCKET=zcode-private \
./scripts/deploy/run-local-account-service.sh
```

> `MINIO_*` 用于反馈附件、插件包与客户端安装包；生产环境必须替换默认凭据。
> 客户端更新变量（`LOCAL_ACCOUNT_CLIENT_LATEST_VERSION`、`LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY*` 等）
> 在首次发布安装包时按 6.1 节配置；修改账号服务环境变量后需要重启进程。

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
  location = /api/v1/client/configs { proxy_pass http://192.168.1.10:4780; }
  location /client-packages/ { proxy_pass http://192.168.1.10:4780; }
  # 自动更新 feed（启用 ZCODE_AUTO_UPDATE 时需要；响应为 no-store）
  location /client-updates/ { proxy_pass http://192.168.1.10:4780; }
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

安装包位于 `packages/desktop/dist/`，分发给终端用户安装。构建成功后脚本会打印安装包目录与发布提示
（管理端上传 → 配置对象键与版本 → 重启账号服务）；`--dry-run` 不产出安装包，不打印发布提示。

**版本号来源**

安装包版本只有一个来源：仓库根 `package.json` 的 `version`。`packages/desktop/package.json` 没有
`version` 字段，部署脚本和环境变量都不会注入或覆盖版本。

构建时 `packages/desktop/scripts/build-metadata.mjs` 读取根 `package.json`，生成
`packages/desktop/out/metadata/build-meta.json`（`appVersion`、`minCompatibleVersion`、commit 与构建时间），
然后：

- tsup / vite 以 `__ZCODE_VERSION__` 注入 Main、Host 与 Renderer；运行时 `ZCODE_VERSION`、「关于」页和
  `/api/v1/client/configs` 请求的 `app_version` 都使用该值；
- electron-builder 通过 `extraMetadata.version` 写入安装包元数据，产物文件名中的 `${version}` 也来自它。

因此升级版本只需修改根 `package.json` 的 `version` 后完整重新构建。`--skip-build` 会复用已有的
`build-meta.json`，可能打出旧版本号。发布新安装包后，把 `LOCAL_ACCOUNT_CLIENT_LATEST_VERSION`
设为该安装包版本（见 6.1），旧客户端才会收到更新提示；两者不一致时，提示的版本与下载到的安装包
版本也会不一致。

### 6.1 配置客户端更新（可选）

私有化客户端支持两种更新方式，由构建期 `ZCODE_AUTO_UPDATE` 决定：

- **手动更新（默认）**：客户端读取 `/api/v1/client/configs` 下发的版本信息，启动 5 秒后检查一次、
  之后每 4 小时检查；发现更高版本时弹窗，用户点击后由系统浏览器打开安装包地址，再手动安装。
  规则见 [桌面手动更新提示](../../docs/desktop/manual-client-update.md)。
- **自动更新**：构建时设置 `ZCODE_AUTO_UPDATE=1` 并完成签名后，客户端通过自建 feed
  `/client-updates/<platform>-<arch>/latest*.yml` 检查、下载、安装并重启，重启后展示管理端维护的
  更新日志。规则见 [私有化客户端自动更新](../../docs/desktop/private-auto-update.md)。

安装包直接放在账号服务已连接的对象存储（MinIO）里，由账号服务通过 `/client-packages/*` 流式代理；
客户端不接触 MinIO 地址和凭据。也可以改用外部静态地址（显式 URL 优先于对象键）。上传前确认
`MINIO_ENDPOINT` / `MINIO_BUCKET` 等配置可用。

1. 在管理端「客户端安装包」页直接上传，或把安装包放到 MinIO 的 `client-packages/` 前缀
   （MinIO 控制台或 `mc` 均可）：

   ```bash
   # 示例：MinIO 别名 local，bucket 为 MINIO_BUCKET（默认 zcode-private）
   mc cp packages/desktop/dist/ZCode-4.2.0-arm64.dmg \
     local/zcode-private/client-packages/
   ```

2. 管理端上传后，推荐直接在同一页「更新配置」中填写最新版本，并从已上传列表下拉选择安装包
   （或填写下载 URL）保存：写入数据库，同一层级内逐字段覆盖环境变量，保存时校验安装包仍存在，
   下一次 `/api/v1/client/configs` 立即生效，无需重启。对象键形如
   `client-packages/ZCode-4.2.0-arm64.dmg`。也可以在账号服务进程中配置环境变量
   （systemd 写进 `EnvironmentFile`，前台运行则加在命令前；修改后需重启）：

   ```bash
   LOCAL_ACCOUNT_CLIENT_LATEST_VERSION=4.2.0
   LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY=client-packages/ZCode-latest.zip
   # 可选：按平台覆盖，优先于通用对象键
   LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY_DARWIN_ARM64=client-packages/ZCode-4.2.0-arm64.dmg
   LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY_DARWIN_X64=client-packages/ZCode-4.2.0-x64.dmg
   LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY_WIN32_X64=client-packages/ZCode-4.2.0-x64.exe
   LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY_LINUX_X64=client-packages/ZCode-4.2.0-x86_64.AppImage
   ```

   如果安装包由独立静态服务托管，则改用 `LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL`（或平台专属
   `LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL_<PLATFORM>_<ARCH>`）；显式 URL 优先于对象键。

3. 重启账号服务，并确认接口已下发（`platform` 使用客户端上报的 Node 风格平台名）：

   ```bash
   curl 'http://192.168.1.10:4780/api/v1/client/configs?app_version=4.1.0&platform=darwin-arm64'
   # data.configs.clientUpdate 应为 { latestVersion, downloadUrl }
   # downloadUrl 形如 http://192.168.1.10:4780/client-packages/ZCode-4.2.0-arm64.dmg

   curl -I 'http://192.168.1.10:4780/client-packages/ZCode-4.2.0-arm64.dmg'
   # 应返回 200 与安装包大小；404 表示 MinIO 对象键或文件名不一致
   ```

4. 新版本发布时，上传新安装包并在管理端「更新配置」中更新最新版本（以及平台对象键/下载 URL），
   或在环境变量中更新后重启账号服务；已经运行的客户端会在下一轮检查时收到提示。未配置版本或可用
   下载来源时客户端保持静默。

5. 启用自动更新时（`ZCODE_AUTO_UPDATE=1`，并已完成 macOS/Windows 签名）：
   - 构建必须先通过签名 gate；未签名时 `bundle:desktop` 直接失败，避免产出装不上的更新包。
   - 在「更新配置 → 自动更新」中为每个平台选择安装包：macOS `.zip`、Windows NSIS `.exe`、
     Linux `.AppImage`；`.dmg`/`.deb`/`.rpm` 只用于首次安装。
   - 填写更新日志（Markdown，按版本一份、多平台共用）与可选的标题/日期；客户端重启进入新版本后
     展示本次日志。
   - 确认账号服务公开地址下 `/client-updates/` 与 `/client-packages/` 都转发到 4780；feed 响应
     不允许缓存。
   - 验证：旧版本客户端出现「发现新版本」，点击一次后自动下载、安装并重启，重启后展示更新日志。

> 使用公开 origin（`http://zcode.intranet:8080`）时，nginx 必须把 `/client-packages/` 转发到账号
> 服务 4780（见第 4 节示例）；启用自动更新时同时转发 `/client-updates/`。桌面端直接连接 4780 时
> 不需要额外配置。

> 手动更新链路只提示并打开下载地址，不做自动下载、静默安装或签名校验；自动更新链路由
> electron-updater 下载并安装，未签名构建不会启用。两种方式都要求 macOS 安装包有 Developer ID
> 签名与公证、Windows 安装包有 Authenticode 签名，否则系统会拦截。
>
> 「客户端安装包」页面需要账号服务已包含 `client_packages.*` 权限；重启账号服务时会自动执行
> schema 迁移，管理员自动获得读写权限，运营管理员默认只有查看权限。

### 7. 管理端初始化

1. 浏览器打开 `https://192.168.1.10:4782/admin`，用 `admin` 登录。首次访问会提示自签名证书，需要信任或忽略；生产建议替换为包含实际 IP/域名的证书（见 [私有化部署文档 7.4](../../docs/private-deployment.md#74-管理端生产部署)）。
2. 创建组织、角色和普通用户，分配角色并设置初始密码。
3. 在“模型配置”中添加上游供应商、模型和上游 Key。
4. 发布模型配置，并推送到组织 / 角色 / 账号。
5. 在角色或组织额度中配置 RPM、日 token、周期额度；个人额度不能超过组织额度。
6. 生产建议保持网页注册关闭（默认关闭），账号由管理员统一创建。
7. 在「客户端安装包」页上传各平台安装包，复制对象键并配置 `LOCAL_ACCOUNT_CLIENT_*`（见 6.1），
   客户端即可收到手动更新提示。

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
- 配置 `LOCAL_ACCOUNT_CLIENT_LATEST_VERSION` 与 `LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY` 后，旧版客户端会提示发现新版本并能通过账号服务下载安装包。
- 重启服务器后 systemd 能自动拉起账号服务和 Web 服务端。

### 10. 日常运维

- 日志：`journalctl -u zcode-local-account -f`、`journalctl -u zcode-server -f`。
- 备份：定期 `pg_dump`，并一起备份 `LOCAL_ACCOUNT_CERT_DIR/admin-secret.key` 或 `LOCAL_ACCOUNT_ADMIN_SECRET_KEY`。
- 升级：停止服务 → 拉取新代码 → `pnpm install --frozen-lockfile` → 重启；账号服务启动时自动迁移 schema。
- 客户端升级：重新构建安装包，在管理端「客户端安装包」页上传（或写入 MinIO `client-packages/`），
  更新 `LOCAL_ACCOUNT_CLIENT_LATEST_VERSION` 与 `LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY*`（或外部
  `LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL*`）后重启账号服务；客户端启动或每 4 小时检查后提示手动下载安装。
  自动下载与静默安装仍未实现。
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
LOCAL_ACCOUNT_PUBLIC_ORIGIN=http://zcode.intranet:8080 \
LOCAL_ACCOUNT_CERT_DIR=/var/lib/zcode-local-account \
./scripts/deploy/run-local-account-service.sh
```

| 变量                                                  | 默认                                                    | 说明                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `LOCAL_ACCOUNT_ENV_FILE`                              | 仓库根 `.env` / `.env.local` / `.env.development.local` | 前台启动时加载的单个 env 文件；显式环境变量优先                                            |
| `LOCAL_ACCOUNT_DATABASE_URL`                          | 无                                                      | PostgreSQL 连接串，必填                                                                    |
| `LOCAL_ACCOUNT_WEB_ORIGIN`                            | 无                                                      | Web 登录回调 origin，必填                                                                  |
| `LOCAL_ACCOUNT_HOST`                                  | `127.0.0.1`                                             | 监听地址；局域网部署填可达 IP，授权 URL 与管理端都会使用该地址                             |
| `LOCAL_ACCOUNT_CERT_DIR`                              | `<repo>/.local-account`                                 | 证书与 `admin-secret.key` 目录                                                             |
| `LOCAL_ACCOUNT_ADMIN_SECRET_KEY`                      | 无                                                      | 上游 Key 加密密钥；未设置时使用 cert dir 下的 `admin-secret.key`                           |
| `LOCAL_ACCOUNT_ALLOW_REGISTRATION`                    | `0`                                                     | 设为 `1` 才允许网页注册                                                                    |
| `LOCAL_ACCOUNT_PUBLIC_ORIGIN`                         | API listener origin                                     | 生成帮助/反馈链接的公开 origin；走反向代理时设为 Web 公开地址                              |
| `LOCAL_ACCOUNT_HELP_*_URL`                            | 内置 `/help/*`                                          | 覆盖文档、社区、条款、隐私链接；必须是 HTTP(S) 绝对地址                                    |
| `LOCAL_ACCOUNT_FEEDBACK_URL`                          | 内置 `/feedback`                                        | 覆盖反馈表单链接                                                                           |
| `LOCAL_ACCOUNT_FORCE_UPDATE_MINIMAL_VERSION`          | 未配置                                                  | 强制更新下限，如 `4.0.0`；低于该版本的客户端禁止进入主界面                                 |
| `LOCAL_ACCOUNT_CLIENT_LATEST_VERSION`                 | 未配置                                                  | 手动更新最新版本，如 `4.2.0`；管理端「更新配置」优先，需配置下载来源才下发                 |
| `LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY`                    | 未配置                                                  | MinIO 对象键；账号服务映射为 `/client-packages/*` 下载地址，管理端配置优先                 |
| `LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL`                   | 未配置                                                  | 显式外部下载地址；必须是 HTTP(S) 绝对地址，优先于对象键，管理端配置优先                    |
| `LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY_<PLATFORM>_<ARCH>`  | 未配置                                                  | 平台专属对象键，如 `..._DARWIN_ARM64`；优先于通用对象键，管理端配置优先                    |
| `LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL_<PLATFORM>_<ARCH>` | 未配置                                                  | 平台专属外部地址；优先于通用配置，管理端配置优先                                           |
| `LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_*`                  | `zcode-plus`                                        | 内部市场 id / 名称；`_DIR` 指向包含 `marketplace.json` 与 `assets/` 的目录，留空返回空市场 |
| `MINIO_ENDPOINT` / `MINIO_BUCKET`                     | `127.0.0.1:9000` / `zcode-private`                      | 反馈附件、插件包与客户端安装包对象存储；账号服务代理访问                                   |
| `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY`               | `minioadmin`                                            | 生产环境必须替换为独立凭据                                                                 |
| `LOCAL_ACCOUNT_FEEDBACK_WEBHOOK_URL`                  | 未配置                                                  | 新反馈通知兜底；管理端设置页优先                                                           |

反馈写入 `feedback_submissions` 表；内置 `/feedback`、`/help/*`、`/plugin-marketplace/*`、
`/client-packages/*` 都走 4780 API listener。管理端（4782）提供：

- `/admin/feedback`：反馈筛选、详情与状态流转。
- `/admin/settings`：部署链接配置，优先于上表环境变量；留空时回退环境变量或内置页面。
- `/admin/plugin-marketplace`：配置 `LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_DIR` 后编辑 manifest、
  上传/删除图标资源（单文件上限 2MB）。大体积插件包和预装工具仍应使用独立静态服务。
- `/admin/client-packages`：上传/删除客户端安装包（单文件上限 500MB），复制对象键用于更新配置。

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

**管理端看不到「客户端安装包」或上传失败**

先重启账号服务，让 `schema.sql` 写入 `client_packages.*` 权限；管理员自动获得读写，运营管理员默认
只有查看权限。上传失败提示“对象存储未配置”时检查 `MINIO_ENDPOINT`、`MINIO_ACCESS_KEY`、
`MINIO_SECRET_KEY` 与 `MINIO_BUCKET`。

**`/client-packages/` 下载返回 404**

确认对象键带 `client-packages/` 前缀、扩展名在白名单内（dmg / exe / msi / pkg / AppImage / deb /
rpm / zip / tar.gz / tgz），并且使用的是管理端列表里复制的对象键；通过 MinIO 控制台上传时确认写入的
bucket 与 `MINIO_BUCKET` 一致。

**可以不用 nginx / 反向代理吗？**

只交付桌面安装包可以：把 `ZCODE_BASE_URL` 指向账号服务 origin（如 `http://192.168.1.10:4780`），桌面端会直接访问 4780/4743/4782。Web 端不可以直接跨域连账号服务，因为 Web 产物使用相对路径且账号服务没有 CORS，必须提供同源反向代理或等价的转发网关。

# 私有化部署构建（桌面安装包与 Web）

状态：已实现。范围：同一套私有化控制面，交付 macOS / Windows / Linux 桌面安装包与 Web 静态站点。Web 包含普通 Web UI、手机远控 `/remote/v4` 页面与分享落地页；远控设备连接依赖 relay，自建服务未实现 relay 时只有登录页可用。

## 1. 目标

同一份源码支持两种构建：

| 模式               | 说明                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| `official`（默认） | 现有官方构建：官方控制面、官方登录渠道、自动更新等能力按既有构建期配置决定                          |
| `private`          | 私有化构建：安装包与 Web 产物内置自建控制面地址，仅保留自建账号登录，不访问官方账号、营销与自动更新 |

私有化地址在**构建期**注入，每个环境构建一套产物；运行时不读取 `.env`，也不支持安装包内切换控制面。

## 2. 非目标

- 不做运行时动态切换控制面。
- 不改变 ZCode OAuth 协议与自建账号服务契约；自建服务仍按 [本地账号服务](oauth/local-account-service.md) 与 [管理后端](admin/local-account-admin-backend.md) 实现。
- 手机远控 relay、Coding Plan、官方 MCP 等官方增值接口是否可用，取决于自建服务是否实现；本仓库的本地账号服务未实现 relay。

## 3. 构建期配置

唯一解析入口是 `scripts/build-time-config.mjs`。优先级：

1. 构建进程环境变量（显式空字符串表示清空该项）。
2. `config/private/build-defaults.json`（仅内部仓库存在）。
3. 空值 / 关闭。

### 3.1 模式与开关

| 环境变量                         | 默认       | 说明                                                            |
| -------------------------------- | ---------- | --------------------------------------------------------------- |
| `ZCODE_DEPLOYMENT_MODE`          | `official` | `private` 进入私有化模式；其他值报错                            |
| `ZCODE_ALLOW_INSECURE_AUTHORIZE` | 关闭       | 为 `1`/`true`/`yes` 时允许登录授权页使用 HTTP；仅私有化模式生效 |
| `ZCODE_AUTO_UPDATE`              | 关闭       | 私有化模式下强制关闭，避免安装包检查官方更新源                  |

### 3.2 私有化地址

以下键在私有化模式下编译进构建产物：

| 键                             | 必填 | 说明                                                            |
| ------------------------------ | ---- | --------------------------------------------------------------- |
| `ZCODE_BASE_URL`               | 是   | 自建控制面公开 origin，桌面端与 Web 共用                        |
| `ZAI_OAUTH_AUTHORIZE_URL`      | 否   | 兼容旧授权的固定入口；polling 流程以服务端 `authorize_url` 为准 |
| `ZAI_OAUTH_USERINFO_URL`       | 否   | 用户资料入口，默认 `${ZCODE_BASE_URL}/api/oauth/userinfo`       |
| `ZAI_BUSINESS_LOGIN_URL`       | 否   | 业务 token 换取入口                                             |
| `ZAI_OAUTH_CLIENT_ID`          | 否   | 自建 OAuth 应用标识                                             |
| `BIGMODEL_OAUTH_AUTHORIZE_URL` | 否   | 保留键，私有化模式不启用 BigModel 登录                          |
| `BIGMODEL_OAUTH_USERINFO_URL`  | 否   | 同上                                                            |
| `BIGMODEL_API_BASE_URL`        | 否   | 同上                                                            |

`ZCODE_BASE_URL`、授权入口与用户资料入口必须是合法 `http(s)` URL，且不能带用户名/密码；私有化模式缺少 `ZCODE_BASE_URL` 时构建直接失败。

## 4. 所有者与数据流

```
构建环境变量 / config/private/build-defaults.json
        │ scripts/build-time-config.mjs（唯一解析入口）
        ├── __ZCODE_DEPLOYMENT_MODE__ ──► @zcode/shared 常量（main / host / renderer / web）
        ├── __ZCODE_ALLOW_INSECURE_AUTHORIZE__ ──► Web 产物与 Desktop renderer
        ├── __ZCODE_PACKAGED_DEPLOYMENT_ENV__（仅 Desktop Main）
        │        │
        │        ▼
        │   loadHostProcessEnvFromLocalFiles() packaged 分支
        │        │ 与构建期 telemetry 合并；进程环境变量仍优先
        │        ▼
        │   buildHostProcessEnv() ──► Host / Agent
        └── VITE_ZCODE_BASE_URL（Desktop renderer / Web）
```

- Desktop Main 是 Host 进程环境的唯一构造者；地址解析仍由 `@zcode/shared` 的端点函数完成。
- Web 构建与 Desktop 共用同一份解析结果，`packages/web/vite.config.ts` 只额外注入部署形态与授权协议开关，不注入 Desktop 专属遥测能力。
- Host 的 OAuth provider 列表由运行时环境决定，不新增第二套登录配置。

## 5. 私有化运行时行为

### 5.1 仅自建账号登录

- Desktop Host 的 `createOAuthRuntimeConfig()` 在私有化模式下只保留自建账号 provider（`zai-cn`），禁用 Z.ai / BigModel 官方 provider。
- Desktop 登录页只显示一个浏览器授权按钮，隐藏官方区域切换与官方协议链接，文案改为企业账号登录。
- Web 登录页（`/remote/v4`、分享落地页）隐藏区域切换，固定使用自建账号 provider；旧链接传入 Z.ai / BigModel 时也会收敛到自建账号入口。
- 底层授权仍走服务端 `init` / `poll` 流程，不内置账号服务客户端代码。

### 5.2 授权页协议

- 官方构建仍强制 `authorize_url.protocol === "https:"`。
- 私有化构建显式设置 `ZCODE_ALLOW_INSECURE_AUTHORIZE=1` 后，Desktop Host 与 Web 产物才允许 `http:`；未设置时与官方一致。

### 5.3 营销与自动更新

- 私有化模式不挂载 Rewards / 营销触达 Provider，不请求官方营销资源。
- 自动更新判定沿用 `ZCODE_PRODUCT_FLAVOR === "production" && ZCODE_AUTO_UPDATE_ENABLED`；私有化构建把后者固定为关闭。

## 6. 部署拓扑

推荐所有产物共用一个**公开 origin**（示例 `http://zcode.intranet:8080`），由反向代理统一分发，避免 Web 跨域访问账号服务：

```
Browser / Desktop
        │
        ▼
http://zcode.intranet:8080
  ├── /                      静态 Web（packages/web/dist，SPA fallback）
  ├── /api/v1/oauth/*        → local account service 4780
  ├── /app/oauth/login       → local account service 4780（Desktop deep link 中转）
  ├── /api/v1/me*            → local account service 4780
  ├── /api/v1/client/config  → local account service 4780
  ├── /api/v1/gateway/token  → local account service 4780
  ├── /api/v1/usage/report   → local account service 4780
  ├── /gateway/*             → local account service 4780（模型网关，SSE）
  ├── /api/*                 → @zcode/server 3030
  └── /ws                    → @zcode/server 3030（WebSocket upgrade）
```

账号服务授权页监听 HTTPS（默认 4743），`--host` 必须填写客户端可达的局域网 IP 或主机名，不能写 `0.0.0.0`（否则返回的 `authorize_url` 会变成 `127.0.0.1`）。反向代理账号服务时，目标地址要使用同一个 `LOCAL_ACCOUNT_HOST`，不能写 `127.0.0.1`。

只交付桌面安装包时不需要反向代理：把 `ZCODE_BASE_URL` 指向账号服务 origin（如 `http://192.168.1.10:4780`），桌面端直接访问 4780 的 OAuth/配置/额度/用量/网关接口和 4743 授权页，管理端直接访问 4782。Web 端必须提供同源入口，因为 Web 产物使用相对路径 `/api/v1/oauth/*`、`/api/*`、`/ws`，而账号服务不提供 CORS。

## 7. 构建与启动

### 7.1 控制面

```bash
# 1. PostgreSQL 初始化与首个管理员（详见管理后端文档）
export LOCAL_ACCOUNT_DATABASE_URL=postgres://zcode:zcode@127.0.0.1:5432/zcode_local_account
pnpm dev:local-account:db:init
pnpm dev:local-account:user add \
  --username admin --name "Admin" --role admin \
  --database-url "$LOCAL_ACCOUNT_DATABASE_URL"

# 2. 账号服务（API / Authorize / Admin），前台运行，交给 systemd/pm2 托管
LOCAL_ACCOUNT_HOST=192.168.1.10 \
LOCAL_ACCOUNT_WEB_ORIGIN=http://zcode.intranet:8080 \
LOCAL_ACCOUNT_CERT_DIR=/var/lib/zcode-local-account \
./scripts/deploy/run-local-account-service.sh

# 3. ZCode Web 服务端
pnpm --filter @zcode/server build
ZCODE_ENV=production ZCODE_BASE_URL=http://zcode.intranet:8080 \
  ZCODE_SERVER_HOST=127.0.0.1 PORT=3030 node packages/server/dist/entry-http.js
```

### 7.2 Web 静态产物

```bash
ZCODE_BASE_URL=http://zcode.intranet:8080 ./scripts/deploy/build-web.sh
# 或：ZCODE_BASE_URL=http://zcode.intranet:8080 pnpm deploy:web
# 产物：packages/web/dist
```

需要 HTTP 授权页时追加 `ZCODE_ALLOW_INSECURE_AUTHORIZE=1`。脚本默认 `ZCODE_ENV=production`、`ZCODE_DEPLOYMENT_MODE=private`，可显式覆盖。Web 产物中的 endpoint、OAuth 回调地址和部署模式在构建期写入，构建完成后不能通过环境变量修改。

反向代理最小示例（路径顺序不可调整）：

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

### 7.3 桌面安装包

```bash
# macOS（Intel 改 --arch x64）
ZCODE_BASE_URL=http://zcode.intranet:8080 ./scripts/deploy/build-desktop-mac.sh --arch arm64

# Windows
ZCODE_BASE_URL=http://zcode.intranet:8080 ./scripts/deploy/build-desktop-win.sh --arch x64

# Linux
ZCODE_BASE_URL=http://zcode.intranet:8080 ./scripts/deploy/build-desktop-linux.sh --arch x64

# 当前主机的 Web + 桌面一键构建
ZCODE_BASE_URL=http://zcode.intranet:8080 ./scripts/deploy/build-all.sh
```

也可以用 `pnpm deploy:web`、`pnpm deploy:desktop:mac|win|linux`、`pnpm deploy:all`。脚本位于 `scripts/deploy/`，统一校验 Node/pnpm 与 `ZCODE_BASE_URL`，其余参数透传给 `bundle:desktop`。

说明：

- `bundle:desktop` 会先准备运行时资源并构建 main / host / renderer，再调用 electron-builder。
- 需要交叉编译或签名时，沿用 [macOS 签名与公证](desktop/macos-dmg-signing-notarization.md) 等现有打包文档。
- 同一产物只能连接一个控制面；多环境需要分别构建桌面包与 Web 产物。

### 7.4 管理端生产部署

管理端与账号服务是同一个进程，不需要单独构建或部署。服务启动后 Admin listener 监听 4782（默认 HTTPS、自签名证书），管理页面和 `/admin/api/*` 都由该 listener 提供；网关仍在 4780 的 `/gateway/v1`。

用 systemd 托管账号服务（示例）：

```ini
# /etc/systemd/system/zcode-local-account.service
[Unit]
Description=ZCode local account service (API / Authorize / Admin)
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
Type=simple
User=zcode
Group=zcode
WorkingDirectory=/opt/zcode
EnvironmentFile=/etc/zcode/local-account.env
ExecStart=/opt/zcode/scripts/deploy/run-local-account-service.sh
Restart=on-failure
RestartSec=3
KillSignal=SIGTERM
TimeoutStopSec=20

[Install]
WantedBy=multi-user.target
```

```bash
# /etc/zcode/local-account.env（权限 0600）
LOCAL_ACCOUNT_DATABASE_URL=postgres://zcode:change-me@127.0.0.1:5432/zcode_local_account
LOCAL_ACCOUNT_HOST=192.168.1.10
LOCAL_ACCOUNT_WEB_ORIGIN=http://zcode.intranet:8080
LOCAL_ACCOUNT_CERT_DIR=/var/lib/zcode-local-account
LOCAL_ACCOUNT_ADMIN_SECRET_KEY=<32 字节 base64url 或 64 位 hex>
LOCAL_ACCOUNT_ALLOW_REGISTRATION=0
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now zcode-local-account
sudo systemctl status zcode-local-account
journalctl -u zcode-local-account -f
```

管理端访问与登录：

- 地址：`https://<LOCAL_ACCOUNT_HOST>:4782/admin`。
- 首个管理员用 `pnpm dev:local-account:user add --username admin --name "Admin" --role admin --database-url "$LOCAL_ACCOUNT_DATABASE_URL"` 创建；普通用户不能登录管理端。
- 生产建议设置 `LOCAL_ACCOUNT_ALLOW_REGISTRATION=0`（默认），由管理员统一创建账号。
- 如需改端口或协议，把 `--admin-port`、`--admin-protocol` 追加到 `ExecStart` 的脚本参数后。

TLS 与网络边界：

- 默认生成的 `cert.pem` / `key.pem` 只覆盖 `localhost`、`127.0.0.1`。用局域网 IP 或域名访问管理端会提示证书不匹配，生产建议替换 `LOCAL_ACCOUNT_CERT_DIR` 下的证书为包含实际 IP/域名的内部 CA 证书；该证书同时用于 4743 授权页，需要覆盖桌面端/浏览器访问授权页时使用的地址。
- 4782 只对管理员网段开放，建议通过防火墙或 VPN 限制，不要暴露到公网；4780/4743 面向普通客户端，8080 面向 Web 用户，3030 只供反向代理访问。

密钥与备份：

- 上游模型 Key 由管理端加密存储。使用 `LOCAL_ACCOUNT_ADMIN_SECRET_KEY`，或备份 `LOCAL_ACCOUNT_CERT_DIR/admin-secret.key`；密钥丢失后已有上游 Key 无法解密。
- 定期备份 PostgreSQL（`pg_dump`）和密钥文件；审计、用量和会话按管理端 `retention_days`（默认 180 天）自动清理。

升级：

- `systemctl stop zcode-local-account` → 更新代码/依赖 → `systemctl start zcode-local-account`。服务启动时会自动执行 schema 迁移（`ensureSchema`），无需单独迁移步骤。

## 8. 验收

1. 不设置 `ZCODE_DEPLOYMENT_MODE` 时构建结果与改造前一致。
2. 私有化构建缺少 `ZCODE_BASE_URL` 或地址非法时，构建失败并给出明确错误。
3. 私有化安装包启动后，Host 进程环境包含构建期 `ZCODE_BASE_URL`，登录只列出自建账号入口。
4. 私有化 Web 产物只显示一个企业账号登录入口，不请求官方营销资源。
5. 私有化安装包不启用自动更新。
6. 未设置 `ZCODE_ALLOW_INSECURE_AUTHORIZE` 时，HTTP `authorize_url` 在 Desktop 与 Web 仍被拒绝；设置后私有化构建可完成 HTTP 登录。
7. `pnpm typecheck`、`pnpm lint`、相关工程测试通过。

# 本地账号服务（开发用）

状态：开发工具规格。`scripts/dev-local-account-service.mjs` 仅用于本地开发运行形态（`dev:desktop:test`、`dev:desktop`、`dev:web` 及其构建预览）的登录联调，不随安装包分发。私有化安装包与 Web 通过构建期注入自建控制面地址，见 [私有化部署构建](../private-deployment.md)。

> 管理后端（用户/角色/权限、模型配置推送、使用详情）设计见 [local-account-admin-backend.md](../admin/local-account-admin-backend.md)。

## 背景

ZCode 桌面端和 Web 远控页的登录都依赖 ZCode OAuth 控制面。该控制面可以通过环境变量整体指向自建服务：

- `ZCODE_BASE_URL` / `ZCODE_TEST_BASE_URL`：API origin，派生 `/api/v1/oauth/*`；前者优先级更高。
- `ZAI_OAUTH_AUTHORIZE_URL` / `ZAI_OAUTH_USERINFO_URL` / `ZAI_BUSINESS_LOGIN_URL`：ZAI 协议入口。
- `BIGMODEL_OAUTH_AUTHORIZE_URL` / `BIGMODEL_OAUTH_USERINFO_URL` / `BIGMODEL_API_BASE_URL`：BigModel 协议入口。

本规格定义一个最小实现，用来在没有官方账号的情况下完成登录闭环，并能从桌面端拉起登录、轮询完成、恢复缓存会话。

## 非目标

- 不实现官方业务 API：用量统计、Coding Plan、官方 MCP、远程控制 relay、分享、反馈等。
- 账号密码登录使用本地 PostgreSQL；不接第三方 OAuth、短信验证、网页自助找回密码、多租户或权限模型。
- 不改变 App 的网络协议和校验规则；`authorize_url` 仍必须是 `https:`。

## 形态

```text
┌─────────────────────────┐        HTTPS         ┌──────────────────────┐
│ Browser                 │ ───────────────────► │ Authorize listener   │
│ /authorize /login       │                      │ 自签名证书            │
└───────────┬─────────────┘                      └──────────┬───────────┘
            │ 302 redirect_uri?code&state                   │ 标记 flow ready
            ▼                                               ▼
┌─────────────────────────┐        HTTP          ┌──────────────────────┐
│ ZCode Desktop Host      │ ───────────────────► │ API listener         │
│ init / poll / profile   │                      │ 契约兼容官方响应      │
└─────────────────────────┘                      └──────────────────────┘
```

- API listener 使用 HTTP：Host 进程会清洗 `NODE_EXTRA_CA_CERTS`，无法信任本地自签名证书。
- Authorize listener 使用 HTTPS：桌面端和 Web 端都会校验 `authorize_url.protocol === "https:"`。
- 两个 listener 默认只绑定 `127.0.0.1`。

## 登录状态机

```text
init ──► pending ──(浏览器完成账号密码登录)──► ready ──(poll)──► 客户端落盘
  │          │                            │
  └── 5 分钟 TTL ─────────────────────────┘
```

- 同一个 `flow` 的 `state` 是浏览器回调和 Web 转交的索引。
- `pollToken` 在 `init` 时由客户端生成，`poll` 必须携带同一个 Bearer token。
- `ready` 可以重复轮询；客户端自己负责登录去重。
- flow 过期后 `poll` 返回业务错误码 `3004`，客户端按登录失败收口。

## 接口契约

所有 JSON 响应遵循 `{ code, msg, data }`，成功时 `code === 0`。

### API listener

| 方法 | 路径                                                  | 说明                                                                                                                     |
| ---- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| POST | `/api/v1/oauth/cli/init`                              | Bearer `pollToken`，body `{provider}`；返回 `flow_id`、`authorize_url`、`expires_at`、`server_time`、`poll_interval_sec` |
| GET  | `/api/v1/oauth/cli/poll/:flowId`                      | Bearer `pollToken`；返回 `{status:"pending"}` 或 `{status:"ready", token, user, zai, bigmodel}`                          |
| GET  | `/api/v1/oauth/cli/callback/:provider?code=&state=`   | Web 回调转交入口；确认 `state` 对应的 flow 已完成登录，未完成返回 400                                                    |
| POST | `/api/v1/oauth/token`                                 | body `{provider, code, redirect_uri, state}`；只接受已完成的 flow 或一次性 code，否则 401                                |
| GET  | `/api/v1/oauth/profile`                               | Bearer ZCode JWT；返回 canonical `user.user_id`                                                                          |
| GET  | `/api/oauth/userinfo`                                 | Bearer access token；返回 `sub/name/email`                                                                               |
| POST | `/api/auth/z/login`                                   | body `{token}`；返回 ZAI 业务 `access_token`                                                                             |
| GET  | `/api/biz/customer/getCustomerInfo`                   | Authorization 原始 token；BigModel 资料                                                                                  |
| GET  | `/app/oauth/login?redirect=&code=&state=`             | 登录成功页；只提示登录成功、可以关闭标签页，不拉起 deep link，也不显示跳转按钮                                           |
| GET  | `/remote/v4`、`/cn/share/callback`、`/share/callback` | 302 到 `--web-dev-origin`，让 `dev:web` 回调落到 Vite                                                                    |
| GET  | `/api/v1/client/configs`                              | 公开配置；下发部署链接、能力表、强制更新、手动更新与内置 Provider 配置 URL                                               |
| GET  | `/api/v1/client/scenes`                               | 公开场景配置；未配置 `LOCAL_ACCOUNT_CLIENT_SCENES_FILE` 时返回空数组                                                     |
| GET  | `/feedback`                                           | 内置反馈表单；支持 `title`/`content` 预填；`feedback_token` 关联登录账号                                                 |
| POST | `/api/feedback`                                       | 接收 urlencoded 表单或 JSON；写入 `feedback_submissions`，单 IP 每小时最多 10 次                                         |
| POST | `/api/v1/feedback/link-token`                         | Bearer ZCode JWT；换取 10 分钟短时效 link token，供反馈表单关联账号                                                      |
| GET  | `/api/v1/me/feedback-submissions`                     | Bearer ZCode JWT；返回当前账号的反馈列表与未读状态，最多 50 条                                                           |
| GET  | `/api/v1/me/feedback-notifications`                   | Bearer ZCode JWT；返回当前账号未读反馈状态事件                                                                           |
| POST | `/api/v1/me/feedback-notifications/read`              | Bearer ZCode JWT；body `{ids}`；标记已读并返回更新条数                                                                   |
| GET  | `/help/docs`、`/help/community`                       | 内部使用文档与社区说明                                                                                                   |
| GET  | `/help/terms`、`/help/privacy`                        | 内部使用条款与隐私说明                                                                                                   |
| GET  | `/plugin-marketplace/marketplace.json`                | 内部插件市场目录；未配置目录时返回空 `plugins`                                                                           |
| GET  | `/plugin-marketplace/assets/*`                        | 内部插件静态资源；拒绝路径穿越与 symlink 逃逸                                                                            |
| GET  | `/client-packages/*`                                  | 客户端安装包；账号服务从 MinIO 流式代理，供手动更新提示使用                                                              |
| GET  | `/preinstalled-tools/*`                               | 预装工具内部镜像；从 `LOCAL_ACCOUNT_PREINSTALLED_TOOLS_DIR` 按相对路径提供文件                                           |

`poll` 的 `ready` 形状：

```json
{
  "code": 0,
  "data": {
    "status": "ready",
    "token": "<JWT-shaped zcode token>",
    "user": { "user_id": "local-xxxxxxxxxxxx", "name": "Alice", "email": "..." },
    "zai": { "access_token": "<JWT-shaped access token>" },
    "bigmodel": { "customer_id": "local-xxxxxxxxxxxx", "access_token": "<JWT-shaped token>" }
  }
}
```

### Authorize listener

| 方法     | 路径                             | 说明                                                  |
| -------- | -------------------------------- | ----------------------------------------------------- |
| GET      | `/authorize?flow=&state=`        | 用户名 + 密码登录表单，含“注册账号”入口               |
| POST     | `/authorize`                     | 校验账号密码；成功后完成 flow 并 302                  |
| GET      | `/register?flow=&state=`         | 网页注册表单；带有效 flow 时注册后自动登录            |
| POST     | `/register`                      | 创建账号；成功后完成 flow 或展示成功页                |
| GET/POST | `/login?redirect=&appId=&state=` | BigModel Web 旧入口；校验密码后签发一次性 code 并 302 |

回调地址追加 `code` 和 `state`；BigModel 额外追加 `authCode`。

### Admin listener

管理端页面（默认 4782）复用账号数据的只读/管理能力，详细契约见
[管理后端设计](../admin/local-account-admin-backend.md)：

- `/admin/feedback`：反馈列表、详情与状态流转。
- `/admin/plugin-marketplace`：内部插件市场 manifest 与资源维护。
- `/admin/client-packages`：客户端安装包上传、下载地址与删除；「更新配置」编辑最新版本与下载来源并立即生效。
- `/admin/settings`：保留策略、客户端在线判定、部署链接。

## 用户与 token

- 身份来自 `accounts` 表：`user_id = local-<account.id>`，App 显示名使用 `display_name`。
- token 是 HS256 JWT 形状，使用固定的开发密钥，便于服务重启后继续恢复缓存会话。客户端不校验签名，签名只用于本地调试。
- token 有效期 24 小时，`exp` 供客户端判断本地过期。
- 重置密码或禁用账号只阻止后续登录；已签发 token 在 24 小时内仍可用于恢复缓存会话。

## 账号与登录

### 目标与边界

- 登录改为真实的用户名 + 密码校验，账号持久化在 PostgreSQL。
- 账号支持两种创建方式：保留的 CLI 脚本，以及本地授权页的网页注册。
- 未完成登录不能换取 token，关闭当前“任意 state 都能换 token”的漏洞。
- 仍然是本地开发服务，不引入短信、第三方 OAuth、网页自助找回密码、多租户或权限模型。

### 数据库

- 引擎：PostgreSQL，驱动使用 `pg`（node-postgres），作为 root devDependency 引入。
- 连接：`LOCAL_ACCOUNT_DATABASE_URL`，例如 `postgres://zcode:zcode@127.0.0.1:5432/zcode_local_account`；也可用 `--database-url` 传入。读取顺序为 CLI 参数 > 进程环境变量 > 仓库根 `.env.local` / `.env.development.local`。
- schema 脚本必须保留在仓库：`scripts/local-account-service/schema.sql`。
- `pnpm dev:local-account:db:init` 执行 schema；`pnpm dev:local-account` 启动时也会执行一次（幂等）。数据库本身需要提前创建。
- 本地 PostgreSQL 示例（Docker）：

```bash
docker run --name zcode-local-account-pg \
  -e POSTGRES_USER=zcode -e POSTGRES_PASSWORD=zcode \
  -e POSTGRES_DB=zcode_local_account -p 5432:5432 -d postgres:16
```

```sql
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT,
  password_algo TEXT NOT NULL DEFAULT 'scrypt',
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_params JSONB NOT NULL,
  disabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_username ON accounts (username);

CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT INTO schema_meta (key, value) VALUES ('schema_version', '2')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
```

- `username` 统一 trim + 小写后存储和查询；`display_name` 保留用户可见写法；`email` 可选。
- `id` 由 Node 生成随机 16 字节 hex；App 侧 `user.user_id` 为 `local-<id>`。
- `password_params` 存 JSONB，例如 `{"N":16384,"r":8,"p":1,"keylen":64}`，便于以后调整参数。
- 日志和错误信息不得输出密码、hash 或 salt。
- 当前为 schema v8：在同一份 `schema.sql` 中幂等创建管理面表（RBAC、组织、模型配置、额度、用量、审计等）、反馈表 `feedback_submissions`、反馈附件表 `feedback_attachments`、反馈状态事件表 `feedback_status_events`、插件包表 `plugin_packages` 与客户端安装包校验值缓存表 `client_package_metadata`，并增加反馈管理与内部插件市场权限；详见 [管理后端设计](../admin/local-account-admin-backend.md)。
- 以后加列时在 `scripts/local-account-service/migrations/` 增加编号 SQL，并按 `schema_version` 顺序应用。

### 密码存储与校验

- 使用 Node 内置 `crypto.scrypt`：随机 16 字节 salt，N=16384、r=8、p=1、keylen=64，输出 base64url。
- 校验使用 `timingSafeEqual`；用户名不存在时也执行一次等价 scrypt，避免通过响应时间枚举账号。
- 密码长度 8–256；用户名允许 `a-z0-9._-`，长度 1–64。
- 重置密码、禁用账号、强制下线会递增 `accounts.token_version`；`/api/v1/me`、`/api/v1/me/quota`、`/api/v1/client/config`、`/api/v1/gateway/token`、`/api/v1/usage/report` 会校验 token 中的 `tv`，旧 token 立即返回 401。旧版 OAuth/profile 接口仍按 24 小时过期处理。

### 账号脚本（保留）

```bash
pnpm dev:local-account:db:init
pnpm dev:local-account:user add --username alice --name "Alice"
pnpm dev:local-account:user add --username admin --name "Admin" --role admin
pnpm dev:local-account:user list
pnpm dev:local-account:user roles
pnpm dev:local-account:user grant-role --username alice --role manager
pnpm dev:local-account:user revoke-role --username alice --role manager
pnpm dev:local-account:user reset-password --username alice
pnpm dev:local-account:user disable --username alice
pnpm dev:local-account:user enable --username alice
```

- `add` / `reset-password` 默认在终端隐藏输入并二次确认；自动化可用 `--password` 或 `LOCAL_ACCOUNT_PASSWORD`，并提示可能进入 shell history。
- `add --role` 支持逗号分隔多个角色；首个管理员使用 `--role admin` 创建。
- `list` 输出 id、username、display_name、角色、disabled、last_login_at、created_at，不输出任何密码材料。
- 脚本文件：`scripts/local-account-service/db.mjs`（连接/初始化/CRUD）、`db-cli.mjs`（init）、`accounts-cli.mjs`（用户与角色管理）。
- CLI 和网页注册共用同一个 `createAccount()`，避免两套写入规则。

### 启动顺序（推荐）

前置条件：

- Node 版本必须为 `>=24`，以仓库根 `mise.toml` 为准（当前 `24.14.0`）。可用 `mise install`，或把已安装的 Node 24 放到 PATH 前面：
  ```bash
  export PATH="$HOME/.node/24.14.0/bin:$PATH"
  node -v
  ```
- PostgreSQL 已启动，仓库根 `.env.development.local` 已配置 `LOCAL_ACCOUNT_DATABASE_URL`。

1. 初始化 schema（可重复执行）：

```bash
pnpm dev:local-account:db:init
```

2. 首次创建管理员（只需执行一次）：

```bash
pnpm dev:local-account:user add --username admin --name "Admin" --role admin
```

3. 启动账号服务与客户端，二选一：

```bash
# 方式 A：两个终端
# 终端 1
pnpm dev:local-account
# 终端 2
pnpm dev:desktop:test:local-account
# 或
pnpm dev:web:local-account
```

```bash
# 方式 B：一条命令自动按顺序启动
pnpm dev:local-account:stack          # 默认桌面端
pnpm dev:local-account:stack:desktop
pnpm dev:local-account:stack:web
```

`dev:local-account:stack:*` 的顺序固定为：`db:init` → 账号服务 → `/health` 通过 → 客户端；`Ctrl+C` 会同时停止账号服务和客户端。脚本实现见 [dev-local-account-stack.sh](../../scripts/dev-local-account-stack.sh)。

```bash
# 方式 C：后台管理脚本（启动前自动清理旧实例与端口占用）
pnpm dev:stack:start:desktop   # 本地账号服务 + 桌面客户端
pnpm dev:stack:start:web       # 本地账号服务 + Web
pnpm dev:stack:stop            # 停止账号服务、客户端和固定端口占用
pnpm dev:stack:restart:web     # 停止后重新启动 Web
pnpm dev:stack:status          # 查看进程、端口、健康检查与日志路径
```

后台脚本把 PID 写入 `.local-account/dev-stack.pid`，日志写入 `.local-account/logs/dev-stack-<target>.log`；`start` 会先停止由脚本启动的实例，并清理 4743/4780/4782/5173/5174 上残留的开发进程。实现见 [dev-local-account-ctl.sh](../../scripts/dev-local-account-ctl.sh)。

4. 访问地址：

- Client API：`http://127.0.0.1:4780`
- Authorize：`https://127.0.0.1:4743`
- Admin：`https://127.0.0.1:4782/admin`（自签名证书首次需手动信任）
- 网关：`http://127.0.0.1:4780/gateway/v1`

默认端口被占用时，可给 `pnpm dev:local-account` 传 `--api-port`、`--authorize-port`、`--admin-port`；一键脚本使用默认端口，端口占用会直接失败并提示查看日志。只需要旧登录流程时可传 `--no-admin` 关闭管理端与网关。

### 其他环境的启动命令与顺序

账号服务本身不区分产品环境，所有环境共用同一份 PostgreSQL 和同一组端口。固定顺序为：`db:init` → 创建首个管理员（仅首次）→ `pnpm dev:local-account` → `/health` 通过 → 启动对应客户端。上一节的第 1、2 步和账号服务命令在所有环境都相同，区别只在启动客户端时的入口和注入的 `ZCODE_ENV`。

这里的 test / production 指 `ZCODE_ENV` 产品环境；production 仍要求未打包的本地开发运行形态，不是发布包，也不是线上部署。

| 环境                                 | 客户端入口                                                           | 账号服务地址注入                        | 说明                                     |
| ------------------------------------ | -------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------- |
| 测试环境（test）                     | `pnpm dev:desktop:test:local-account` / `pnpm dev:web:local-account` | 包裹命令自动注入并检查 `/health`        | 默认联调方式，见上一节                   |
| 正式环境（production，桌面开发态）   | `pnpm dev:desktop`                                                   | 手动导出或写入 `.env.development.local` | 没有包裹命令，需要自己确认 `/health`     |
| 正式环境（production，Web 构建产物） | `vite build` + `vite preview`                                        | 构建和 preview 两个终端都要注入         | 还要同时启动 `@zcode/server`             |
| 发布安装包（Preview / 正式包）       | 不支持                                                               | —                                       | 安装包不读取 `.env*`，本服务不进入发布包 |

#### 桌面端 production 环境

`pnpm dev:desktop`（等价 `pnpm dev:desktop:prod`）固定设置 `ZCODE_ENV=production`，仍然是未打包的本地开发运行形态。产品环境由启动命令决定，导出 `ZCODE_ENV` 不会改变桌面端入口。

1. 终端 1 启动账号服务；schema 和首个管理员按上一节先准备好。

```bash
pnpm dev:local-account
```

2. 终端 2 确认服务已就绪。

```bash
curl -fsS http://127.0.0.1:4780/health
```

3. 终端 2 注入账号服务地址。下面是账号服务启动时打印的变量清单，也可以直接写入 `.env.development.local`（桌面端 Host 和 Vite 开发服务器都会读取该文件）。

```bash
export ZCODE_BASE_URL=http://127.0.0.1:4780
export ZCODE_TEST_BASE_URL=http://127.0.0.1:4780
export ZAI_OAUTH_CLIENT_ID=local-account
export ZAI_OAUTH_AUTHORIZE_URL=https://127.0.0.1:4743/authorize
export ZAI_OAUTH_USERINFO_URL=http://127.0.0.1:4780/api/oauth/userinfo
export ZAI_BUSINESS_BASE_URL=http://127.0.0.1:4780
export ZAI_BUSINESS_LOGIN_URL=http://127.0.0.1:4780/api/auth/z/login
export BIGMODEL_OAUTH_AUTHORIZE_URL=https://127.0.0.1:4743/login
export BIGMODEL_OAUTH_USERINFO_URL=http://127.0.0.1:4780/api/biz/customer/getCustomerInfo
export BIGMODEL_API_BASE_URL=http://127.0.0.1:4780
```

4. 终端 2 启动桌面端。

```bash
pnpm dev:desktop
```

需要 Agent bytecode 时改用 `pnpm dev:desktop:bytecode`，账号服务变量相同。

注意：

- 不要用 `pnpm dev:desktop:test:local-account` 验证 production，该命令固定启动 test 环境。
- `ZCODE_BASE_URL` 等显式变量优先于 production 默认地址，因此正式环境同样会走本地账号服务。
- 应用里已登录官方账号时先退出登录，避免启动恢复优先读取本地缓存会话。

#### Web 生产构建与预览

日常 Web 联调继续用 `pnpm dev:web:local-account`。如果只是让 Web 开发服务器使用 production 产品环境，可以 `ZCODE_ENV=production pnpm dev:web:local-account`。只有需要验证 `vite build` 产物时才按下面顺序启动；构建产物里的 endpoint、回调地址和 BigModel 授权地址在构建时写入，`/api/v1/oauth/*` 又是同源相对路径，所以构建、preview 和账号服务必须使用同一组变量。

1. 终端 1 启动账号服务，并把 Web 回调指向 preview 端口。

```bash
pnpm dev:local-account --web-dev-origin http://localhost:4173
```

2. 终端 2 执行「桌面端 production 环境」第 3 步的 `export`，然后构建 Web。

```bash
ZCODE_ENV=production pnpm --filter @zcode/web build
```

3. 终端 3 启动本地 `@zcode/server`，提供页面需要的 `/api`、`/ws`。

```bash
pnpm dev:server
```

4. 终端 2 保持同一组变量，启动 preview。

```bash
ZCODE_ENV=production pnpm --filter @zcode/web exec vite preview --port 4173 --strictPort
```

5. 打开 `http://localhost:4173/remote/v4`，用账号服务里的用户名和密码登录。

说明：

- preview 复用 `packages/web/vite.config.ts` 的 `server.proxy`：`/api/v1/oauth` 指向 `ZCODE_BASE_URL`，`/api` 和 `/ws` 指向本地 `@zcode/server`。
- `--web-dev-origin` 必须与浏览器访问的 preview origin 完全一致（例如都用 `http://localhost:4173`）；账号服务收到 `/remote/v4`、`/share/callback` 后会 302 到该地址。
- 这里只验证登录闭环；relay、远控、分享等官方接口不在本服务范围（见“非目标”）。

#### 发布安装包（私有化构建）

支持。桌面安装包与 Web 产物都不读取 `.env`，控制面地址必须在构建期注入：

```bash
export ZCODE_ENV=production
export ZCODE_DEPLOYMENT_MODE=private
export ZCODE_BASE_URL=http://zcode.intranet:8080

pnpm bundle:desktop -- --os mac
pnpm --filter @zcode/web build
```

- 私有化构建只保留自建账号登录，并可通过 `ZCODE_ALLOW_INSECURE_AUTHORIZE=1` 允许 HTTP 授权页。
- `@zcode/web` 产物需要与账号服务、`@zcode/server` 通过同一公开 origin 反向代理；Web 构建期注入的地址无法在运行时修改。
- 开发脚本 `scripts/dev-local-account-service.mjs` 默认只监听 loopback、使用自签名证书和固定开发密钥；私有化部署用 `--host <局域网地址>` 暴露服务，但脚本本身不随产物分发。
- 完整配置、控制面拓扑、三平台安装包与 Web 构建/验收见 [私有化部署构建](../private-deployment.md)。

需要在 production 产品环境下调试本地登录时，仍建议使用 `pnpm dev:desktop`，避免反复打包。

### 网页注册

- 授权页增加“注册账号”入口，链接携带当前 `flow`、`state`、`redirect_uri` / `redirect`。
- `GET /register` 渲染用户名、显示名、密码、确认密码表单。
- `POST /register` 校验：
  - 用户名格式合法且未占用（依赖数据库唯一索引）；
  - 密码长度 8–256 且两次输入一致；
  - 显示名 1–80，缺省使用用户名。
- 注册成功：
  - 如果请求携带有效 flow/state，直接完成该 flow 并 302 回调，实现“注册后即登录”；
  - 否则展示成功页，提示回到 ZCode 重新发起登录。
- 注册失败：回到表单并显示具体原因（用户名已存在、密码不一致等），不回显密码。
- 注册限流：同一来源 IP 每小时最多 10 次，内存计数，服务重启重置。

### 登录流程

- `GET /authorize` 渲染用户名 + 密码表单和“注册账号”链接，隐藏字段保留 `flow`、`state`、`redirect_uri` / `redirect`。
- `POST /authorize` 校验账号密码：
  - 成功：`flow` 标记 ready，身份取数据库中的 `id` / `display_name`，然后 302 回调。
  - 失败：返回同一表单并显示统一错误“用户名或密码错误”，flow 保持 pending，可重试。
  - 账号禁用：返回同样错误，不区分“账号不存在”和“密码错误”。
- 失败限流：同一 username + 来源 IP 在 5 分钟内失败 5 次后拒绝尝试，成功登录后清零；计数只在内存中，服务重启即重置。
- 启动参数不再包含 `--name` / `--auto` / `--interactive`；账号信息全部来自数据库。
- BigModel 旧 `/login` 入口同样校验用户名密码；成功后生成一次性 code（内存保存，5 分钟 TTL），再 302 回 `redirect`。
- `POST /api/v1/oauth/token` 只接受两类凭证：
  - 已知 flow 的 `state` 或该 flow 签发的 `code`（polling / deep link 路径）；
  - 登录成功后签发的一次性 `code`（BigModel 旧入口）。
- 其他情况一律 401，不再返回默认 token。

### 兼容与迁移

- 旧 mock 模式写入的缓存会话在 token 过期前仍可恢复；如需立即切换，退出登录后重新登录。
- 旧的 `--name` / `--auto` / `--interactive` 启动参数已删除；首次使用先创建数据库、执行 `db:init`，再通过 CLI 或网页注册账号。
- 没有账号时，登录页保留“注册账号”入口；启动日志打印 `db:init` 和 `user add` 命令。
- PostgreSQL 连接失败时启动立即报错，不进入只读降级状态。

### 测试策略

- HTTP/OAuth 流程测试注入内存 `AccountStore`，不依赖真实 PostgreSQL。
- 数据库集成测试仅在设置 `LOCAL_ACCOUNT_TEST_DATABASE_URL` 时运行：执行 `schema.sql`，覆盖创建、查询、禁用、重置密码和唯一索引冲突；未设置时标记为跳过。
- 管理后端纯函数测试（模型配置校验、SSE 用量解析、配额、加密、权限）始终运行；管理 API/网关集成测试同样由 `LOCAL_ACCOUNT_TEST_DATABASE_URL` 门控。
- 密码 hash/verify 使用纯函数测试，不连接数据库。

### 验收场景

1. `pnpm dev:local-account:db:init` 连续执行两次成功，`accounts` / `schema_meta` 表存在。
2. `user add --username alice` 二次输入密码；数据库只存在 salt 和 hash，不存在明文。
3. 网页注册新账号后可以直接登录；重复用户名返回明确错误。
4. 启动 `dev:local-account` 和 `dev:web:local-account`，错误密码停留在表单并提示统一错误。
5. 正确密码登录成功，App 显示账号的 `display_name`。
6. 禁用账号后无法登录；启用后恢复。
7. 同一账号 5 次失败后进入限流，窗口结束后可重试。
8. 未知 `state` 或 `code` 调用 `/api/v1/oauth/token` 返回 401。
9. 重启服务后账号仍可登录；重置密码后旧密码失败、新密码成功。
10. `user list` 不输出密码、hash、salt。
11. Web 登录完成页只提示登录成功、可以关闭标签页；不会拉起桌面端，也不显示返回按钮；桌面端继续通过 poll 完成登录。
12. 用 `user add --role admin` 创建的管理员可以登录 Admin listener；普通账号登录管理端返回 401。
13. 管理端禁用用户或强制下线后，旧 ZCode JWT 和已签发 gateway token 立即失效。

## 配置

### PostgreSQL 连接

本地账号服务使用独立的 PostgreSQL 数据库。先创建数据库，再初始化表：

```bash
docker run --name zcode-local-account-pg \
  -e POSTGRES_USER=zcode -e POSTGRES_PASSWORD=zcode \
  -e POSTGRES_DB=zcode_local_account -p 5432:5432 -d postgres:16

# 本机已有 PostgreSQL 时也可以直接创建数据库
# createdb zcode_local_account

# 写入 .env.development.local（服务会读取），或导出到 shell
export LOCAL_ACCOUNT_DATABASE_URL=postgres://zcode:zcode@127.0.0.1:5432/zcode_local_account

pnpm dev:local-account:db:init
```

- 连接读取顺序：`--database-url` > 进程环境变量 > 仓库根 `.env.local` / `.env.development.local`。
- 当前开发机已把 `LOCAL_ACCOUNT_DATABASE_URL` 写入仓库根 `.env.development.local`，启动 `pnpm dev:local-account` 不需要再 export。
- 启动 `pnpm dev:local-account` 时也会幂等执行 `schema.sql`；首次仍建议先手动跑 `db:init`。
- 没有账号时用 `pnpm dev:local-account:user add ...` 或登录页的“注册账号”创建。

推荐两个终端，用启动脚本启动：

```bash
# 终端 1
pnpm dev:local-account

# 终端 2（二选一）
pnpm dev:desktop:test:local-account
pnpm dev:web:local-account
```

### 这里的“包裹命令”是什么

“包裹”指一个很小的启动脚本 [dev-local-account-app.mjs](../../scripts/dev-local-account-app.mjs)，不是新框架，也不会修改 `dev:web` / `dev:desktop:test` 本身。`package.json` 把两个新命令映射到它：

```json
"dev:web:local-account": "node scripts/dev-local-account-app.mjs web",
"dev:desktop:test:local-account": "node scripts/dev-local-account-app.mjs desktop"
```

执行 `pnpm dev:web:local-account` 时，脚本只做三件事：

1. 检查 `http://127.0.0.1:4780/health`，账号服务没启动就直接报错退出。
2. 把账号服务地址注入子进程环境。
3. 原样启动 `pnpm dev:web`；桌面端则原样启动 `node scripts/dev-desktop-env.mjs test`。

```text
pnpm dev:web:local-account
  └─ node scripts/dev-local-account-app.mjs web
       ├─ health check: http://127.0.0.1:4780/health
       ├─ 注入 ZCODE_BASE_URL / ZAI_OAUTH_* / BIGMODEL_*
       └─ spawn: pnpm dev:web
                    ├─ @zcode/server dev   ← OAuth 在这里执行，读取注入的环境变量
                    └─ @zcode/web dev      ← Vite 代理也指向本地
```

它等价于手动执行：

```bash
export ZCODE_BASE_URL=http://127.0.0.1:4780
export ZCODE_TEST_BASE_URL=http://127.0.0.1:4780
export ZAI_OAUTH_AUTHORIZE_URL=https://127.0.0.1:4743/authorize
# ...其余变量见下方
pnpm dev:web
```

只看注入内容而不启动：

```bash
node scripts/dev-local-account-app.mjs web --dry-run
```

### 为什么 dev:web 需要启动脚本

`dev:web` 的 OAuth 在本地 `@zcode/server` 进程里执行，该进程不读取 `.env` 文件；因此只创建 `.env.development.local` 对 `dev:web` 无效，必须使用启动脚本或在启动前把变量导出到 shell。桌面端的 Host 会读取 `.env.development.local`，直接写文件也可以：

```env
ZCODE_BASE_URL=http://127.0.0.1:4780
ZCODE_TEST_BASE_URL=http://127.0.0.1:4780
ZAI_OAUTH_CLIENT_ID=local-account
ZAI_OAUTH_AUTHORIZE_URL=https://127.0.0.1:4743/authorize
ZAI_OAUTH_USERINFO_URL=http://127.0.0.1:4780/api/oauth/userinfo
ZAI_BUSINESS_BASE_URL=http://127.0.0.1:4780
ZAI_BUSINESS_LOGIN_URL=http://127.0.0.1:4780/api/auth/z/login
BIGMODEL_OAUTH_AUTHORIZE_URL=https://127.0.0.1:4743/login
BIGMODEL_OAUTH_USERINFO_URL=http://127.0.0.1:4780/api/biz/customer/getCustomerInfo
BIGMODEL_API_BASE_URL=http://127.0.0.1:4780
```

- 证书默认生成在 `.local-account/`。浏览器首次访问 `https://127.0.0.1:4743` 需要信任自签名证书；安装了 `mkcert` 时会自动生成受信任证书。
- 登录成功页不会自动拉起 `zcode://`，也没有跳转按钮。Web 原标签页已经完成登录；桌面端继续通过 poll 完成登录。
- 修改环境变量后必须重启桌面端或 Web dev server。
- 如果当前已经登录官方账号，先退出登录；启动恢复会优先读取本地缓存会话，不会自动改走新服务。
- 端口可用 `--api-port` / `--authorize-port` 修改；启动脚本按默认端口检查服务。

### 关于登录页文案和账号

App 的登录入口页是静态 UI，始终显示“登录 Z.AI”和“浏览器授权登录”，它不代表当前实际使用的认证服务。点击按钮后浏览器打开的**本地授权页**才是本服务，显示用户名 + 密码表单和“注册账号”入口；登录身份来自 PostgreSQL 中的账号记录。

## 安全边界

- 只绑定 loopback；使用本地账号密码认证、scrypt 哈希、内存限流和 PostgreSQL 持久化。
- API listener 仍使用 HTTP，供本地 Host/Server 调用；Authorize listener 使用自签名 HTTPS。没有 TLS 客户端校验、IP 白名单或公网防护。
- 固定 token 密钥和自签名证书只允许出现在本地开发；不要把本服务部署到共享网络或生产环境。
- 密码、hash、salt 不写入日志；token 有效期 24 小时。

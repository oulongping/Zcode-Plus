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
| `ZCODE_AUTO_UPDATE`              | 关闭       | 私有化构建显式设为 `1` 时启用自建 feed 自动更新；需完成签名     |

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

### 5.3 营销与更新

- 私有化模式不挂载 Rewards / 营销触达 Provider，不请求官方营销资源。
- 自动更新判定沿用 `ZCODE_PRODUCT_FLAVOR === "production" && ZCODE_AUTO_UPDATE_ENABLED`。私有化默认
  关闭；显式设置 `ZCODE_AUTO_UPDATE=1` 并完成签名后，客户端改为请求
  `${ZCODE_BASE_URL}/client-updates/<platform>-<arch>/latest*.yml`，由账号服务按管理端配置生成 feed。
  发现新版本后点击一次即自动下载、安装并重启，重启后展示本次更新日志。
- 未启用自动更新（或某平台未配置自动更新安装包）时继续使用手动更新提示：
  `/api/v1/client/configs` 下发 `clientUpdate`（最新版本与下载地址），客户端启动 5 秒后检查一次、
  之后每 4 小时轮询；发现更高版本时弹窗提示，用户选择后由系统浏览器打开安装包地址，再手动安装。
  帮助菜单「检查更新」在自动更新关闭时也走同一检查。
- 安装包可以直接上传到账号服务已连接的对象存储，账号服务通过 `/client-packages/*` 流式代理下载
  （`LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY*`）；也可以继续配置外部静态地址
  （`LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL*`，优先于对象键）。客户端不接触 MinIO 地址与凭据。
- 自动更新的 macOS 产物必须是签名并公证的 `.zip`，Windows 必须是 Authenticode 签名的 NSIS `.exe`，
  Linux 只有 `.AppImage` 参与自更新。未签名时构建脚本 fail-closed。
- 自动更新实现、feed 格式与管理端字段见 [私有化客户端自动更新](desktop/private-auto-update.md)；
  手动链路见 [桌面手动更新提示](desktop/manual-client-update.md)。

### 5.4 官方依赖收口

私有化构建以「不请求官方域名」为默认，而不是把官方地址逐个写死。当前规则：

| 能力                                      | 官方构建 | 私有化默认 | 说明                                                                                                           |
| ----------------------------------------- | -------- | ---------- | -------------------------------------------------------------------------------------------------------------- |
| 会话分享                                  | 可用     | 关闭       | 自建分享服务未实现前隐藏入口                                                                                   |
| 语音输入                                  | 可用     | 关闭       | 自建 ASR 未实现前隐藏入口                                                                                      |
| 反馈中心                                  | 可用     | 关闭       | 自建账号服务提供 `/feedback`；运行时 `deploymentLinks.feedbackUrl` 优先，构建期 `VITE_ZCODE_FEEDBACK_URL` 兜底 |
| 手机 / Web 远控                           | 可用     | 关闭       | 自建 relay 未实现前隐藏入口                                                                                    |
| 插件商店目录                              | 可用     | 关闭       | 已安装插件仍可在设置页管理                                                                                     |
| Sites 部署 / 官方搜图                     | 可用     | 关闭       | 不默认启用对应官方插件                                                                                         |
| Coding Plan / 用量 / Highspeed / 闲时任务 | 可用     | 关闭       | 依赖官方账号权益，无法自建                                                                                     |
| Rewards / 营销                            | 可用     | 关闭       | 私有化不挂载                                                                                                   |
| 产品文档 / 社区 / 登录协议外链            | 可用     | 关闭       | 优先使用自建 `/api/v1/client/configs` 下发的 `deploymentLinks`；`VITE_ZCODE_*` 作为构建期兜底                  |

配置优先级：

1. 自建控制面下发的 `/api/v1/client/configs`。
2. 构建期配置。
3. 代码默认值（按部署形态区分）。

帮助、社区、反馈、协议、隐私链接已接入第 1 项：local-account-service 返回的
`data.configs.deploymentLinks` 在运行时覆盖构建期 `VITE_ZCODE_*`；接口失败或字段缺失时继续使用
构建期值。`data.configs.deploymentCapabilities` 继续覆盖自建服务真实提供的能力
（插件市场、产品文档、社区、登录协议页）；分享、语音、远控、Sites、官方搜图、Coding Plan、
Rewards、营销仍由构建期部署形态决定。

私有化默认值由 `packages/shared/src/deployment-capabilities/` 提供；当前 UI 通过能力表隐藏入口，Host / CLI 的强制拒绝仍需按 TODO 补齐，不能只藏 UI。

### 5.5 插件市场与图标

- 官方市场地址、官方插件图标地址不再由业务代码直接写死；统一通过 `resolveDefaultPluginMarketplaces()` 和 `resolvePluginAssetsBaseUrl()` 解析。
- 私有化未配置 `ZCODE_PLUGIN_MARKETPLACE_URL` 时不登记默认官方市场，插件设置页只保留已安装插件管理。
- 私有化未配置 `ZCODE_PLUGIN_ASSETS_BASE_URL` 时不生成官方图标 URL，UI 使用默认图标或本地资源降级。
- 内部市场必须使用独立 marketplace id，不复用 `zcode-plugins-official` 的官方信任与内置分片语义。
- `zcode-site`、`image-search` 在私有化模式下不进入默认启用集合。

### 5.6 自建帮助、反馈与插件市场资源

local-account-service 的 API listener 提供第一批内部资源，桌面端和 Web 共用：

| 路由                                          | 说明                                                                                |
| --------------------------------------------- | ----------------------------------------------------------------------------------- |
| `GET /api/v1/client/configs`                  | 下发部署链接、运行时能力表、强制更新下限、手动更新信息与内置 Provider 配置 URL      |
| `GET /api/v1/client/scenes`                   | 客户端场景配置；从 `LOCAL_ACCOUNT_CLIENT_SCENES_FILE` 读取，未配置时返回空数组      |
| `GET /feedback`                               | 内置反馈表单；支持 `title`/`content` 预填；可带 `feedback_token` 关联登录账号       |
| `POST /api/feedback`                          | 接收表单（urlencoded）或 JSON；写入 `feedback_submissions`，按来源 IP 限流          |
| `POST /api/v1/feedback/link-token`            | 已登录客户端换取 10 分钟短时效 link token，用于反馈表单关联账号（JWT 只走请求头）   |
| `GET /api/v1/me/feedback-notifications`       | 返回当前账号未读的反馈状态事件，供客户端轮询                                        |
| `GET /api/v1/me/feedback-submissions`         | 当前账号的反馈列表（标题、类型、状态、更新时间、未读标记），最多 50 条              |
| `POST /api/v1/me/feedback-notifications/read` | 标记反馈状态事件已读；请求体 `{ids:[...]}`                                          |
| `GET /help/docs`、`/help/docs/<slug>`         | 官方中文文档快照首页与单篇文档；见 5.7                                              |
| `GET /help/docs/assets/<path>`                | 文档正文的本地图片/视频；拒绝路径穿越与 symlink 逃逸                                |
| `GET /help/community`                         | 内部社区说明                                                                        |
| `GET /help/terms`、`/help/privacy`            | 内部使用条款与隐私说明                                                              |
| `POST /api/feedback/attachments`              | 反馈截图/日志/zip 上传到 MinIO；元数据写 `feedback_attachments`，单 IP 每小时 20 次 |
| `GET /plugin-marketplace/marketplace.json`    | 内部插件市场目录；未配置目录时返回空 `plugins`                                      |
| `GET /plugin-marketplace/assets/{path}`       | 内部插件图标等静态资源，按扩展名返回 MIME，拒绝路径穿越与 symlink 逃逸              |
| `GET /plugin-packages/{key}`                  | 从 MinIO 代理下载内部插件 zip，供 marketplace.json 的 source.url 使用               |
| `GET /client-packages/{path}`                 | 从 MinIO 代理下载客户端安装包；手动更新提示使用该地址                               |
| `GET /preinstalled-tools/{path}`              | 预装工具内部镜像；从 `LOCAL_ACCOUNT_PREINSTALLED_TOOLS_DIR` 读取，支持 tar.gz/zip   |

反馈状态通知流程：

1. 客户端打开反馈页前调用 `POST /api/v1/feedback/link-token` 换取短时效 token，并附加到
   `/feedback?kind=...&feedback_token=...`。
2. 反馈提交时服务端校验 token 签名与有效期，写入 `feedback_submissions.account_id`；匿名或
   token 失效时按匿名提交处理，不报错。
3. 管理端更新状态后，仅对已关联账号的反馈写入 `feedback_status_events` 未读事件。
4. 客户端每 60 秒轮询 `GET /api/v1/me/feedback-notifications`，只弹提示并保留未读；
   用户从帮助菜单进入「我的反馈」后展示反馈列表与未读标记，再调用 read 接口标记已读。
   轮询失败静默重试，写状态与 Webhook 推送互不影响。

配置优先级：

1. 管理端「设置 → 部署链接」写入的 `admin_settings.deployment_links`。
2. 环境变量（下表）。
3. API listener 的内置 `/help/*` 与 `/feedback`。

管理端修改后对下一次 `/api/v1/client/configs` 请求生效，不需要重启；客户端配置缓存最长 60 秒。
环境变量只作为兜底。

| 环境变量                                              | 默认                       | 说明                                                            |
| ----------------------------------------------------- | -------------------------- | --------------------------------------------------------------- |
| `LOCAL_ACCOUNT_PUBLIC_ORIGIN`                         | API listener origin        | 生成内置链接使用的公开 origin；走反向代理时设为 Web 公开地址    |
| `LOCAL_ACCOUNT_HELP_DOCS_URL`                         | `${origin}/help/docs`      | 兜底文档链接；必须是 HTTP(S) 绝对地址                           |
| `LOCAL_ACCOUNT_HELP_COMMUNITY_URL`                    | `${origin}/help/community` | 兜底社区链接                                                    |
| `LOCAL_ACCOUNT_HELP_TERMS_URL`                        | `${origin}/help/terms`     | 兜底使用条款链接                                                |
| `LOCAL_ACCOUNT_HELP_PRIVACY_URL`                      | `${origin}/help/privacy`   | 兜底隐私说明链接                                                |
| `LOCAL_ACCOUNT_FEEDBACK_URL`                          | `${origin}/feedback`       | 兜底反馈表单链接                                                |
| `LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_ID`                 | `zcode-plus`               | 内部市场 id；不能使用官方保留 id                                |
| `LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_NAME`               | `内部插件市场`             | 内部市场名称                                                    |
| `LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_DIR`                | 未配置                     | 包含 `marketplace.json` 与 `assets/` 的目录；未配置时返回空市场 |
| `LOCAL_ACCOUNT_TIME_ZONE`                             | 系统时区                   | 管理端用量与日期筛选取值；IANA 时区，如 `Asia/Shanghai`         |
| `LOCAL_ACCOUNT_FORCE_UPDATE_MINIMAL_VERSION`          | 未配置                     | 下发给桌面端的强制更新下限，如 `4.0.0`；非法值忽略              |
| `LOCAL_ACCOUNT_CLIENT_LATEST_VERSION`                 | 未配置                     | 手动更新最新版本，如 `4.2.0`；需配置下载来源才下发              |
| `LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY`                    | 未配置                     | MinIO 对象键；账号服务映射为 `/client-packages/*` 下载地址      |
| `LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL`                   | 未配置                     | 显式外部下载地址；必须是 HTTP(S) 绝对地址，优先于对象键         |
| `LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY_<PLATFORM>_<ARCH>`  | 未配置                     | 平台专属对象键，如 `..._DARWIN_ARM64`；优先于通用对象键         |
| `LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL_<PLATFORM>_<ARCH>` | 未配置                     | 平台专属外部地址；优先于通用配置                                |
| `LOCAL_ACCOUNT_BUILTIN_PROVIDER_CONFIG_URL`           | 未配置                     | 内置 Provider 配置 URL；未配置时客户端使用 bundled 基线         |
| `LOCAL_ACCOUNT_CLIENT_SCENES_FILE`                    | 未配置                     | 场景 JSON 文件；非法或缺失时返回空数组                          |
| `LOCAL_ACCOUNT_PREINSTALLED_TOOLS_DIR`                | 未配置                     | 预装工具归档目录；`/preinstalled-tools/*` 按相对路径提供文件    |

客户端手动更新配置流程：

1. 在管理端 `/admin/client-packages` 上传安装包（单文件上限 500MB）；也可以直接把文件写入
   MinIO 的 `client-packages/` 前缀。上传后列表会展示对象键与下载 URL。
2. 在同一页「更新配置」中填写最新版本，并从已上传列表下拉选择通用/平台安装包，保存后立即生效，
   不需要重启账号服务。平台专属安装包按 `DARWIN_ARM64`、`WIN32_X64` 等平台后缀选择；没有平台
   差异时使用通用安装包。平台名取自客户端的 `platform-arch`，转大写并用下划线，例如
   `darwin-arm64` → `DARWIN_ARM64`。保存时会校验引用的对象仍存在。
   环境变量 `LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY*` 与 `LOCAL_ACCOUNT_CLIENT_LATEST_VERSION` 仍然
   可用，但会被管理端保存的值逐字段覆盖；清空管理端字段即回退环境变量。未配置版本或可用下载
   来源时，`/api/v1/client/configs` 不下发 `clientUpdate`，客户端保持静默。
3. 客户端会拿到 `${LOCAL_ACCOUNT_PUBLIC_ORIGIN}/client-packages/<对象键>` 作为下载地址；如果
   安装包由其他静态服务托管，可填写通用或平台下载 URL，显式 URL 优先于对象键。
4. 验证：

   ```bash
   curl 'http://192.168.1.10:4780/api/v1/client/configs?app_version=4.1.0&platform=darwin-arm64'
   # data.configs.clientUpdate = { latestVersion, downloadUrl }
   curl -I 'http://192.168.1.10:4780/client-packages/ZCode-4.2.0-arm64.dmg'
   # 200；404 表示对象键或文件名不一致
   ```

客户端启动 5 秒后检查一次，之后每 4 小时检查；发现严格更高的版本时弹窗提示，用户点击
“下载更新”由系统浏览器打开安装包地址，再手动安装。该链路不做自动下载、静默安装或签名校验。

对象存储（MinIO / S3 兼容）配置：

| 环境变量           | 默认                    | 说明                                                 |
| ------------------ | ----------------------- | ---------------------------------------------------- |
| `MINIO_ENDPOINT`   | `http://127.0.0.1:9000` | MinIO API 地址；账号服务在服务端访问，不暴露给客户端 |
| `MINIO_ACCESS_KEY` | `minioadmin`            | 访问 Key；生产环境必须替换                           |
| `MINIO_SECRET_KEY` | `minioadmin`            | 访问 Secret；生产环境必须替换                        |
| `MINIO_BUCKET`     | `zcode-private`         | 自动创建；反馈附件、插件包与客户端安装包共用         |
| `MINIO_REGION`     | `us-east-1`             | SigV4 区域                                           |

客户端只访问账号服务的代理路由（`/api/feedback/attachments`、`/plugin-packages/*`、
`/client-packages/*`），不感知 MinIO 地址和凭据。对象存储不可用时，反馈仍可提交文本，附件上传与
插件包/安装包下载返回 503/502。

管理端闭环：

- `/admin/feedback`：按状态 / 类型 / 关键词筛选反馈，查看详情并更新 `open` / `in_progress` / `closed`；
  状态变更写入审计日志；附件从 MinIO 流式下载。
- `/admin/settings` 的「部署链接」卡片：默认只展示账号服务内置 `/help/docs`、`/help/community`、
  `/help/terms`、`/help/privacy` 与 `/feedback` 的当前生效地址，并通过 `/api/v1/client/configs` 下发；
  覆盖表单折叠在「高级」中，仅在需要替换为内部文档站或外部系统时使用（仍支持环境变量兜底）。
- `/admin/settings` 的「反馈通知」卡片：配置飞书/企业微信机器人或通用 JSON Webhook，新反馈异步推送。
- `/admin/plugin-marketplace`：维护内部插件目录、草稿与发布记录；导入 zip 时服务端读取真实
  清单并校验名称、版本、路径与大小，失败返回可定位的错误；上传/删除图标与 `icon-sources.json`
  （单个资源上限 2MB）；插件包上传到 MinIO（上限 50MB，自动计算 sha256 并缓存校验结果）。
  目录编辑写入 `marketplace.draft.json`，发布后覆盖 `marketplace.json` 并追加
  `marketplace.history.json`；客户端始终只读取正式目录。
- `/admin/client-packages`：上传/删除客户端安装包到 MinIO `client-packages/`（单个文件上限 500MB），
  列表展示对象键、大小与下载 URL；把对象键填入 `LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY*` 后客户端即可收到更新提示。

插件市场目录约定：

```
<LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_DIR>/
  marketplace.json            # 客户端读取的正式目录
  marketplace.draft.json      # 管理端待发布草稿；发布后删除
  marketplace.history.json    # 最近 50 次发布修订；不对外提供
  plugin-package-checks.json  # 插件包最近校验结果；不对外提供
  assets/                     # 图标、icon-sources.json 等
    icon-sources.json
    <plugin>/<file>.png
```

客户端侧仍需把 `ZCODE_PLUGIN_MARKETPLACE_URL` 指向
`${LOCAL_ACCOUNT_PUBLIC_ORIGIN || ZCODE_BASE_URL}/plugin-marketplace/marketplace.json`，
把 `ZCODE_PLUGIN_ASSETS_BASE_URL` 指向 `${...}/plugin-marketplace/assets`。
`LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_ID` 必须与客户端 `ZCODE_PLUGIN_MARKETPLACE_ID` 一致；
服务端会把目录文件的 `name` 统一改写成该 id，避免误用官方保留 id。
大体积插件包和预装工具仍建议使用独立静态文件服务或对象存储，不放进账号服务进程。

反馈表字段：`kind`、`title`、`content`、`contact`、`locale`、`page_url`、`app_version`、
`platform`、`ip`、`status`、`created_at`、`updated_at`。内容长度限制 4000 字符，单 IP 每小时最多
10 次提交；表单和 JSON 共用同一份校验。管理端更新状态时同步写入 `updated_at` 与审计日志。
附件元数据在 `feedback_attachments`：提交前按 `draft_id` 暂存，提交时关联到反馈；文件本体在 MinIO。

### 5.7 官方文档快照

内置帮助菜单的「使用文档」由仓库内提交的 ZCode 官方中文文档快照渲染，运行时不访问官方站点：

- 来源：`https://zcode.z.ai/cn/docs`，同步官方侧边栏中的中文页面（跳过欢迎页
  `ZCode for GLM-5.4`），并补抓正文链接到但侧边栏未列出的页面（当前 28 篇，含 `linux-wsl`）。
- 生成：`pnpm sync:help-docs` 重新拉取并覆盖快照；同步脚本负责正文抽取、去噪、链接改写和媒体下载。
- 快照目录 `scripts/local-account-service/help-docs/`：
  - `index.json`：分组、页面顺序、标题与同步时间；
  - `pages/<slug>.html`：只保留 `<article data-app-content-body>` 正文，移除脚本、样式、复制按钮
    与事件属性，保留标题 `id` 供锚点跳转；
  - `assets/`：正文图片、视频与 poster，使用本地相对路径，不依赖官方 CDN。
- 路由行为：
  - `GET /help/docs`：文档首页，默认渲染目录第一篇（`install`）；
  - `GET /help/docs/<slug>`：单篇文档，带分组侧边栏与上一篇/下一篇；
  - `GET /help/docs/assets/<path>`：按扩展名返回 MIME，拒绝路径穿越与 symlink 逃逸；
  - 快照缺失时 `/help/docs` 回退到原内置占位页，未知 slug 返回 404。
- 链接规则：正文里的 `/cn/docs/<slug>` 改写为 `/help/docs/<slug>`；其他 `/cn/*` 与站外链接保留为
  官方绝对地址；正文图片和视频必须下载到本地，同步失败时脚本报告失败 URL 并保留原地址。
- 更新流程：运行同步脚本 → 检查 `help-docs/` diff → 提交快照。页面与 `index.json` 均按请求读取，
  替换快照后刷新即可生效，不需要重启账号服务。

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
  ├── /api/v1/client/configs → local account service 4780
  ├── /api/v1/gateway/token  → local account service 4780
  ├── /api/v1/usage/report   → local account service 4780
  ├── /api/feedback          → local account service 4780
  ├── /feedback              → local account service 4780
  ├── /help/*                → local account service 4780
  ├── /plugin-marketplace/*  → local account service 4780
  ├── /client-packages/*     → local account service 4780（客户端安装包）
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
LOCAL_ACCOUNT_PUBLIC_ORIGIN=http://zcode.intranet:8080 \
LOCAL_ACCOUNT_CERT_DIR=/var/lib/zcode-local-account \
./scripts/deploy/run-local-account-service.sh

# 3. ZCode Web 服务端
pnpm --filter @zcode/server build
ZCODE_ENV=production ZCODE_BASE_URL=http://zcode.intranet:8080 \
  ZCODE_SERVER_HOST=127.0.0.1 PORT=3030 node packages/server/dist/entry-http.js
```

上面的变量可以写入仓库根 `.env` → `.env.local` → `.env.development.local`（后者覆盖前者），或生产
使用 `LOCAL_ACCOUNT_ENV_FILE=/etc/zcode/local-account.env ./scripts/deploy/run-local-account-service.sh`
指定单个文件；显式环境变量优先，文件中的 `LOCAL_ACCOUNT_CLIENT_*`、`MINIO_*` 同样生效。
`.env.development` / `.env.production` 是构建期/前端配置，不会被账号服务读取。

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
  location = /api/v1/client/configs { proxy_pass http://192.168.1.10:4780; }
  location = /api/v1/gateway/token { proxy_pass http://192.168.1.10:4780; }
  location = /api/v1/usage/report { proxy_pass http://192.168.1.10:4780; }
  location = /api/feedback { proxy_pass http://192.168.1.10:4780; }
  location = /feedback { proxy_pass http://192.168.1.10:4780; }
  location /help/ { proxy_pass http://192.168.1.10:4780; }
  location /plugin-marketplace/ { proxy_pass http://192.168.1.10:4780; }
  location /client-packages/ { proxy_pass http://192.168.1.10:4780; }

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
5. 私有化安装包不启用 electron-updater 自动更新；配置更新信息后只提示手动下载安装包。
6. 未设置 `ZCODE_ALLOW_INSECURE_AUTHORIZE` 时，HTTP `authorize_url` 在 Desktop 与 Web 仍被拒绝；设置后私有化构建可完成 HTTP 登录。
7. 配置 `LOCAL_ACCOUNT_CLIENT_LATEST_VERSION` 与下载地址后，客户端检查到更高版本时弹窗并可打开下载地址；未配置时保持静默。
8. 私有化客户端帮助菜单「检查更新」触发同一手动检查：有更新弹下载提示，无更新提示已是最新版本。
9. `pnpm typecheck`、`pnpm lint`、相关工程测试通过。

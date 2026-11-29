# 私有化部署：官方依赖替换 TODO

> 状态（2026-11-29）：第一批已实施（能力默认值、UI 入口收口、插件市场/图标配置化、官方托管插件默认禁用）。
> 自建账号服务已承载 `/api/v1/client/configs` 部署链接、反馈表单/附件/通知/管理、内置帮助页、内部插件市场与 MinIO 插件包托管。
> 反馈附件、新反馈 Webhook、插件包上传/下载已完成；自建账号部署下已隐藏会话分享入口，「给产品提需求」改为走内部反馈表单。
> 反馈状态变更已支持客户端内消息：link token 关联账号 + 未读状态事件轮询 + 已读确认。
> 客户端配置已补齐强制更新下限、运行时能力表、`/api/v1/client/scenes` 与内置 Provider 配置 URL；错误反馈入口统一走自建表单。
> 客户端更新采用自建手动下载提示：`/api/v1/client/configs` 下发 `clientUpdate`，桌面端启动/定时检查并弹窗打开安装包地址；安装包可放 MinIO，由账号服务 `/client-packages/*` 代理下载；electron-updater 自动更新仍关闭。
> 推荐卡图标、分享/邀请文案与 Gen-UI 白名单已移除官方域名；预装工具支持自建静态镜像。
> 范围：`ZCODE_DEPLOYMENT_MODE=private` + 自建账号服务。
> 目标：私有构建不请求官方域名；能替换的替换，不能替换的隐藏或关闭。
>
> 前置事实：账号登录已由自建账号服务完成，**不属于官方依赖**。本文只统计仍会访问官方域名、或依赖官方托管能力的剩余项。

## 1. 判定口径

| 结论     | 含义                                                                       |
| -------- | -------------------------------------------------------------------------- |
| 可替换   | 不请求官方域名，功能仍可用；通过配置或自建兼容服务实现                     |
| 可关闭   | 不请求官方，但功能消失；适合私有环境不需要的能力                           |
| 不可替换 | 没有等价的自建数据源，或本质是官方商业权益、运营内容，只能关闭或继续用官方 |

原则：

- 优先把官方地址改成配置，不在业务代码里散落域名。
- 官方增值接口地址已跟随 `ZCODE_BASE_URL` 的，不重复造协议，只决定「自建实现」还是「关闭入口」。
- 私有化不复用官方市场 id、官方 MCP 身份和官方套餐语义，避免把自建内容伪装成官方内容。

## 2. 依赖清单

### 2.1 硬编码官方地址（P0）

这些项即使把 `ZCODE_BASE_URL` 指向自建服务，仍然会请求官方域名。

| 功能 / 入口                           | 当前依赖                                                                                                                | 结论   | 处理方式                                                                                     |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------- |
| 设置 → 插件商店：目录刷新、安装、更新 | `https://cdn-zcode.z.ai/zcode/official-plugin/marketplace.json`（`packages/shared/src/plugin-marketplaces.ts`）         | 可替换 | 私有构建改用构建期或运行期市场配置；无内部市场时隐藏商店入口，只保留已安装插件管理           |
| 插件商店图标、`icon-sources.json`     | `https://cdn-zcode.z.ai/zcode/official-plugin/assets/`（`apps/zcode-cli/packages/adapters/src/plugins/marketplace.ts`） | 可替换 | 增加统一 `pluginAssetsBaseUrl`，私有构建指向内部 CDN 或本地资源                              |
| 内置官方插件 seed 图标                | 同上（`apps/zcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts`）                                      | 可替换 | 同上；图标失败时已有默认图标降级，但仍应先去掉官方请求                                       |
| 新建任务 / 欢迎页推荐卡图标           | `cdn-zcode.z.ai`（`packages/ui/src/v4/featureSuggestedPrompts.ts`、`officeSuggestedPrompts.ts`）                        | 可替换 | 改为配置或本地资源；仅影响图标，不影响卡片功能                                               |
| 帮助 → 产品文档                       | `https://zcode.z.ai/docs`（`packages/ui/src/lib/productDocs.ts`）                                                       | 可替换 | 自建 `/api/v1/client/configs` 下发，运行时优先；`VITE_ZCODE_PRODUCT_DOCS_URL` 作为构建期兜底 |
| 帮助 → 社区                           | `/api/v1/client/configs` 未下发时回退飞书 / Discord（`config/default.json`）                                            | 可替换 | 自建 `/api/v1/client/configs` 下发内部社区链接，或在私有构建隐藏入口                         |
| 登录页协议 / 隐私                     | `zcode.z.ai/terms`、`/privacy`（`packages/ui/src/WelcomeScreen.tsx`）                                                   | 可替换 | 自建 `/api/v1/client/configs` 下发内部协议页，运行时优先；未配置时隐藏                       |
| Rewards / 邀请页                      | `zcode.z.ai/{cn,en}/rewards`（`packages/shared/src/rewardsEmbedded.ts`）                                                | 可关闭 | 私有化构建已不挂载 Rewards / 营销 Provider，保持现状即可                                     |
| Gen-UI 官方静态资源                   | 白名单包含 `zcode.z.ai`（`packages/shared/src/gen-ui/contract.ts`）                                                     | 可替换 | 私有构建把内部静态域名加入白名单，或去掉官方域名                                             |
| 分享 / 邀请文案中的下载地址           | i18n 文案里的 `https://zcode.z.ai`                                                                                      | 可替换 | 仅文案；如私有化仍展示分享文案，需要替换为内部下载入口                                       |

注意事项：

- `DEFAULT_PLUGIN_MARKETPLACES` 会在 `ensureDefaultPluginMarketplaces()` 中按 id 自动补登记，用户手动删除官方市场后会被重新加回。要彻底关闭官方市场，必须在 private 模式下跳过默认市场 seed 与自动刷新。
- 不建议把内部市场伪装成 `zcode-plugins-official`。该 id 有官方信任、内置分片合并和官方插件判定语义；应使用独立市场 id，或在构建层显式替换默认市场配置。

### 2.2 跟随 `ZCODE_BASE_URL`，但需要自建实现的官方服务（P1）

这些请求在私有化下不会落到官方域名。反馈、部署链接和内置帮助页已由本地账号服务实现；其余接口仍未实现，UI 入口按能力关闭或点击后失败。

| 功能                                                | 接口                                                                        | 本地账号服务现状                                                   | 建议                                                                                                           |
| --------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| 会话分享（发布 / 导入 / 分享管理）                  | `/shares/*`（`packages/services/src/node.ts`）                              | 未实现                                                             | 自建账号部署下运行时隐藏分享入口（设置页与管理页/顶部按钮）；有强需求再按 `docs/conversation-share-v1.md` 自建 |
| 语音输入                                            | `/api/v1/asr/tickets` + WebSocket                                           | 未实现                                                             | 首期关闭；或接内部实时 ASR 服务                                                                                |
| 反馈中心、工单、日志 / 截图上传                     | `/api/v1/feedback/*`                                                        | 表单/附件/管理/通知/反馈入口已实现                                 | 帮助菜单、错误横幅、会话异常、任务菜单统一走自建表单并预填描述；官方工单 API 不实现                            |
| 客户端动态配置 / 场景                               | `/api/v1/client/configs`、`/api/v1/client/scenes`                           | 部署链接、能力表、强制更新、手动更新、Provider 配置、scenes 已实现 | 能力表只下发自建服务真实提供的能力；scenes 从 `LOCAL_ACCOUNT_CLIENT_SCENES_FILE` 读取                          |
| Sites 部署、官方搜图 MCP                            | `${ZCODE_BASE_URL}/api/v1/mcp/...`                                          | 未实现                                                             | 关闭 `zcode-site`、`image-search` 默认启用                                                                     |
| 手机 / Web 远控 relay                               | `/api/v1/remote/ws2`                                                        | 未实现                                                             | 首期关闭；或自建 relay + Web 远控页                                                                            |
| Coding Plan / 计费 / 额度重置 / 团队套餐 / MCP 额度 | `/zcode-plan/billing/*`、`/api/v1/coding-plan/reset/*`、`/api/v1/mcp/usage` | 未实现                                                             | 不可替换，隐藏入口                                                                                             |
| Highspeed / 闲时任务                                | `/api/v1/highspeed/*`、`/api/v1/off-peak/*`                                 | 未实现                                                             | 仅在官方套餐 / Provider 存在时出现；显式关闭                                                                   |
| 强制更新配置                                        | `/api/v1/client/configs`                                                    | 已实现                                                             | `LOCAL_ACCOUNT_FORCE_UPDATE_MINIMAL_VERSION` 下发 `forceUpdate.minimalVersion`                                 |
| 内置 Provider 配置刷新                              | `/api/v1/client/configs` + CDN                                              | 已实现                                                             | `LOCAL_ACCOUNT_BUILTIN_PROVIDER_CONFIG_URL` 下发 `builtin_provider_config_json`；未配置时使用 bundled 基线     |
| 客户端用量上报 / 本地账号额度                       | `/api/v1/usage/report`、`/api/v1/me/quota`                                  | 已实现                                                             | 保持现状，不属于官方依赖                                                                                       |

### 2.3 有覆盖入口的官方默认值（P2）

| 资源                                                       | 默认官方地址                               | 现有覆盖方式                                                                        |
| ---------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------- |
| 预装工具（Python / LibreOffice / Pandoc / qpdf / Poppler） | `cdn-zcode.z.ai/zcode/preinstalled-tools`  | `ZCODE_PREINSTALLED_TOOLS_CDN_BASE_URL`；可指向自建 `/preinstalled-tools`           |
| SSH 远端 runtime 资源                                      | `cdn-zcode.z.ai` / `cdn.codegeex.cn`       | `ZCODE_REMOTE_ASSET_CDN_BASE_URL` 或构建期 CDN 注入                                 |
| 应用更新                                                   | `/api/v1/releases/electron/manifest` + CDN | 自建手动更新提示已实现；安装包可由账号服务代理 MinIO；electron-updater 自动更新关闭 |
| 遥测 / ARMS                                                | 构建期注入地址                             | 构建期关闭或改内部地址                                                              |
| 远控 relay                                                 | `/api/v1/remote/ws2`                       | `ZCODE_WEB_REMOTE_CONTROL_RELAY_WS_URL`                                             |
| 反馈 API                                                   | `/api/v1/feedback/*`                       | `ZCODE_FEEDBACK_API_BASE`                                                           |

补充：

- 预装工具默认 `autoInstallEnabled = true`。私有环境没有内部镜像时应默认关闭自动安装，避免启动时反复请求官方 CDN。
- 远端 runtime 首次连接必须拿到 descriptor/archive；没有内部镜像或本地缓存时应在连接向导里明确提示，而不是长时间等待。

### 2.4 不可替换，只能关闭或继续用官方（P0）

| 功能                                                             | 不可替换原因                               | 处理决定                                       |
| ---------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------- |
| Coding Plan / Start Plan / Team Plan、购买、续费、支付、额度重置 | 官方商业权益和计费体系，没有等价自建数据源 | 隐藏全部入口                                   |
| Coding Plan 用量、MCP 额度、Highspeed、闲时任务                  | 依赖官方套餐、模型容量和账号权益           | 隐藏全部入口                                   |
| Rewards、邀请、营销 Banner / 弹窗、手工领取套餐                  | 官方运营内容和活动                         | 私有化不挂载                                   |
| ZCode Sites 部署                                                 | 官方托管产品；替换等于重做一个部署平台     | 关闭 `zcode-site` 插件                         |
| 官方搜图 MCP                                                     | 官方托管服务                               | 关闭 `image-search` 插件，或换自建图片搜索 MCP |
| 官方模型 API（Z.ai / BigModel）                                  | 外部模型供应商，不是客户端能力             | 使用第三方或本地模型；不纳入本次替换           |

## 3. 实施 TODO

### 阶段 1：能力开关与配置化（优先）

- [x] 增加统一部署能力默认值：`packages/shared/src/deployment-capabilities/`。
      当前来源为构建期部署形态；后续可继续接自建 `/api/v1/client/configs` 覆盖。
      建议字段：
  - `conversationShare`
  - `voiceInput`
  - `feedbackCenter`（`native` / `external` / `off`）
  - `webRemoteControl`
  - `pluginMarketplace`（`internal` / `official` / `off`）
  - `sites`
  - `imageSearch`
  - `codingPlan`
  - `rewards`
  - `marketing`
  - `docsUrl`、`communityUrl`、`termsUrl`、`privacyUrl`、`feedbackUrl`
- [x] 私有构建默认关闭：分享、语音、远控、Sites、官方搜图、Coding Plan、Highspeed、闲时任务、Rewards、营销。
- [x] UI 根据能力配置隐藏或置灰入口；错误面板内的反馈按钮尚未逐项收口。
- [x] 产品文档、社区、协议、隐私入口在私有构建隐藏；配置 `VITE_ZCODE_PRODUCT_DOCS_URL`、`VITE_ZCODE_COMMUNITY_URL`、`VITE_ZCODE_TERMS_URL`、`VITE_ZCODE_PRIVACY_URL` 后改为内部页面。
- [x] 反馈优先走外部表单：配置 `VITE_ZCODE_FEEDBACK_URL` 后，帮助菜单和 QuickPick 直接打开外部表单；未配置时保持隐藏。「给产品提需求」同样走外部表单并预选产品建议。

### 阶段 2：插件商店与资源 CDN

- [x] 新增统一插件市场配置（`ZCODE_PLUGIN_MARKETPLACE_URL` / `ZCODE_PLUGIN_MARKETPLACE_ID` / `ZCODE_PLUGIN_ASSETS_BASE_URL`），替换：
  - `packages/shared/src/plugin-marketplaces.ts`
  - `apps/zcode-cli/packages/adapters/src/plugins/marketplace.ts`
  - `apps/zcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts`
  - `packages/ui/src/v4/featureSuggestedPrompts.ts`
  - `packages/ui/src/v4/officeSuggestedPrompts.ts`
- [x] private 模式跳过 `DEFAULT_PLUGIN_MARKETPLACES` 的 seed 和官方市场自动刷新。
- [x] 内部市场使用独立 id；不要复用 `zcode-plugins-official`。
- [x] 没有内部市场时，插件商店浏览 / 安装入口隐藏，页面默认进入已安装管理。
- [x] 预装工具、远端 runtime 继续沿用内部 CDN 配置；私有化未显式开启时默认关闭预装工具自动安装。
- [x] 更新源保持关闭；私有化客户端改走自建手动更新提示（`clientUpdate` + 下载地址），自动更新与签名校验链仍不实现。
- [x] 私有构建不注入官方遥测 / ARMS 地址（沿用既有构建期开关）。

### 阶段 3：按需自建

- [x] 自建 `/api/v1/client/configs` 的 `deploymentLinks`（帮助 / 社区 / 反馈 / 协议 / 隐私），客户端运行时覆盖构建期默认值。
- [x] 自建 `/feedback` 表单与 `POST /api/feedback`，写入 PostgreSQL `feedback_submissions`。
- [x] 管理端 `/admin/feedback`：筛选、详情、状态流转与审计。
- [x] 反馈附件：MinIO 存储，`feedback_attachments` 元数据，管理端鉴权下载；支持截图/日志/zip。
- [x] 新反馈通知：管理端配置飞书/企业微信/通用 Webhook，异步推送。
- [x] 自建 `/help/docs`、`/help/community`、`/help/terms`、`/help/privacy` 占位页。
- [x] 自建 `/plugin-marketplace/marketplace.json` 与 `/plugin-marketplace/assets/*` 静态路由。
- [x] 管理端 `/admin/plugin-marketplace`：编辑 manifest、上传/删除图标资源。
- [x] 插件包托管：MinIO 存储 zip，管理端上传/删除并生成 sha256 与公开 URL，`/plugin-packages/*` 代理下载。
- [x] 管理端 `/admin/settings` 配置部署链接，写入 `admin_settings.deployment_links`，优先于环境变量。
- [x] 部署链接默认使用账号服务内置页面，管理端只展示当前生效地址；覆盖表单折叠为「高级」项，客户端无需配置。
- [x] 自建账号部署下运行时隐藏会话分享入口与顶部会话分享按钮，避免官方 `/shares/*` 请求必然失败。
- [x] 「给产品提需求」在自建部署下打开 `/feedback?kind=feature`，反馈页预选「产品建议」。
- [x] 反馈/需求状态变更后向提交用户推送客户端内消息：反馈 link token 关联账号 + 未读状态事件轮询 + 帮助菜单「我的反馈」列表与已读确认。
- [x] 错误横幅、会话异常面板、任务右键与 Header 菜单等内置「问题反馈」入口统一到自建反馈表单，并预填标题/脱敏描述。
- [x] `/api/v1/client/configs` 下发运行时能力表、强制更新下限与内置 Provider 配置 URL；自建 `/api/v1/client/scenes` 从本地 JSON 读取。
- [x] `/api/v1/client/configs` 下发 `clientUpdate`（最新版本 + 平台下载地址），桌面端启动/每 4 小时检查并提示手动下载；帮助菜单「检查更新」复用同一检查。
- [x] 客户端安装包托管：管理端「客户端安装包」页上传到 MinIO `client-packages/`，账号服务 `/client-packages/*` 流式代理，客户端不接触对象存储凭据。
- [x] 客户端更新配置可在管理端编辑：最新版本、通用/平台对象键与下载地址写入 `admin_settings.client_update`，覆盖环境变量并即时生效。
- [ ] 需要语音时，自建 ASR ticket + WebSocket 服务。
- [ ] 需要会话分享时，按现有协议自建分享服务与分享落地页。
- [ ] 需要手机远控时，自建 relay 和 Web 远控页。
- [x] 需要离线安装预装工具时，自建 `/preinstalled-tools/*` 静态镜像；桌面端把 `ZCODE_PREINSTALLED_TOOLS_CDN_BASE_URL` 指向该地址。

### 阶段 4：清理默认启用项

- [x] private 模式从默认启用集合移除 `zcode-site`、`image-search`。
- [x] 推荐卡图标改为统一 helper 拼接官方前缀；分享/邀请文案移除官方下载地址；私有化构建由 helper 去掉官方图标。
- [x] Gen-UI 静态域白名单在私有化构建组装 CSP 时移除 `zcode.z.ai`（公共 CDN 保留）。

## 4. 代码落点

| 区域                   | 文件                                                                                                                                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 默认市场               | `packages/shared/src/plugin-marketplaces.ts`                                                                                                                                                              |
| 市场刷新 / 图标        | `apps/zcode-cli/packages/adapters/src/plugins/marketplace.ts`                                                                                                                                             |
| 官方插件 seed          | `apps/zcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts`                                                                                                                                |
| 插件概览与默认市场登记 | `apps/zcode-cli/packages/bootstrap/src/plugins.ts`                                                                                                                                                        |
| 推荐卡图标             | `packages/ui/src/v4/featureSuggestedPrompts.ts`、`packages/ui/src/v4/officeSuggestedPrompts.ts`                                                                                                           |
| 文档 / 登录外链        | `packages/ui/src/lib/productDocs.ts`、`packages/ui/src/WelcomeScreen.tsx`                                                                                                                                 |
| 客户端配置 / 场景      | `packages/services/src/client-config/`、`packages/services/src/providers/api/apiEndpoints.ts`                                                                                                             |
| 服务装配与能力开关     | `packages/services/src/node.ts`                                                                                                                                                                           |
| 分享 / 语音 / 反馈     | `packages/services/src/conversation-share/`、`packages/services/src/voice-input/`、`packages/services/src/feedback/`                                                                                      |
| 远控                   | `packages/desktop/src/main/index.ts`、`packages/desktop/src/main/webRemoteControlManager.ts`                                                                                                              |
| 预装工具               | `packages/desktop/src/preinstalled-tools/`                                                                                                                                                                |
| 远端 runtime           | `packages/desktop/src/main/remoteCdn.ts`、`packages/desktop/src/host/sourceServerReleaseResolver.ts`                                                                                                      |
| 更新                   | `packages/desktop/src/main/autoUpdater.ts`、`packages/desktop/src/main/manifestUpdateProvider.ts`、`packages/desktop/src/main/client-update-notice/`、`scripts/local-account-service/client-packages.mjs` |

## 5. 验收标准

1. 私有构建启动后，在拒绝官方域名的网络环境中没有任何官方请求尝试。
2. 所有官方相关入口要么走自建可用，要么隐藏 / 置灰；不能出现点击后长时间超时。
3. 插件商店：无内部市场时只展示已安装插件；有内部市场时目录、图标、安装全部走内部。
4. 预装工具、远端 runtime 在未配置内部镜像时给出明确错误，不无限重试。
5. 官方构建行为不变。
6. 增加静态扫描：构建产物中不允许出现未登记的官方域名硬编码。
7. 增加 E2E：私有构建下分享、语音、反馈、远控、Coding Plan、Sites、官方搜图入口不可见或明确不可用。

## 6. 风险与待确认

- 内部市场 id、信任和分片语义需要单独设计，不能直接复用官方 id。
- 分享 / relay / ASR 自建需要长期维护协议兼容性，不建议为了“能打开”而做半成品。
- 反馈状态通知已实现：反馈通过 10 分钟 link token 关联登录账号（不把 JWT 放进 URL），客户端每 60
  秒轮询未读事件并保留未读；用户从帮助菜单「我的反馈」查看列表后确认已读。匿名反馈或 token 失效时不通知，不影响提交。
- 预装工具和插件图标涉及第三方许可，镜像分发前需要确认授权。
- 自建更新需要代码签名 / 公证流水线，否则不建议开启。
- 仍需确认私有环境是否真的需要分享、语音、远控；如果不需要，关闭比自建更合适。

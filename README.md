# Zcode-Plus

<div align="center">
  <img src="public/logo/icons/1024x1024.png" alt="Zcode-Plus" width="128" height="128" />
</div>
<p align="center">
  <a href="https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=47ag983c-8fcb-4d6d-814b-5395193a712c&amp;qr_code=true">飞书社群</a> ·
  <a href="https://discord.gg/z9aBcQXZQ3">Discord</a>
</p>
<p align="center">
  简体中文 | <a href="README.en.md">English</a>
</p>

Zcode-Plus 是 AI 编程工作台，提供桌面应用、浏览器界面和终端 Agent。本仓库包含客户端、后端服务、共享 UI，以及 Agent CLI 与运行时源码；支持通过自建本地账号服务进行私有化部署。

Zcode-Plus 基于 [ZCode](https://github.com/zai-org/ZCode) 构建，以 GitHub fork 方式同步上游。上游 ZCode 提供 Agent、客户端与运行时等基础能力，Zcode-Plus 在此基础上增加私有化部署与内部管理能力。

产品名已统一为 Zcode-Plus；命令行命令、环境变量与包作用域仍保留 `zcode`、`ZCODE_*`、`@zcode/*` 命名。

## 更新

- **2026-11-23**：更新至 ZCode v4.0.0 版本。
- 2026-11-12：更新至 ZCode v3.18.2 版本。
- 2026-11-12：更新至 ZCode v3.18.1 版本。
- 2026-11-11：更新至 ZCode v3.18.0 版本。
- 2026-11-03：更新至 ZCode v3.17.2 版本。
- 2026-10-30：更新至 ZCode v3.17.1 版本。
- 2026-10-29：更新至 ZCode v3.17.0 版本。
- 2026-10-19：更新至 ZCode v3.16.2 版本。
- 2026-10-16：更新至 ZCode v3.16.1 版本。
- 2026-10-16：更新至 ZCode v3.15.4 版本。
- 2026-10-10：更新至 ZCode v3.15.1 版本。
- 2026-9-23：更新至 ZCode v3.14.3 版本。

## 版本对标

| Zcode-Plus 版本 | 对应 ZCode 版本 | 私有化新增能力                                                                                                                                               |
| --------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 4.0.0           | 4.0.0           | 首个私有化版本：自建账号登录与模型网关、管理端、内部插件市场、客户端手动/自动更新、部署链接与能力表、本地反馈与用量统计、官方中文文档快照、Zcode-Plus 品牌。 |

后续版本按此表继续追加。Zcode-Plus 在对应 ZCode 版本之上增加私有化能力，CLI 命令、`ZCODE_*` 环境变量和 `@zcode/*` 包名保持不变。

## 分支模型与同步上游

仓库是 [zai-org/ZCode](https://github.com/zai-org/ZCode) 的 GitHub fork，分支职责如下：

| 分支 / 引用      | 用途                             | 与官方的关系                                                                 |
| ---------------- | -------------------------------- | ---------------------------------------------------------------------------- |
| `main`           | 默认分支，展示 Zcode-Plus 介绍   | 官方 `main` + Zcode-Plus README；除 `README.md`、`README.en.md` 外与官方一致 |
| `release/<版本>` | 私有化发行分支，日常开发在此进行 | 基于对应官方版本，承载全部私有化提交；当前为 `release/4.0.0`                 |
| `v<版本>` tag    | 版本标记                         | 与 `zai-org/ZCode` 的发布 tag 对齐，指向同一提交                             |

`main` 只跟随官方更新，不直接提交业务改动；私有化代码、部署配置和发行构建都在 `release/<版本>`。

remote：`origin` 指向 fork `oulongping/Zcode-Plus`，`upstream` 指向 `zai-org/ZCode`，`ghfast` 是上游镜像。首次克隆后如缺少上游 remote，执行：

```bash
git remote add upstream https://github.com/zai-org/ZCode.git
```

官方更新后运行：

```bash
pnpm sync:upstream
```

脚本随私有化 release 分支提供，请在 `release/<版本>` 分支上运行。它会 fetch 上游 `main` 与标签，临时切换到 `main` 合并上游并保留 Zcode-Plus README，校验除 README 外的差异为空后推送到 `origin`，最后切回原分支。上游同时修改 README 产生冲突时脚本会停止；执行 `git checkout --ours README.md README.en.md` 保留私有版本后提交，再重新运行。常用参数：

- `--no-push`：只 fetch 并合并本地 `main`，不推送
- `--remote ghfast`：通过镜像拉取上游

更新私有化分支时：

```bash
git switch release/4.0.0
git merge main
```

新版本发布后，从更新后的 `main` 创建 `release/<新版本>`，再合并上一个 release 分支以带入私有化提交。

## 初始化

准备 Git、Node.js **24.14.0** 和 pnpm **10.33.2**，版本以 [mise.toml](mise.toml) 为准。以下开发和打包命令均在仓库根目录执行。

```bash
pnpm bootstrap
```

`pnpm bootstrap` 安装 workspace 依赖、准备桌面本地运行资源，再执行 `build:bootstrap`。

Agent CLI 与运行时源码位于 [apps/zcode-cli/](apps/zcode-cli/)，作为普通目录随本仓库一起克隆，无需单独拉取或初始化 Git submodule。

根据需要选择其他初始化或构建入口：

| 命令                           | 用途                                                              |
| ------------------------------ | ----------------------------------------------------------------- |
| `pnpm install`                 | 安装依赖                                                          |
| `pnpm prepare:desktop-runtime` | 准备桌面运行资源，默认包含远程资源准备                            |
| `pnpm prepare:remote-assets`   | 单独准备远程运行资源                                              |
| `pnpm bootstrap:with-remote`   | 初始化依赖、本地与远程资源，并串行构建相关包；跳过桌面应用 bundle |
| `pnpm build`                   | 递归执行各 workspace 包的构建脚本，包括包内的资源准备步骤         |

默认 `bootstrap` 跳过远程资源准备，适合本地桌面开发。使用远程工作区或验证远程发行资源时，再运行对应准备命令。

## 开发与运行

### 桌面版

```bash
pnpm dev:desktop

# 使用测试环境
pnpm dev:desktop:test
```

`pnpm dev:desktop` 默认等同于 `pnpm dev:desktop:prod`，使用生产服务配置。启动脚本会准备本地运行资源、构建桌面 Agent，再启动 Electron 和源码监听。

需要独立开发数据目录时，可设置 `ZCODE_DATA_BASE_DIR`。例如在 macOS / Linux 中：

```bash
ZCODE_DATA_BASE_DIR="$HOME/.zcode-dev-home" pnpm dev:desktop:test
```

### 远程功能（SSH/WSL）

先执行 `pnpm bootstrap:with-remote` 准备远程资源（mock-cdn），再 `pnpm dev:desktop`；连接远程项目时资源选择「本地下载后上传」。开发态资源取自本地 `packages/desktop/mock-cdn` 和本地构建产物，经 SFTP 上传到远程，不访问 CDN。

### Web 开发

修改 Web 或后端源码时，使用开发模式：

```bash
pnpm dev:web

# 指定后端工作区（macOS / Linux）
ZCODE_SERVER_WORKSPACE=/path/to/project pnpm dev:web
```

该命令同时启动 Web 开发服务器（默认 `http://localhost:5173`）和后端（默认 `http://localhost:3030`）；浏览器访问前者。`/ws` 和一般 `/api` 请求代理到本地后端，`/api/v1/oauth/token` 单独代理到当前配置的产品服务。

Agent 源码修改后，执行 `pnpm --filter @zcode/cli... build` 并重启服务。需要验证完整发行包时，按下方“Zcode-Plus 命令行版”打包章节解压运行。

### Zcode-Plus 命令行版

命令行发行包包含 TUI、Web 和 Agent，统一使用 `zcode` 启动：无参数进入 TUI；第一个参数为 `--web` 时启动 Web；其他参数交给现有 Agent CLI 处理。两种模式都在本机运行，无需 Electron。

```bash
# 默认进入终端交互界面
zcode

# 启动 Web 界面
zcode --web

# 指定项目和端口，不自动打开浏览器
zcode --web --workspace /path/to/project --port 3030 --no-open

# 查看 CLI 或 Web 参数
zcode --help
zcode --web --help
```

Web 模式默认工作目录为当前目录，监听 `127.0.0.1`，默认不启用访问令牌，自动选择空闲端口并打开浏览器。访问终端输出的地址，按 `Ctrl+C` 停止服务。局域网访问可使用 `--host 0.0.0.0`；监听非本机地址时默认生成访问令牌，使用终端输出的带令牌链接。可通过 `--token` 指定令牌或 `--no-token` 关闭令牌认证。

直接启动通用 Web 服务的 HTTP 入口时，通过 `ZCODE_SERVER_AUTH_TOKEN` 配置 API／WebSocket 认证；通过程序接口创建服务时，使用 `authToken` 选项。

构建方式见下方打包章节。`pnpm build:zcode` 只生成发行包，不会替换 `PATH` 中已有的 `zcode`。如果命令仍指向旧安装或其他源码目录，macOS / Linux 可用 `command -v zcode` 检查，Windows 可用 `where.exe zcode` 检查。

### CLI 源码开发

CLI 的模型配置、非交互调用、工具与扩展、批量评测和轨迹记录见 [CLI 使用指南](apps/zcode-cli/docs/usage/README.md)。

直接开发 TUI 或 Agent 时，运行源码入口：

```bash
pnpm --filter @zcode/cli dev --help
pnpm --filter @zcode/cli dev

# 构建 CLI 及其 workspace 依赖
pnpm --filter @zcode/cli... build
node apps/zcode-cli/packages/cli/dist/zcode.cjs --help
```

这个入口直接运行 Agent CLI，不经过发行包的 `--web` 分流。开发 Web 用 `pnpm dev:web`；验证统一的 `zcode` 命令，用下方解压后的 `bin/zcode.mjs`。

### UI Plugin 开发

参见 [UI Plugin：能力、API 与调试](UI_PLUGIN.md)，从 Excalidraw 的画布协作示例开始，了解插件安装更新、页面 API 和宿主联调入口。

**向 `zcode-plugins` 提交插件 PR 时，必须在 PR 模板中声明是否为 UI Plugin，并填写插件名称。** 判断标准见[提交 PR 时声明插件类型](UI_PLUGIN.md#提交-pr-时声明插件类型)。

## 私有化部署

通过自建本地账号服务，桌面端、Web 和 CLI 可以共用一套内部账号、模型网关、插件市场与更新服务，不依赖官方账号和官方插件市场。

### 依赖说明

私有化部署包含账号服务、管理端、模型网关、内部插件市场与客户端更新服务。除仓库要求的 Node.js **24.14.0** 和 pnpm **10.33.2** 外，还需要以下外部依赖：

| 依赖                     | 是否必需                               | 用途与说明                                                                                                                                                            |
| ------------------------ | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL 16            | 必需                                   | 账号、角色、组织、模型 Provider 与配额、反馈元数据、用量与审计记录；账号服务启动时自动迁移 schema。                                                                   |
| 对象存储（MinIO / S3）   | 附件、插件包、客户端安装包功能必需     | 反馈附件、内部插件 zip 与客户端安装包共用一个 bucket；仅由账号服务在服务端访问，客户端只走代理路由。未配置时文本反馈仍可用，附件上传与插件包/安装包下载返回 503/502。 |
| 反向代理与 TLS 证书      | Web 部署必需；仅交付桌面安装包时可省略 | Web 产物使用相对路径且账号服务不提供 CORS，需要反向代理在同一 origin 分发 `/api`、`/gateway`、`/ws` 等路径；管理端与授权页使用 HTTPS。                                |
| 上游模型 Provider        | 使用 Agent 能力时必需                  | 在管理端配置模型 Provider、上游地址与 Key；账号服务网关负责鉴权、额度与用量统计。                                                                                     |
| 反馈通知 Webhook（可选） | 可选                                   | 飞书 / 企业微信群机器人或通用 JSON Webhook，用于推送新反馈与状态变更。                                                                                                |
| 内部静态文件服务（可选） | 可选                                   | 插件包、预装工具或安装包也可放在现有静态服务或对象存储上，账号服务只做代理或下发外链。                                                                                |

对象存储通过 `MINIO_ENDPOINT`、`MINIO_ACCESS_KEY`、`MINIO_SECRET_KEY`、`MINIO_BUCKET`、`MINIO_REGION` 配置，默认值仅适用于本地开发，生产环境必须替换为独立凭据。端口、数据持久化、备份与完整部署步骤见 [私有化部署](docs/private-deployment.md)。

### 本地启动

前置：PostgreSQL 16，以及仓库要求的 Node.js / pnpm。

```bash
docker run --name zcode-local-account-pg \
  -e POSTGRES_USER=zcode -e POSTGRES_PASSWORD=zcode \
  -e POSTGRES_DB=zcode_local_account -p 5432:5432 -d postgres:16
export LOCAL_ACCOUNT_DATABASE_URL=postgres://zcode:zcode@127.0.0.1:5432/zcode_local_account

pnpm dev:local-account:db:init
pnpm dev:local-account:user add --username admin --name "Admin" --role admin

# 一键启动账号服务 + 桌面端
pnpm dev:local-account:stack
# 或启动 Web
pnpm dev:local-account:stack:web
```

也可以分两个终端运行：

```bash
pnpm dev:local-account
pnpm dev:desktop:test:local-account
# 或 pnpm dev:web:local-account
```

默认端口：API `4780`、授权页 `4743`、管理端 `https://127.0.0.1:4782/admin`。管理端使用自签名证书，首次访问需在浏览器手动信任；普通用户不能登录管理端，需要 `--role admin` 创建管理员。

`LOCAL_ACCOUNT_DATABASE_URL` 也可以写入 `.env.development.local`；`.env`、`.env.local`、`.env.*.local` 都不入库。

### 管理端

管理端地址为 `https://127.0.0.1:4782/admin`，覆盖：

- 用户、角色、组织与权限；
- 模型 Provider / 网关配置与用量、配额；
- 反馈列表、附件下载与状态通知；
- 内部插件市场目录、插件包上传/导入与发布；
- 客户端安装包、手动更新配置与自动更新 feed；
- 部署链接（文档、社区、反馈、条款、隐私）。

### 内部插件市场

账号服务提供 `GET /plugin-marketplace/marketplace.json` 与 `/plugin-marketplace/assets/*`。客户端通过以下变量接入：

```bash
ZCODE_PLUGIN_MARKETPLACE_URL=http://127.0.0.1:4780/plugin-marketplace/marketplace.json
ZCODE_PLUGIN_MARKETPLACE_ID=zcode-plus
ZCODE_PLUGIN_ASSETS_BASE_URL=http://127.0.0.1:4780/plugin-marketplace/assets
```

`ZCODE_PLUGIN_MARKETPLACE_ID` 必须使用独立 id，不能复用官方 `zcode-plugins-official`。服务端用 `LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_DIR` 指向包含 `marketplace.json` 与 `assets/` 的目录；管理端 `/admin/plugin-marketplace` 支持导入 zip、校验清单与组件结构、上传/删除图标，并通过草稿发布目录。

### 客户端更新

管理端 `/admin/client-packages` 可上传各平台安装包并维护最新版本、下载地址与自动更新 feed。配置优先使用管理端值，环境变量 `LOCAL_ACCOUNT_CLIENT_LATEST_VERSION`、`LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY*`、`LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL*` 作为兜底。详见 [私有化自动更新](docs/desktop/private-auto-update.md) 与 [手动更新](docs/desktop/manual-client-update.md)。

### 产品文档

帮助菜单的「产品文档」指向 `/help/docs`，由仓库内提交的 ZCode 官方中文文档快照渲染，包含 29 篇文档和本地图片/视频，不依赖官方站点。官方文档更新后运行：

```bash
pnpm sync:help-docs
```

检查 `scripts/local-account-service/help-docs/` 的 diff 后提交即可。同步脚本会重新拉取官方页面、抽取正文、改写链接并下载媒体。

### 反馈与用量

- 内置反馈页：`/feedback`；提交内容写入自建数据库，附件进入 MinIO/S3 兼容对象存储。
- 管理端反馈：`/admin/feedback`；可配置飞书/企业微信机器人或通用 Webhook，`LOCAL_ACCOUNT_FEEDBACK_WEBHOOK_URL` 作为环境变量兜底。
- 客户端用量上报到 `/api/v1/usage/report`，管理端按账号与模型聚合。

### 生产部署

生产部署、反向代理、MinIO、TLS 与数据库初始化说明见 [私有化部署](docs/private-deployment.md)，构建/启动脚本位于 `scripts/deploy/`。所有可用环境变量及默认值见 [.env.example](.env.example)。

## 配置

根目录 [.env.example](.env.example) 提供服务地址与构建配置示例，可按需复制到 `.env`，本地覆盖放入 `.env.local`。Desktop 的开发环境通过 `dev:desktop:test` / `dev:desktop:prod` 选择。私有化相关配置（`LOCAL_ACCOUNT_*`、`ZCODE_PLUGIN_*`、`MINIO_*`、`VITE_ZCODE_*`）也集中在 `.env.example` 中。

| 配置                                 | 用途                                             |
| ------------------------------------ | ------------------------------------------------ |
| `ZCODE_DATA_BASE_DIR`                | 应用数据基目录，数据写入其下的 `.zcode/`         |
| `ZCODE_SERVER_WORKSPACE`             | Web 后端的工作区路径                             |
| `ZCODE_BUILTIN_PROVIDER_CONFIG_FILE` | 本地 Provider 配置文件路径；未设置时使用内置配置 |
| `ZCODE_DIST_BASE_URL`                | 命令行安装脚本使用的下载根地址                   |

运行时变量可在启动命令的环境中显式设置。随客户端发布的默认配置见 [config/README.md](config/README.md)。

## 打包

第三方声明生成、发行校验流程及声明在发行物中的位置见 [third-party/README.md](third-party/README.md)。

### 桌面版

```bash
pnpm bundle:desktop

# 指定目标平台与 CPU 架构
pnpm bundle:desktop -- --os win --arch x64

pnpm bundle:desktop -- --help
```

默认目标为 macOS arm64，默认输出目录为 `packages/desktop/dist/`。`--os` 支持 `mac`、`win`、`linux`，`--arch` 支持 `x64`、`arm64`；实际打包与签名需要目标平台对应的工具和配置。

安装：双击打开产物 DMG，将 Zcode-Plus 拖入"应用程序"。本地构建未签名，首次打开若被 macOS 拦截，执行：

```bash
sudo xattr -rd com.apple.quarantine /Applications/Zcode-Plus.app
```

### Zcode-Plus 命令行版

构建入口为 `pnpm build:zcode`。脚本会依次构建 CLI/TUI、后端和 Web，收集 TUI 的原生库、worker 与运行时依赖，再组装发行包；运行发行包仍需要 Node.js，版本以 `mise.toml` 为准。

打包前必须设置下载根地址 `ZCODE_DIST_BASE_URL`（可放在 `.env`、`.env.local` 或环境变量中），也可以通过 `--base-url` 传入。以下地址是占位示例，发布时替换为实际托管地址：

```bash
pnpm build:zcode --base-url https://downloads.example.com/zcode/

# 已配置 ZCODE_DIST_BASE_URL 时
pnpm build:zcode

# 仅重新组包，复用已有的 Agent、后端和 Web 构建产物
pnpm build:zcode --skip-build

# 查看版本、输出目录等可选参数
pnpm build:zcode --help
```

默认版本取根目录 `package.json`，输出目录为 `dist/zcode/`：

- `releases/<version>/zcode-<version>.tar.gz`：运行包。
- `releases/<version>/sha256.txt`：校验摘要。
- `latest.json`、`install.sh`：版本索引和安装脚本。

完整目录可上传到配置的下载根地址。安装脚本从该地址下载运行包，默认安装到 `~/.zcode/runtime`，并在 `~/.local/bin` 创建 `zcode` 命令。安装目录可通过 `ZCODE_DIST_HOME` 修改，命令目录可通过 `ZCODE_DIST_BIN_DIR` 修改。

旧 Lite 用户需要改用上述构建命令、环境变量和新的安装脚本。新安装不会删除旧 Lite 目录，也不会迁移或删除已有会话数据。

本地调试打包产物时，可直接解压运行，无需上传或安装：

```bash
zcode_version=$(node -p "require('./dist/zcode/latest.json').version")
mkdir -p dist/zcode/debug
tar -xzf "dist/zcode/releases/$zcode_version/zcode-$zcode_version.tar.gz" \
  -C dist/zcode/debug
# 默认启动 TUI
node dist/zcode/debug/zcode/bin/zcode.mjs

# 启动 Web
node dist/zcode/debug/zcode/bin/zcode.mjs --web \
  --workspace "$PWD" --port 3030 --no-open
```

浏览器打开 `http://127.0.0.1:3030`，即可验证同一后端服务托管 Web 页面和 Agent 的完整链路。该端口需要空闲；如正在运行 `pnpm dev:web`，可改用其他 `--port`。

## 仓库结构

| 目录                                                 | 职责                                       |
| ---------------------------------------------------- | ------------------------------------------ |
| `packages/desktop`                                   | Electron Main、Host、Renderer 与桌面打包   |
| `packages/web`                                       | Web 客户端                                 |
| `packages/server`                                    | HTTP / WebSocket 服务与远程连接            |
| `packages/zcode-server-cli`                          | 独立 Server 启动与进程管理                 |
| `packages/ui`                                        | 共享 React 组件、hooks 与 Zustand 状态     |
| `packages/services`                                  | 业务服务与持久化                           |
| `packages/shared`、`packages/rpc`、`packages/client` | 共享协议和类型、RPC 框架、Agent 客户端 SDK |
| `packages/provider`、`packages/provider-node`        | Provider 公共能力与 Node 实现              |
| `apps/zcode-cli`                                     | Agent CLI、TUI、运行时与工具               |
| `scripts/local-account-service`                      | 私有化账号服务、管理端、内部插件市场与文档 |
| `scripts`、`config`、`third-party`                   | 构建维护脚本、内置配置与第三方声明材料     |

## 项目声明

功能与优惠范围、维护规则、执行与数据风险，以及许可和第三方版权说明，详见 [NOTICE.md](NOTICE.md)。

## 致谢

感谢 ZCode 团队及所有贡献者提供的基础实现、文档与工具链。Zcode-Plus 的私有化能力建立在这些工作之上。

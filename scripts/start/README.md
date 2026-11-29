# 本地账号开发栈管理脚本

本目录存放本地账号服务与客户端的启停脚本，适合需要后台常驻、反复重启或按端口清理残留进程的日常联调。

## 脚本清单

| 脚本                       | 用途                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------- |
| `dev-local-account-ctl.sh` | 后台管理本地账号服务 + Desktop/Web 客户端，或只启动账号服务：启动、停止、重启、状态 |

相关但不在本目录的入口：

| 入口                                                                 | 用途                                             |
| -------------------------------------------------------------------- | ------------------------------------------------ |
| `pnpm dev:local-account`                                             | 单独前台启动账号服务（4743 / 4780 / 4782）       |
| `pnpm dev:local-account:stack`                                       | 前台一键启动账号服务 + 客户端，`Ctrl+C` 同时停止 |
| `pnpm dev:desktop:test:local-account` / `pnpm dev:web:local-account` | 在账号服务已启动时，带本地账号环境启动客户端     |

## 前置条件

- Node.js >= 24（仓库 `mise.toml` 为 24.14.0）。
- pnpm 10。
- PostgreSQL 已启动，并在仓库根 `.env` / `.env.local` / `.env.development.local` 写入连接串
  （后者覆盖前者），或导出环境变量：

```bash
LOCAL_ACCOUNT_DATABASE_URL=postgres://zcode:zcode@127.0.0.1:5432/zcode_local_account
```

- 脚本通过 `lsof` 查找端口占用，建议在 macOS、Linux 或带 `lsof` 的 WSL/Git Bash 中运行。

## 常用命令

根目录 pnpm 别名：

```bash
# 启动（默认 desktop；start 会先停止已有实例和端口残留）
pnpm dev:stack:start
pnpm dev:stack:start:desktop
pnpm dev:stack:start:web

# 只启动本地账号服务，不启动桌面/Web 客户端
pnpm dev:stack:start:service

# 状态
pnpm dev:stack:status

# 停止
pnpm dev:stack:stop

# 重启
pnpm dev:stack:restart
pnpm dev:stack:restart:desktop
pnpm dev:stack:restart:web
pnpm dev:stack:restart:service
```

直接调用脚本：

```bash
./scripts/start/dev-local-account-ctl.sh start [desktop|web|service]
./scripts/start/dev-local-account-ctl.sh stop
./scripts/start/dev-local-account-ctl.sh restart [desktop|web|service]
./scripts/start/dev-local-account-ctl.sh status
./scripts/start/dev-local-account-ctl.sh --help
```

## 只启动账号服务

使用 `service` 模式时只启动本地账号服务（API 4780 / Authorize 4743 / Admin 4782），不会启动桌面包或 Web 客户端，适合：

- 单独调试管理端或账号 API。
- 客户端已经在另一个终端通过 `pnpm dev:desktop:test:local-account` / `pnpm dev:web:local-account` 启动。
- 只验证登录、配置同步或网关链路。

```bash
pnpm dev:stack:start:service
pnpm dev:stack:restart:service
```

日志位于 `.local-account/logs/dev-stack-service.log`，停止仍用 `pnpm dev:stack:stop`。

## 启动流程

`start [desktop|web|service]` 会依次执行：

1. 检查 Node 版本和启动类型。
2. 停止本脚本启动的实例，并清理占用固定端口的残留进程。
3. 校验 `LOCAL_ACCOUNT_DATABASE_URL`。
4. 执行 `pnpm dev:local-account:db:init` 初始化数据库 schema。
5. 后台启动账号服务，等待 `http://127.0.0.1:4780/health` 就绪。
6. 按类型继续：
   - `desktop` → `pnpm dev:desktop:test:local-account`
   - `web` → `pnpm dev:web:local-account`
   - `service` → 保持账号服务运行，不启动客户端
7. 输出访问地址和日志路径。

服务在后台独立进程组运行，关闭终端不会退出；需要 `stop` 或 `restart` 管理。

## 端口与地址

| 服务               | 地址                           |
| ------------------ | ------------------------------ |
| 账号 API / Gateway | `http://127.0.0.1:4780`        |
| 授权页             | `https://127.0.0.1:4743`       |
| 管理端             | `https://127.0.0.1:4782/admin` |
| Web 客户端         | `http://127.0.0.1:5173`        |
| Desktop 客户端     | Electron 窗口（Vite 5174）     |

## 运行时文件

均位于仓库根目录 `.local-account/`：

| 文件                          | 说明                                           |
| ----------------------------- | ---------------------------------------------- |
| `dev-stack.pid`               | 后台启动器进程 ID                              |
| `dev-stack.target`            | 当前目标（desktop / web / service）            |
| `launch-<target>.sh`          | 生成的后台启动脚本                             |
| `logs/dev-stack-<target>.log` | 账号服务与客户端日志；service 模式只有账号服务 |

账号服务的环境变量、数据库初始化和管理员创建见 [本地账号服务](../../docs/oauth/local-account-service.md) 与 [管理后端](../../docs/admin/local-account-admin-backend.md)。

## 常见问题

**`缺少 LOCAL_ACCOUNT_DATABASE_URL`**

在仓库根 `.env` / `.env.local` / `.env.development.local` 写入连接串（后者覆盖前者），
或先导出环境变量再执行启动；显式环境变量优先。

**端口被占用**

`start` 会自动清理 4743/4780/4782/5173/5174 上的残留进程；如仍失败，先执行 `pnpm dev:stack:stop`，再检查是否有其它程序占用端口。

**启动后健康检查一直未就绪**

查看 `.local-account/logs/dev-stack-<target>.log`。常见原因是 PostgreSQL 未启动、连接串错误或端口冲突。

**想前台运行并随 `Ctrl+C` 一起退出**

使用 `pnpm dev:local-account:stack`，不要使用本目录的后台管理脚本。

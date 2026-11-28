#!/usr/bin/env node
/**
 * Zcode-Plus 本地账号服务入口（仅开发）。
 *
 * 契约、状态机和验收场景见 docs/oauth/local-account-service.md。
 * 只监听 loopback，账号密码只保存在本地 PostgreSQL。
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_ADMIN_PORT,
  DEFAULT_ADMIN_PROTOCOL,
  DEFAULT_API_PORT,
  DEFAULT_AUTHORIZE_PORT,
  DEFAULT_WEB_DEV_ORIGIN,
  buildLocalAccountEnv,
  startLocalAccountService,
} from "./local-account-service/server.mjs";

export {
  DEFAULT_ADMIN_PORT,
  DEFAULT_ADMIN_PROTOCOL,
  DEFAULT_API_PORT,
  DEFAULT_AUTHORIZE_PORT,
  DEFAULT_WEB_DEV_ORIGIN,
  buildLocalAccountEnv,
  startLocalAccountService,
} from "./local-account-service/server.mjs";
export {
  createPostgresAccountStore,
  describeDatabaseUrl,
  resolveDatabaseUrl,
} from "./local-account-service/db.mjs";
export {
  AccountAlreadyExistsError,
  AccountNotFoundError,
} from "./local-account-service/errors.mjs";
export { createMemoryAccountStore } from "./local-account-service/memory-store.mjs";
export {
  hashPassword,
  normalizeUsername,
  validatePassword,
  validateUsername,
  verifyPassword,
} from "./local-account-service/passwords.mjs";
export {
  createLocalAccountToken,
  issueLocalAccountTokens,
  readLocalAccountToken,
} from "./local-account-service/tokens.mjs";
export { createLocalAccountFlowStore } from "./local-account-service/flow-store.mjs";
export { createPostgresAdminStore, hasPermission } from "./local-account-service/admin-store.mjs";
export { createPostgresModelConfigStore } from "./local-account-service/model-config-store.mjs";
export { createPostgresUsageStore } from "./local-account-service/usage-store.mjs";
export { createSecretCipher, formatSecretHint } from "./local-account-service/secrets.mjs";
export { createAdminService } from "./local-account-service/admin-service.mjs";
export {
  buildClientModelConfig,
  computeEtag,
  listGatewayModels,
  resolveGatewayModel,
  validateModelConfig,
} from "./local-account-service/model-config-schema.mjs";

function parsePort(value, label) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`${label} 必须是 0-65535 之间的整数`);
  }
  return port;
}

function parseCliArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--api-port":
        options.apiPort = parsePort(argv[++index], "--api-port");
        break;
      case "--authorize-port":
        options.authorizePort = parsePort(argv[++index], "--authorize-port");
        break;
      case "--admin-port":
        options.adminPort = parsePort(argv[++index], "--admin-port");
        break;
      case "--admin-protocol":
        options.adminProtocol = argv[++index];
        break;
      case "--no-admin":
        options.enableAdmin = false;
        break;
      case "--host":
        options.apiHost = argv[++index];
        break;
      case "--database-url":
        options.databaseUrl = argv[++index];
        break;
      case "--cert-dir":
        options.certDir = resolve(argv[++index]);
        break;
      case "--web-dev-origin":
        options.webDevOrigin = argv[++index] ?? "";
        break;
      case "--no-registration":
        options.allowRegistration = false;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        throw new Error(`未知参数: ${arg}`);
    }
  }
  return options;
}

function printUsage() {
  console.log(`Zcode-Plus 本地账号服务（开发用）

用法:
  pnpm dev:local-account [选项]

选项:
  --api-port <port>        HTTP API 端口，默认 ${DEFAULT_API_PORT}
  --authorize-port <port>  HTTPS 授权页端口，默认 ${DEFAULT_AUTHORIZE_PORT}
  --admin-port <port>      HTTPS 管理端端口，默认 ${DEFAULT_ADMIN_PORT}
  --admin-protocol <p>     管理端协议 https/http，默认 ${DEFAULT_ADMIN_PROTOCOL}
  --host <host>            监听地址，默认 127.0.0.1
  --database-url <url>     PostgreSQL 连接串；默认读取 LOCAL_ACCOUNT_DATABASE_URL
  --cert-dir <dir>         证书目录，默认 .local-account
  --web-dev-origin <url>   dev:web 回调跳转地址，默认 ${DEFAULT_WEB_DEV_ORIGIN}；传空字符串关闭
  --no-registration        关闭授权页的网页注册入口
  --no-admin               不启动管理端与网关（仅调试旧登录流程）
  -h, --help               显示帮助

首次使用:
  docker run --name zcode-local-account-pg \\
    -e POSTGRES_USER=zcode -e POSTGRES_PASSWORD=zcode \\
    -e POSTGRES_DB=zcode_local_account -p 5432:5432 -d postgres:16
  export LOCAL_ACCOUNT_DATABASE_URL=postgres://zcode:zcode@127.0.0.1:5432/zcode_local_account
  pnpm dev:local-account:db:init
  pnpm dev:local-account:user add --username alice --name "Alice"
  pnpm dev:local-account:user add --username admin --name "Admin" --role admin

管理端:
  浏览器打开服务启动时打印的 Admin 地址；自签名证书需要手动信任。
  普通用户不会被允许登录管理端。

推荐两个终端：
  1. pnpm dev:local-account
  2. pnpm dev:desktop:test:local-account
     或 pnpm dev:web:local-account`);
}

async function main() {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    printUsage();
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    printUsage();
    return;
  }

  let service;
  try {
    service = await startLocalAccountService(options);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(
      "请确认 PostgreSQL 已启动、数据库已创建，并且已执行 pnpm dev:local-account:db:init。",
    );
    process.exitCode = 1;
    return;
  }

  console.log("Zcode-Plus 本地账号服务已启动（仅开发）");
  console.log(`  API:       ${service.apiOrigin}`);
  console.log(`  Authorize: ${service.authorizeOrigin}`);
  if (service.adminOrigin) {
    console.log(`  Admin:     ${service.adminOrigin}`);
    console.log(`  Gateway:   ${service.apiOrigin}/gateway/v1`);
  }
  if (service.database) {
    console.log(`  Database:  ${service.database}`);
  }
  console.log("  登录方式:  用户名 + 密码（浏览器授权页）");
  if (service.certificate) {
    console.log(`  Cert:      ${service.certificate.certPath}`);
    if (!service.certificate.trusted) {
      console.log(
        "  浏览器首次访问授权页会提示自签名证书；安装 mkcert 后删除该证书目录可自动生成受信任证书。",
      );
    }
  }

  try {
    const accounts = await service.accountStore.listAccounts();
    if (accounts.length === 0) {
      console.log("");
      console.log("当前还没有账号。可以二选一：");
      console.log("  1. 命令行创建：pnpm dev:local-account:user add --username alice");
      console.log("  2. 登录页点击“注册账号”");
    }
  } catch {
    // 账号数量只用于启动提示，读取失败不能影响服务本身。
  }

  console.log("");
  console.log("如果使用普通启动命令，把以下配置写入仓库根 .env.development.local：");
  console.log("");
  console.log(buildLocalAccountEnv(service));
  console.log("");
  console.log("推荐改用包裹命令，避免 dev:web 的 server 进程读取不到 .env：");
  console.log("  pnpm dev:desktop:test:local-account");
  console.log("  pnpm dev:web:local-account");

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    await service.close();
    process.exit(0);
  };
  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectRun) {
  void main();
}

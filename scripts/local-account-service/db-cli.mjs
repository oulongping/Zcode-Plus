#!/usr/bin/env node
/**
 * 初始化本地账号服务数据库表。
 * 用法：pnpm dev:local-account:db:init [--database-url postgres://...]
 */
import { createPostgresAccountStore, describeDatabaseUrl, resolveDatabaseUrl } from "./db.mjs";

function parseArgs(argv) {
  const options = {};
  // `pnpm dev:local-account:db:init` 会传入 init；允许省略或显式传入。
  const args = argv[0] === "init" ? argv.slice(1) : argv;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--database-url") {
      options.databaseUrl = args[++index];
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return options;
}

function printUsage() {
  console.log(`用法: pnpm dev:local-account:db:init [--database-url postgres://...]

连接串默认读取 LOCAL_ACCOUNT_DATABASE_URL，其次仓库根 .env.local /
.env.development.local。脚本保留在 scripts/local-account-service/schema.sql。`);
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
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

  let store;
  try {
    const databaseUrl = resolveDatabaseUrl({ databaseUrl: options.databaseUrl });
    store = createPostgresAccountStore({ databaseUrl });
    await store.ensureSchema();
    console.log(`schema 初始化完成：${describeDatabaseUrl(databaseUrl)}`);
  } catch (error) {
    console.error(`schema 初始化失败：${error instanceof Error ? error.message : String(error)}`);
    console.error("请确认 PostgreSQL 已启动、数据库已创建，并检查 LOCAL_ACCOUNT_DATABASE_URL。");
    process.exitCode = 1;
  } finally {
    await store?.close();
  }
}

void main();

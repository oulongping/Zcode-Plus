#!/usr/bin/env node
/**
 * 用本地账号服务启动 dev:web 或 dev:desktop:test（仅开发）。
 *
 * dev:web 的 OAuth 在本地 server 进程执行，不会读取 .env 文件；
 * 这里把账号服务地址直接注入子进程环境，避免继续走官方登录。
 */
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  LOCAL_ACCOUNT_API_ORIGIN,
  LOCAL_ACCOUNT_AUTHORIZE_ORIGIN,
  buildLocalAccountProcessEnv,
} from "./local-account-service/env.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TARGETS = new Set(["web", "desktop"]);
const target = process.argv[2]?.trim();
const dryRun = process.argv.includes("--dry-run");

function printUsage() {
  console.log(`用法: node scripts/dev-local-account-app.mjs <web|desktop> [--dry-run]

  web       启动 pnpm dev:web
  desktop   启动 pnpm dev:desktop:test
  --dry-run 只打印注入的环境变量，不启动子进程

启动前需要先在另一个终端运行 pnpm dev:local-account。`);
}

async function assertAccountServiceRunning() {
  try {
    const response = await fetch(`${LOCAL_ACCOUNT_API_ORIGIN}/health`, {
      signal: AbortSignal.timeout(1_500),
    });
    if (!response.ok) {
      throw new Error(`health check failed: HTTP ${response.status}`);
    }
  } catch {
    console.error(`本地账号服务未启动：${LOCAL_ACCOUNT_API_ORIGIN}`);
    console.error("请先在另一个终端运行：pnpm dev:local-account");
    process.exitCode = 1;
    return false;
  }
  return true;
}

if (!TARGETS.has(target)) {
  printUsage();
  process.exitCode = 1;
} else {
  const localEnv = {
    ...buildLocalAccountProcessEnv({
      apiOrigin: LOCAL_ACCOUNT_API_ORIGIN,
      authorizeOrigin: LOCAL_ACCOUNT_AUTHORIZE_ORIGIN,
    }),
    ZAI_OAUTH_ORIGIN: LOCAL_ACCOUNT_AUTHORIZE_ORIGIN,
  };
  const env = { ...process.env, ...localEnv };
  // 旧入口可能由 shell 残留；ZCODE_BASE_URL 已优先，仍显式清掉避免其他读取点误用。
  delete env.ZCODE_ENDPOINT_ORIGIN;

  if (dryRun) {
    console.log(JSON.stringify(localEnv, null, 2));
    process.exit(0);
  }

  if (await assertAccountServiceRunning()) {
    console.log("使用本地账号服务：");
    console.log(`  API:       ${LOCAL_ACCOUNT_API_ORIGIN}`);
    console.log(`  Authorize: ${LOCAL_ACCOUNT_AUTHORIZE_ORIGIN}`);
    console.log(
      target === "desktop"
        ? "启动桌面端；如果当前已登录官方账号，请先在应用内退出登录。"
        : "启动 Web；如果之前登录过官方账号，请在页面里切换账号或清除站点会话。",
    );

    const child =
      target === "web"
        ? spawn(process.platform === "win32" ? "pnpm.cmd" : "pnpm", ["dev:web"], {
            cwd: REPO_ROOT,
            env,
            stdio: "inherit",
            shell: process.platform === "win32",
          })
        : spawn(process.execPath, [resolve(REPO_ROOT, "scripts/dev-desktop-env.mjs"), "test"], {
            cwd: REPO_ROOT,
            env,
            stdio: "inherit",
          });

    const forwardSignal = (signal) => {
      child.kill(signal);
    };
    process.on("SIGINT", () => forwardSignal("SIGINT"));
    process.on("SIGTERM", () => forwardSignal("SIGTERM"));
    child.on("error", (error) => {
      console.error(`启动失败：${error.message}`);
      process.exitCode = 1;
    });
    child.on("exit", (code, signal) => {
      process.exitCode = signal ? 1 : (code ?? 0);
    });
  }
}

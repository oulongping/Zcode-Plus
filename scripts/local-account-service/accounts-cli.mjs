#!/usr/bin/env node
/**
 * 本地账号服务账号管理 CLI（仅开发）。
 * 密码只写入 scrypt hash；列表不输出任何密码材料。
 */
import { AccountAlreadyExistsError, AccountNotFoundError } from "./errors.mjs";
import { createPostgresAccountStore, resolveDatabaseUrl } from "./db.mjs";
import { PASSWORD_MIN_LENGTH } from "./passwords.mjs";

function parseArgs(argv) {
  const options = { command: argv[0]?.trim() };
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--username":
        options.username = argv[++index];
        break;
      case "--name":
        options.displayName = argv[++index];
        break;
      case "--email":
        options.email = argv[++index];
        break;
      case "--password":
        options.password = argv[++index];
        break;
      case "--database-url":
        options.databaseUrl = argv[++index];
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
  console.log(`用法:
  pnpm dev:local-account:user add --username alice [--name "Alice"] [--email a@b.c]
  pnpm dev:local-account:user list
  pnpm dev:local-account:user reset-password --username alice
  pnpm dev:local-account:user disable --username alice
  pnpm dev:local-account:user enable --username alice

密码默认在终端隐藏输入并二次确认；自动化可使用 --password 或
LOCAL_ACCOUNT_PASSWORD（可能进入 shell history）。
连接串读取 LOCAL_ACCOUNT_DATABASE_URL 或仓库根 .env.development.local。`);
}

function readHiddenLine(prompt) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      reject(new Error("当前不是交互终端；请使用 --password 或 LOCAL_ACCOUNT_PASSWORD 传入密码。"));
      return;
    }
    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
    };
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\u0003") {
          cleanup();
          process.stdout.write("\n");
          reject(new Error("已取消"));
          return;
        }
        if (char === "\r" || char === "\n") {
          cleanup();
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (char === "\u007f" || char === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            process.stdout.write("\b \b");
          }
          continue;
        }
        if (char === "\u001b") {
          continue;
        }
        value += char;
        process.stdout.write("*");
      }
    };
    stdin.on("data", onData);
  });
}

async function readPassword(options) {
  const fromFlag = typeof options.password === "string" ? options.password : "";
  const fromEnv = process.env.LOCAL_ACCOUNT_PASSWORD ?? "";
  if (fromFlag) {
    console.warn("警告：--password 可能进入 shell history；仅建议本地临时使用。");
    return fromFlag;
  }
  if (fromEnv) {
    return fromEnv;
  }
  const first = await readHiddenLine("密码: ");
  const second = await readHiddenLine("确认密码: ");
  if (first !== second) {
    throw new Error("两次输入的密码不一致");
  }
  return first;
}

function printAccountTable(accounts) {
  if (accounts.length === 0) {
    console.log("(没有账号)");
    return;
  }
  console.table(
    accounts.map((account) => ({
      id: account.id,
      username: account.username,
      display_name: account.displayName,
      disabled: account.disabled,
      created_at: account.createdAt,
    })),
  );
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
  if (options.help || !options.command) {
    printUsage();
    process.exitCode = options.command ? 0 : 1;
    return;
  }

  const command = options.command;
  const requiresUsername = ["add", "reset-password", "disable", "enable"].includes(command);
  if (!["add", "list", "reset-password", "disable", "enable"].includes(command)) {
    console.error(`未知命令: ${command}`);
    printUsage();
    process.exitCode = 1;
    return;
  }
  if (requiresUsername && !options.username?.trim()) {
    console.error("缺少 --username");
    process.exitCode = 1;
    return;
  }

  let store;
  try {
    const databaseUrl = resolveDatabaseUrl({ databaseUrl: options.databaseUrl });
    store = createPostgresAccountStore({ databaseUrl });
    await store.ensureSchema();

    if (command === "add") {
      const password = await readPassword(options);
      if (password.length < PASSWORD_MIN_LENGTH) {
        throw new Error(`密码至少需要 ${PASSWORD_MIN_LENGTH} 个字符`);
      }
      const account = await store.createAccount({
        username: options.username,
        displayName: options.displayName,
        email: options.email,
        password,
      });
      console.log(`账号已创建：${account.username} (${account.displayName}) id=${account.id}`);
    } else if (command === "list") {
      printAccountTable(await store.listAccounts());
    } else if (command === "reset-password") {
      const password = await readPassword(options);
      await store.updatePassword(options.username, password);
      console.log(`密码已重置：${options.username.trim().toLowerCase()}`);
    } else {
      const disabled = command === "disable";
      await store.setDisabled(options.username, disabled);
      console.log(`${disabled ? "已禁用" : "已启用"}：${options.username.trim().toLowerCase()}`);
    }
  } catch (error) {
    if (error instanceof AccountAlreadyExistsError) {
      console.error("创建失败：用户名已存在");
    } else if (error instanceof AccountNotFoundError) {
      console.error("操作失败：账号不存在");
    } else {
      console.error(`操作失败：${error instanceof Error ? error.message : String(error)}`);
    }
    process.exitCode = 1;
  } finally {
    await store?.close();
  }
}

void main();

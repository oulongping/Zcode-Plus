/**
 * 把 dotenv 文件转换为 shell `export` 语句，供 run-local-account-service.sh eval。
 * 显式进程环境变量优先：文件中同名键不会覆盖已经导出的值。
 * 用法：node scripts/local-account-service/env-file-exports.mjs <file> [file...]
 */
import { existsSync, readFileSync } from "node:fs";
import { parseDotenv } from "./db.mjs";

const values = {};
for (const file of process.argv.slice(2)) {
  if (!existsSync(file)) {
    continue;
  }
  Object.assign(values, parseDotenv(readFileSync(file, "utf8")));
}

// shell 单引号内的字面量；单引号本身用 '\'' 转义，避免值里的 $、反引号被展开。
const quote = String.fromCharCode(39);
for (const [key, value] of Object.entries(values)) {
  if (process.env[key] !== undefined) {
    continue;
  }
  const escaped = String(value).split(quote).join(`${quote}\\${quote}${quote}`);
  process.stdout.write(`export ${key}=${quote}${escaped}${quote}\n`);
}

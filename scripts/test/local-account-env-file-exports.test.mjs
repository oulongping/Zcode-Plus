import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const script = resolve(import.meta.dirname, "../local-account-service/env-file-exports.mjs");

test("env file exports preserve shell-sensitive values and explicit env priority", () => {
  const directory = mkdtempSync(join(tmpdir(), "zcode-env-exports-"));
  try {
    const file = join(directory, "local-account.env");
    writeFileSync(
      file,
      [
        "LOCAL_ACCOUNT_DATABASE_URL=postgres://user:pass@host/db",
        "LOCAL_ACCOUNT_WEB_ORIGIN=http://example:8080",
        "LOCAL_ACCOUNT_CLIENT_LATEST_VERSION=4.2.0",
        "LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY='client-packages/ZCode 4.2.dmg'",
        "SPECIAL='a$b`c'",
        "EXPLICIT=from-file",
      ].join("\n"),
    );

    const output = execFileSync(process.execPath, [script, file], {
      encoding: "utf8",
      env: { ...process.env, EXPLICIT: "from-env" },
    });

    assert.match(output, /export LOCAL_ACCOUNT_DATABASE_URL='postgres:\/\/user:pass@host\/db'/u);
    assert.match(
      output,
      /export LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY='client-packages\/ZCode 4\.2\.dmg'/u,
    );
    assert.match(output, /export SPECIAL='a\$b`c'/u);
    // 显式环境变量优先：文件中同名键不能覆盖已导出的值。
    assert.doesNotMatch(output, /EXPLICIT=/u);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

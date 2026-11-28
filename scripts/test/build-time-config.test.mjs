import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  createBuildTimeConfigDefines,
  createPackagedDeploymentEnvDefine,
  resolveBuildTimeConfig,
} from "../build-time-config.mjs";

const dir = await mkdtemp(join(tmpdir(), "zcode-build-time-config-"));
after(() => rm(dir, { recursive: true, force: true }));

async function writeDefaults(name, content) {
  const path = join(dir, name);
  await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

test("没有私有默认配置也没有环境变量时三项能力都关闭", async () => {
  const config = await resolveBuildTimeConfig({}, { defaultsPath: join(dir, "missing.json") });
  assert.deepEqual(config, {
    armsRumEndpoint: "",
    telemetryReportEndpoint: "",
    autoUpdateEnabled: false,
    deploymentMode: "official",
    deploymentEnv: {},
  });
});

test("私有默认配置启用三项能力", async () => {
  const defaultsPath = await writeDefaults("defaults.json", {
    ZCODE_ARMS_RUM_ENDPOINT: " https://rum.example.com/x ",
    ZCODE_TELEMETRY_REPORT_ENDPOINT: "https://report.example.com/event",
    ZCODE_AUTO_UPDATE: "1",
  });
  assert.deepEqual(await resolveBuildTimeConfig({}, { defaultsPath }), {
    armsRumEndpoint: "https://rum.example.com/x",
    telemetryReportEndpoint: "https://report.example.com/event",
    autoUpdateEnabled: true,
    deploymentMode: "official",
    deploymentEnv: {},
  });
});

test("环境变量优先于私有默认配置，显式空字符串关闭单项能力", async () => {
  const defaultsPath = await writeDefaults("override.json", {
    ZCODE_ARMS_RUM_ENDPOINT: "https://rum.example.com/x",
    ZCODE_TELEMETRY_REPORT_ENDPOINT: "https://report.example.com/event",
    ZCODE_AUTO_UPDATE: "true",
  });
  const config = await resolveBuildTimeConfig(
    {
      ZCODE_ARMS_RUM_ENDPOINT: "",
      ZCODE_TELEMETRY_REPORT_ENDPOINT: "https://other.example.com/event",
      ZCODE_AUTO_UPDATE: "0",
    },
    { defaultsPath },
  );
  assert.deepEqual(config, {
    armsRumEndpoint: "",
    telemetryReportEndpoint: "https://other.example.com/event",
    autoUpdateEnabled: false,
    deploymentMode: "official",
    deploymentEnv: {},
  });
});

test("私有默认配置格式错误时直接报错，不静默关闭", async () => {
  const defaultsPath = await writeDefaults("broken.json", "[1]");
  await assert.rejects(resolveBuildTimeConfig({}, { defaultsPath }), /必须是 JSON 对象/);
});

test("define 以 JSON 字面量注入", () => {
  assert.deepEqual(
    createBuildTimeConfigDefines({
      armsRumEndpoint: "https://rum.example.com/x",
      telemetryReportEndpoint: "",
      autoUpdateEnabled: true,
      deploymentMode: "official",
      deploymentEnv: {},
    }),
    {
      __ZCODE_ARMS_RUM_ENDPOINT__: '"https://rum.example.com/x"',
      __ZCODE_TELEMETRY_REPORT_ENDPOINT__: '""',
      __ZCODE_AUTO_UPDATE_ENABLED__: "true",
      __ZCODE_DEPLOYMENT_MODE__: '"official"',
      __ZCODE_ALLOW_INSECURE_AUTHORIZE__: "false",
    },
  );
});

test("私有化构建注入自建地址并强制关闭自动更新", async () => {
  const defaultsPath = await writeDefaults("private-defaults.json", {
    ZCODE_AUTO_UPDATE: "1",
  });
  const config = await resolveBuildTimeConfig(
    {
      ZCODE_DEPLOYMENT_MODE: "private",
      ZCODE_BASE_URL: " http://192.168.1.10:4780 ",
      ZAI_OAUTH_USERINFO_URL: "http://192.168.1.10:4780/api/oauth/userinfo",
      ZCODE_ALLOW_INSECURE_AUTHORIZE: "yes",
    },
    { defaultsPath },
  );
  assert.deepEqual(config, {
    armsRumEndpoint: "",
    telemetryReportEndpoint: "",
    autoUpdateEnabled: false,
    deploymentMode: "private",
    deploymentEnv: {
      ZCODE_DEPLOYMENT_MODE: "private",
      ZCODE_BASE_URL: "http://192.168.1.10:4780",
      ZAI_OAUTH_USERINFO_URL: "http://192.168.1.10:4780/api/oauth/userinfo",
      ZCODE_ALLOW_INSECURE_AUTHORIZE: "1",
    },
  });
  assert.deepEqual(createBuildTimeConfigDefines(config), {
    __ZCODE_ARMS_RUM_ENDPOINT__: '""',
    __ZCODE_TELEMETRY_REPORT_ENDPOINT__: '""',
    __ZCODE_AUTO_UPDATE_ENABLED__: "false",
    __ZCODE_DEPLOYMENT_MODE__: '"private"',
    __ZCODE_ALLOW_INSECURE_AUTHORIZE__: "true",
  });
  assert.deepEqual(createPackagedDeploymentEnvDefine(config), {
    __ZCODE_PACKAGED_DEPLOYMENT_ENV__: JSON.stringify(config.deploymentEnv),
  });
});

test("私有化构建缺少控制面地址或地址非法时失败", async () => {
  await assert.rejects(
    resolveBuildTimeConfig(
      { ZCODE_DEPLOYMENT_MODE: "private" },
      { defaultsPath: join(dir, "missing.json") },
    ),
    /ZCODE_BASE_URL/,
  );
  await assert.rejects(
    resolveBuildTimeConfig(
      { ZCODE_DEPLOYMENT_MODE: "private", ZCODE_BASE_URL: "ftp://example.com" },
      { defaultsPath: join(dir, "missing.json") },
    ),
    /ZCODE_BASE_URL/,
  );
  await assert.rejects(
    resolveBuildTimeConfig(
      { ZCODE_DEPLOYMENT_MODE: "private", ZCODE_BASE_URL: "http://user:pass@example.com" },
      { defaultsPath: join(dir, "missing.json") },
    ),
    /ZCODE_BASE_URL/,
  );
});

test("未知部署模式直接失败，官方构建忽略 insecure authorize 开关", async () => {
  await assert.rejects(
    resolveBuildTimeConfig(
      { ZCODE_DEPLOYMENT_MODE: "lan" },
      { defaultsPath: join(dir, "missing.json") },
    ),
    /ZCODE_DEPLOYMENT_MODE/,
  );
  const config = await resolveBuildTimeConfig(
    { ZCODE_ALLOW_INSECURE_AUTHORIZE: "1" },
    { defaultsPath: join(dir, "missing.json") },
  );
  assert.equal(config.deploymentMode, "official");
  assert.deepEqual(config.deploymentEnv, {});
});

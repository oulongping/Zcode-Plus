/** 管理端客户端更新配置：写入 admin_settings.client_update，覆盖环境变量。 */
import {
  normalizeClientUpdateConfig,
  readStoredClientUpdateConfig,
} from "./client-update-config.mjs";
import { getOrComputeClientPackageMetadata } from "./client-package-metadata.mjs";

function collectPackageKeys(config) {
  return [
    ...new Set(
      [
        config.packageKey,
        ...Object.values(config.platformPackageKeys),
        ...Object.values(config.autoUpdatePackageKeys ?? {}),
      ].filter(Boolean),
    ),
  ];
}

/** 页面下拉只展示已上传对象，保存时再校验一次，避免手工输入或并发删除导致 404。 */
async function assertPackagesExist(keys, objectStorage) {
  if (keys.length === 0) {
    return;
  }
  if (!objectStorage) {
    throw new Error("对象存储未配置，无法校验安装包对象键");
  }
  for (const key of keys) {
    const head = await objectStorage.headObject(key);
    if (!head) {
      throw new Error(`安装包不存在或已被删除：${key}`);
    }
  }
}

export function createAdminClientUpdateOperations({ adminStore, objectStorage, audit }) {
  return {
    async getClientUpdateConfig() {
      const settings = await adminStore.getSettings();
      return readStoredClientUpdateConfig(settings.client_update);
    },

    async setClientUpdateConfig(input, actor, ip) {
      const normalized = normalizeClientUpdateConfig(input);
      await assertPackagesExist(collectPackageKeys(normalized), objectStorage);
      // 自动更新产物提前计算 sha512/size，feed 首次请求即可直接下发。
      for (const objectKey of Object.values(normalized.autoUpdatePackageKeys)) {
        const metadata = await getOrComputeClientPackageMetadata({
          objectKey,
          objectStorage,
          adminStore,
        });
        if (!metadata) {
          throw new Error(`无法读取自动更新安装包：${objectKey}`);
        }
      }
      await adminStore.setSetting("client_update", normalized);
      await audit(actor?.id ?? null, "client_update.config.update", {
        detail: {
          latestVersion: normalized.latestVersion,
          packageKey: normalized.packageKey,
          platformPackageKeys: normalized.platformPackageKeys,
          autoUpdatePackageKeys: normalized.autoUpdatePackageKeys,
          releaseName: normalized.releaseName,
          releaseNotesLength: Buffer.byteLength(normalized.releaseNotes, "utf8"),
          releaseDate: normalized.releaseDate,
        },
        ip,
      });
      return normalized;
    },
  };
}

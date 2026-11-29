/** 管理端运行时装配：store、service、session、网关与限流。 */
import { createPostgresAdminStore } from "./admin-store.mjs";
import { createPostgresClientStore } from "./client-store.mjs";
import { createPostgresModelConfigStore } from "./model-config-store.mjs";
import { createPostgresUsageStore } from "./usage-store.mjs";
import { createPostgresQuotaStore } from "./admin-quota.mjs";
import { createAdminService } from "./admin-service.mjs";
import { createAdminAuth } from "./admin-auth.mjs";
import { createSecretCipher } from "./secrets.mjs";
import { createGatewayHandler } from "./gateway.mjs";
import { createRpmLimiter } from "./quotas.mjs";
import { createFeedbackStore } from "./feedback.mjs";
import {
  createMemoryPluginPackageStore,
  createPostgresPluginPackageStore,
} from "./plugin-package-store.mjs";
import { resolvePluginMarketplaceSettings } from "./plugin-marketplace.mjs";

export function createLocalAccountAdminRuntime({
  accountStore,
  options = {},
  certDir,
  now,
  feedbackStore,
  pluginMarketplace,
  objectStorage,
}) {
  const suppliedStores =
    options.adminStore && options.modelConfigStore && options.usageStore
      ? {
          adminStore: options.adminStore,
          modelConfigStore: options.modelConfigStore,
          usageStore: options.usageStore,
        }
      : null;
  const adminStores =
    suppliedStores ??
    (accountStore.pool
      ? {
          adminStore: createPostgresAdminStore({ pool: accountStore.pool }),
          modelConfigStore: createPostgresModelConfigStore({ pool: accountStore.pool }),
          usageStore: createPostgresUsageStore({ pool: accountStore.pool }),
        }
      : null);
  // 在线记录与其他管理 store 共用同一个 pool；内存账号 store 没有 pool 时保持 null。
  const clientStore =
    options.clientStore ??
    (accountStore.pool ? createPostgresClientStore({ pool: accountStore.pool }) : null);
  // 额度与用量共用 pool；quotaStore 只保存组织池与个人分配，用量事实仍在 usageStore。
  const quotaStore =
    options.quotaStore ??
    (accountStore.pool ? createPostgresQuotaStore({ pool: accountStore.pool }) : null);
  const rpmLimiter = createRpmLimiter({ now });
  if (!adminStores || options.enableAdmin === false) {
    return {
      enabled: false,
      adminStores: null,
      adminService: null,
      adminAuth: null,
      secretCipher: null,
      gatewayHandler: null,
      clientStore: null,
      quotaStore,
      rpmLimiter,
    };
  }
  const secretCipher =
    options.secretCipher ??
    createSecretCipher({ keyDir: options.secretKeyDir ?? certDir, env: options.env });
  const resolvedFeedbackStore = feedbackStore ?? createFeedbackStore({ accountStore, now });
  const resolvedPluginMarketplace =
    pluginMarketplace ?? resolvePluginMarketplaceSettings({ env: options.env ?? process.env });
  const pluginPackageStore =
    options.pluginPackageStore ??
    (accountStore.pool
      ? createPostgresPluginPackageStore({ pool: accountStore.pool })
      : createMemoryPluginPackageStore());
  const adminService = createAdminService({
    accountStore,
    adminStore: adminStores.adminStore,
    modelConfigStore: adminStores.modelConfigStore,
    usageStore: adminStores.usageStore,
    quotaStore,
    clientStore,
    secretCipher,
    feedbackStore: resolvedFeedbackStore,
    pluginMarketplace: resolvedPluginMarketplace,
    objectStorage,
    pluginPackageStore,
  });
  const adminAuth = createAdminAuth({
    adminStore: adminStores.adminStore,
    adminService,
    now,
  });
  const gatewayHandler = createGatewayHandler({
    adminStore: adminStores.adminStore,
    modelConfigStore: adminStores.modelConfigStore,
    usageStore: adminStores.usageStore,
    quotaStore,
    clientStore,
    secretCipher,
    rpmLimiter,
    now,
  });
  return {
    enabled: true,
    adminStores,
    adminService,
    adminAuth,
    secretCipher,
    gatewayHandler,
    clientStore,
    quotaStore,
    rpmLimiter,
  };
}

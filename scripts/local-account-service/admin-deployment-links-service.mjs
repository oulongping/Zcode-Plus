/** 管理端部署链接配置：数据库覆盖环境变量与内置默认值。 */
const LINK_FIELDS = [
  ["docsUrl", "产品文档"],
  ["communityUrl", "社区"],
  ["feedbackUrl", "反馈"],
  ["termsUrl", "使用条款"],
  ["privacyUrl", "隐私说明"],
];

function normalizeLink(value, label) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return "";
  if (text.length > 500) {
    throw new Error(`${label}链接不能超过 500 个字符`);
  }
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("unsupported protocol");
    }
  } catch {
    throw new Error(`${label}链接必须是 HTTP(S) 绝对地址或留空`);
  }
  return text;
}

export function createAdminDeploymentLinkOperations({ adminStore, audit }) {
  return {
    async getDeploymentLinks() {
      const settings = await adminStore.getSettings();
      const stored = settings.deployment_links ?? {};
      return Object.fromEntries(
        LINK_FIELDS.map(([key]) => [key, typeof stored[key] === "string" ? stored[key] : ""]),
      );
    },

    async setDeploymentLinks(input, actor, ip) {
      const normalized = Object.fromEntries(
        LINK_FIELDS.map(([key, label]) => [key, normalizeLink(input?.[key], label)]),
      );
      await adminStore.setSetting("deployment_links", normalized);
      await audit(actor?.id ?? null, "settings.deployment_links.update", {
        detail: normalized,
        ip,
      });
      return normalized;
    },
  };
}

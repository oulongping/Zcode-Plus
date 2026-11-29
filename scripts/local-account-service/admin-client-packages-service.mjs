/** 管理端客户端安装包：上传/列表/删除 MinIO 中的 client-packages/ 对象。 */
import { createHash } from "node:crypto";
import { computeSha512Base64 } from "./client-package-metadata.mjs";
import { normalizeClientPackageObjectKey } from "./client-packages.mjs";

const PACKAGE_PREFIX = "client-packages/";
export const CLIENT_PACKAGE_MAX_BYTES = 500 * 1024 * 1024;

function requirePackageKey(input) {
  const key = normalizeClientPackageObjectKey(input);
  if (!key) {
    throw new Error(
      "安装包对象键无效：只支持 client-packages/ 下的 dmg、exe、msi、pkg、AppImage、deb、rpm、zip、tar.gz、tgz 文件",
    );
  }
  return key;
}

export function createAdminClientPackageOperations({ adminStore, objectStorage, audit }) {
  return {
    async listClientPackages() {
      if (!objectStorage) {
        return [];
      }
      const { items } = await objectStorage.listObjects(PACKAGE_PREFIX);
      return items
        .filter((item) => item.key.startsWith(PACKAGE_PREFIX))
        .map((item) => ({
          objectKey: item.key,
          fileName: item.key.slice(PACKAGE_PREFIX.length).split("/").at(-1) ?? item.key,
          size: item.size,
          updatedAt: item.lastModified,
        }));
    },

    async saveClientPackage({ objectKey, fileName, contentType, content }, actor, ip) {
      if (!objectStorage) {
        throw new Error("对象存储未配置，无法上传客户端安装包");
      }
      if (!Buffer.isBuffer(content) || content.length === 0) {
        throw new Error("安装包内容为空");
      }
      if (content.length > CLIENT_PACKAGE_MAX_BYTES) {
        throw new Error(
          `单个安装包不能超过 ${Math.floor(CLIENT_PACKAGE_MAX_BYTES / 1024 / 1024)}MB`,
        );
      }

      const normalizedKey = requirePackageKey(objectKey || fileName);
      const normalizedFileName =
        typeof fileName === "string" && fileName.trim()
          ? fileName.trim()
          : (normalizedKey.split("/").at(-1) ?? normalizedKey);
      const sha256 = createHash("sha256").update(content).digest("hex");
      const sha512 = computeSha512Base64(content);
      await objectStorage.putObject(
        normalizedKey,
        content,
        contentType || "application/octet-stream",
      );
      const head = await objectStorage.headObject(normalizedKey).catch(() => null);
      await adminStore?.upsertClientPackageMetadata?.({
        objectKey: normalizedKey,
        size: content.length,
        sha512Base64: sha512,
        etag: head?.etag ?? "",
      });
      await audit(actor?.id ?? null, "client_packages.package.upload", {
        targetType: "client_package",
        targetId: normalizedKey,
        detail: {
          objectKey: normalizedKey,
          fileName: normalizedFileName,
          size: content.length,
          sha256,
          sha512,
        },
        ip,
      });
      return {
        objectKey: normalizedKey,
        fileName: normalizedFileName,
        contentType: contentType || "application/octet-stream",
        size: content.length,
        sha256,
        sha512,
      };
    },

    async deleteClientPackage(objectKey, actor, ip) {
      if (!objectStorage) {
        throw new Error("对象存储未配置，无法删除客户端安装包");
      }
      const normalizedKey = requirePackageKey(objectKey);
      const head = await objectStorage.headObject(normalizedKey);
      if (!head) {
        throw new Error("安装包不存在");
      }
      await objectStorage.deleteObject(normalizedKey);
      await adminStore?.deleteClientPackageMetadata?.(normalizedKey);
      await audit(actor?.id ?? null, "client_packages.package.delete", {
        targetType: "client_package",
        targetId: normalizedKey,
        detail: { objectKey: normalizedKey },
        ip,
      });
      return { deleted: true, objectKey: normalizedKey };
    },
  };
}

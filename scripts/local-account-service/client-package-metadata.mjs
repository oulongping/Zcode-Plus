/**
 * 客户端安装包校验值缓存：electron-updater feed 需要 sha512(base64) 与 size。
 * 管理端上传时可直接计算；通过 mc 等方式写入 MinIO 的对象在首次 feed 请求时流式计算并缓存。
 */
import { createHash } from "node:crypto";
import { Readable } from "node:stream";

const inFlight = new Map();

export function computeSha512Base64(buffer) {
  return createHash("sha512").update(buffer).digest("base64");
}

function isFreshMetadata(cached, head) {
  if (!cached || !head) {
    return false;
  }
  if (Number(cached.size) !== Number(head.size)) {
    return false;
  }
  const cachedEtag = String(cached.etag ?? "").trim();
  const headEtag = String(head.etag ?? "").trim();
  return !cachedEtag || !headEtag || cachedEtag === headEtag;
}

async function hashObject(objectStorage, objectKey) {
  const upstream = await objectStorage.getObject(objectKey);
  if (!upstream?.body) {
    return null;
  }
  const hash = createHash("sha512");
  let size = 0;
  for await (const chunk of Readable.fromWeb(upstream.body)) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { size, sha512Base64: hash.digest("base64") };
}

/** 命中 size/etag 缓存直接返回；缺失或对象被替换时重算，并发请求复用同一任务。 */
export async function getOrComputeClientPackageMetadata({ objectKey, objectStorage, adminStore }) {
  if (!objectStorage) {
    return null;
  }
  const head = await objectStorage.headObject(objectKey);
  if (!head) {
    return null;
  }

  const cached = await adminStore?.getClientPackageMetadata?.(objectKey);
  if (isFreshMetadata(cached, head)) {
    return cached;
  }

  const existing = inFlight.get(objectKey);
  if (existing) {
    return existing;
  }

  const task = (async () => {
    const digest = await hashObject(objectStorage, objectKey);
    if (!digest) {
      return null;
    }
    const metadata = {
      objectKey,
      size: digest.size,
      sha512Base64: digest.sha512Base64,
      etag: head.etag ?? "",
    };
    await adminStore?.upsertClientPackageMetadata?.(metadata);
    return { ...metadata, computedAt: new Date().toISOString() };
  })().finally(() => {
    inFlight.delete(objectKey);
  });

  inFlight.set(objectKey, task);
  return task;
}

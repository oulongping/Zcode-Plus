/**
 * 最小 S3/MinIO 客户端（SigV4）。
 * 账号服务用服务端凭据读写对象，客户端只访问账号服务的代理路由，不直接暴露 MinIO。
 */
import { createHash, createHmac } from "node:crypto";

const EMPTY_SHA256 = sha256Hex("");
const MAX_LIST_KEYS = 1000;

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function hmac(key, value) {
  return createHmac("sha256", key).update(value).digest();
}

function encodeRfc3986(value) {
  return encodeURIComponent(value).replace(
    /[!'()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function canonicalQuery(url) {
  const entries = [...url.searchParams.entries()].sort(
    ([leftKey, leftValue], [rightKey, rightValue]) =>
      leftKey === rightKey ? leftValue.localeCompare(rightValue) : leftKey.localeCompare(rightKey),
  );
  return entries.map(([key, value]) => `${encodeRfc3986(key)}=${encodeRfc3986(value)}`).join("&");
}

function normalizeHeaders(headers) {
  const normalized = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined || value === null) continue;
    normalized[key.toLowerCase()] = String(value).trim().replace(/\s+/gu, " ");
  }
  return normalized;
}

function resolveConfig(env) {
  const endpointRaw = env.MINIO_ENDPOINT?.trim() || "http://127.0.0.1:9000";
  let endpoint;
  try {
    endpoint = new URL(endpointRaw);
  } catch {
    throw new Error("MINIO_ENDPOINT 不是合法 URL");
  }
  if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") {
    throw new Error("MINIO_ENDPOINT 必须是 HTTP(S) 地址");
  }
  return {
    endpoint: endpoint.toString().replace(/\/+$/u, ""),
    accessKey: env.MINIO_ACCESS_KEY?.trim() || "minioadmin",
    secretKey: env.MINIO_SECRET_KEY?.trim() || "minioadmin",
    bucket: env.MINIO_BUCKET?.trim() || "zcode-private",
    region: env.MINIO_REGION?.trim() || "us-east-1",
  };
}

function decodeXml(value) {
  return String(value ?? "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function readXmlTag(xml, tag) {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "u").exec(xml);
  return match ? decodeXml(match[1]) : "";
}

export function createOptionalObjectStorage({ env = process.env } = {}) {
  try {
    return createObjectStorage({ env });
  } catch (error) {
    console.warn("[local-account] object storage disabled", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export function createObjectStorage({ env = process.env, fetchImpl = fetch } = {}) {
  const config = resolveConfig(env);
  let bucketReady;

  async function request(method, objectKey, { body, headers = {}, query } = {}) {
    const base = new URL(config.endpoint);
    const encodedKey = objectKey
      ? objectKey.split("/").filter(Boolean).map(encodeRfc3986).join("/")
      : "";
    const url = new URL(config.endpoint);
    url.pathname = `${base.pathname.replace(/\/+$/u, "")}/${encodeRfc3986(config.bucket)}${
      encodedKey ? `/${encodedKey}` : ""
    }`;
    for (const [key, value] of Object.entries(query ?? {})) {
      url.searchParams.set(key, String(value));
    }

    const payload = body ?? "";
    const payloadHash = body ? sha256Hex(payload) : EMPTY_SHA256;
    const now = new Date();
    const amzDate = now
      .toISOString()
      .replace(/[-:]/gu, "")
      .replace(/\.\d{3}/u, "");
    const dateStamp = amzDate.slice(0, 8);
    const signedHeaders = normalizeHeaders({
      ...headers,
      host: url.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
    });
    const sortedHeaderKeys = Object.keys(signedHeaders).sort();
    const canonicalHeaders = sortedHeaderKeys
      .map((key) => `${key}:${signedHeaders[key]}\n`)
      .join("");
    const signedHeaderNames = sortedHeaderKeys.join(";");
    const canonicalRequest = [
      method,
      url.pathname,
      canonicalQuery(url),
      canonicalHeaders,
      signedHeaderNames,
      payloadHash,
    ].join("\n");
    const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join("\n");
    const signingKey = hmac(
      hmac(hmac(hmac(`AWS4${config.secretKey}`, dateStamp), config.region), "s3"),
      "aws4_request",
    );
    const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
    const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKey}/${credentialScope}, SignedHeaders=${signedHeaderNames}, Signature=${signature}`;

    return fetchImpl(url, {
      method,
      headers: { ...signedHeaders, authorization },
      ...(body ? { body } : {}),
    });
  }

  function ensureBucket() {
    if (!bucketReady) {
      bucketReady = (async () => {
        const head = await request("HEAD", "");
        if (head.status === 200) return;
        if (head.status !== 404) {
          throw new Error(`MinIO bucket 检查失败：HTTP ${head.status}`);
        }
        const created = await request("PUT", "");
        if (created.status !== 200 && created.status !== 201) {
          throw new Error(`MinIO bucket 创建失败：HTTP ${created.status}`);
        }
      })().catch((error) => {
        bucketReady = undefined;
        throw error;
      });
    }
    return bucketReady;
  }

  return {
    config,
    async ensureBucket() {
      await ensureBucket();
    },
    async putObject(key, body, contentType = "application/octet-stream") {
      await ensureBucket();
      const response = await request("PUT", key, {
        body,
        headers: { "content-type": contentType },
      });
      if (response.status !== 200 && response.status !== 201) {
        throw new Error(`MinIO 上传失败：HTTP ${response.status}`);
      }
    },
    async getObject(key) {
      await ensureBucket();
      const response = await request("GET", key);
      if (response.status === 404) return null;
      if (response.status !== 200) {
        throw new Error(`MinIO 读取失败：HTTP ${response.status}`);
      }
      return response;
    },
    async headObject(key) {
      await ensureBucket();
      const response = await request("HEAD", key);
      if (response.status === 404) return null;
      if (response.status !== 200) {
        throw new Error(`MinIO 查询失败：HTTP ${response.status}`);
      }
      return {
        size: Number(response.headers.get("content-length") ?? 0),
        contentType: response.headers.get("content-type") ?? "application/octet-stream",
        etag: response.headers.get("etag") ?? "",
      };
    },
    async deleteObject(key) {
      await ensureBucket();
      const response = await request("DELETE", key);
      if (response.status !== 204 && response.status !== 200 && response.status !== 404) {
        throw new Error(`MinIO 删除失败：HTTP ${response.status}`);
      }
    },
    async listObjects(prefix = "") {
      await ensureBucket();
      const response = await request("GET", "", {
        query: { "list-type": "2", prefix, "max-keys": MAX_LIST_KEYS },
      });
      if (response.status !== 200) {
        throw new Error(`MinIO 列表失败：HTTP ${response.status}`);
      }
      const xml = await response.text();
      const items = [];
      const contentsPattern = /<Contents>([\s\S]*?)<\/Contents>/gu;
      let match;
      while ((match = contentsPattern.exec(xml))) {
        const body = match[1];
        items.push({
          key: readXmlTag(body, "Key"),
          size: Number(readXmlTag(body, "Size") || 0),
          lastModified: readXmlTag(body, "LastModified"),
        });
      }
      return { items, truncated: /<IsTruncated>true<\/IsTruncated>/u.test(xml) };
    },
  };
}

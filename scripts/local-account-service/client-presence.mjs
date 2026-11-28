/**
 * 客户端在线信息解析：只读请求头与 socket，不信任 X-Forwarded-For（本地服务不经过代理）。
 * 设备身份来自客户端自报的 X-Device-Mid，仅用于在线观测与软性封禁，不参与鉴权。
 */
const HEADER_MAX_LENGTH = 200;

function readHeader(request, name) {
  const value = request.headers?.[name];
  const text = Array.isArray(value) ? value[0] : value;
  return typeof text === "string" ? text.trim().slice(0, HEADER_MAX_LENGTH) : "";
}

/** IPv4-mapped IPv6 归一成 IPv4；本机回环显示为 127.0.0.1。 */
export function normalizeClientIp(request) {
  const raw = request.socket?.remoteAddress ?? "";
  if (raw.startsWith("::ffff:")) return raw.slice("::ffff:".length);
  return raw === "::1" ? "127.0.0.1" : raw;
}

export function readClientDeviceId(request) {
  return readHeader(request, "x-device-mid");
}

export function readClientDeviceInfo(request) {
  const platform = readHeader(request, "x-platform");
  const osCategory = readHeader(request, "x-os-category");
  return {
    deviceId: readClientDeviceId(request),
    platform: platform || osCategory || null,
    appVersion: readHeader(request, "x-zcode-app-version") || null,
    osVersion: readHeader(request, "x-os-version") || null,
    clientLanguage: readHeader(request, "x-client-language") || null,
    clientTimezone: readHeader(request, "x-client-timezone") || null,
    ip: normalizeClientIp(request) || null,
  };
}

/** 设备身份缺省时无法归属，直接放行（老客户端仍可用）。 */
export async function isBlockedClientDevice(clientStore, request) {
  const deviceId = readClientDeviceId(request);
  if (!deviceId || !clientStore) return false;
  return await clientStore.isDeviceBlocked(deviceId);
}

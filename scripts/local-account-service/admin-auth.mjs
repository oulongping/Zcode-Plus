/** 管理端会话、Cookie 与 CSRF 校验。 */
import { timingSafeEqual } from "node:crypto";
import { hasPermission } from "./admin-store.mjs";
import { readClientIp } from "./http-utils.mjs";
import { createOpaqueToken, hashToken } from "./ids.mjs";
import { createAttemptLimiter } from "./limits.mjs";

export const ADMIN_SESSION_COOKIE = "zcode_admin_session";
export const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const SLIDING_RENEW_MS = 60 * 1000;
const LOGIN_RATE_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_RATE_MAX_ATTEMPTS = 5;

export function parseCookies(header) {
  const cookies = {};
  if (typeof header !== "string") {
    return cookies;
  }
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) {
      continue;
    }
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) {
      try {
        cookies[name] = decodeURIComponent(value);
      } catch {
        cookies[name] = value;
      }
    }
  }
  return cookies;
}

export function buildSessionCookie(token, { secure, maxAgeSeconds }) {
  const parts = [
    `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildClearSessionCookie({ secure }) {
  return buildSessionCookie("", { secure, maxAgeSeconds: 0 });
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left ?? ""));
  const b = Buffer.from(String(right ?? ""));
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export function createAdminAuth({
  adminStore,
  adminService,
  now = Date.now,
  sessionTtlMs = ADMIN_SESSION_TTL_MS,
  loginLimiter = createAttemptLimiter({
    windowMs: LOGIN_RATE_WINDOW_MS,
    maxAttempts: LOGIN_RATE_MAX_ATTEMPTS,
    now,
  }),
}) {
  const issueSession = async (request, account) => {
    const token = createOpaqueToken();
    const csrfToken = createOpaqueToken();
    const session = await adminStore.createAdminSession({
      accountId: account.id,
      tokenHash: hashToken(token),
      csrfToken,
      userAgent: request.headers["user-agent"] ?? null,
      ip: readClientIp(request),
      ttlMs: sessionTtlMs,
    });
    return { session, token };
  };

  return {
    readClientIp,
    hasPermission,
    async login(request, username, password) {
      const key = `${String(username ?? "")
        .trim()
        .toLowerCase()}|${readClientIp(request)}`;
      if (loginLimiter.isBlocked(key)) {
        return { ok: false, error: "尝试次数过多，请稍后再试" };
      }
      const verified = await adminService.verifyAdminCredentials(username, password, {
        ip: readClientIp(request),
      });
      if (!verified) {
        loginLimiter.recordFailure(key);
        return { ok: false, error: "用户名或密码错误，或没有管理权限" };
      }
      loginLimiter.reset(key);
      const { session, token } = await issueSession(request, verified.account);
      return { ok: true, session, token, account: verified.account, access: verified.access };
    },
    async readSession(request) {
      const cookies = parseCookies(request.headers.cookie);
      const token = cookies[ADMIN_SESSION_COOKIE];
      if (!token) {
        return null;
      }
      const session = await adminStore.findAdminSession(hashToken(token), now());
      if (!session) {
        return null;
      }
      if (session.account?.disabled) {
        await adminStore.deleteAdminSession(session.id);
        return null;
      }
      const lastSeen = session.lastSeenAt ? new Date(session.lastSeenAt).getTime() : 0;
      if (now() - lastSeen > SLIDING_RENEW_MS) {
        const expiresAt = new Date(now() + sessionTtlMs);
        await adminStore.touchAdminSession(session.id, new Date(now()), expiresAt);
        session.lastSeenAt = new Date(now()).toISOString();
        session.expiresAt = expiresAt.toISOString();
      }
      const access = await adminStore.getAccountAccess(session.accountId);
      return { session, token, access };
    },
    async logout(request) {
      const cookies = parseCookies(request.headers.cookie);
      const token = cookies[ADMIN_SESSION_COOKIE];
      if (!token) {
        return;
      }
      const session = await adminStore.findAdminSession(hashToken(token), now());
      if (session) {
        await adminStore.deleteAdminSession(session.id);
      }
    },
    verifyCsrf(session, token) {
      return Boolean(session && token) && safeEqual(session.csrfToken, token);
    },
  };
}

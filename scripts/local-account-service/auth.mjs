/** 本地账号密码校验与失败限流。 */
import { readClientIp } from "./http-utils.mjs";
import { normalizeUsername, verifyPassword } from "./passwords.mjs";

export async function authenticate(context, request, username, password) {
  const normalized = normalizeUsername(username);
  const key = `${normalized}|${readClientIp(request)}`;
  if (context.loginLimiter.isBlocked(key)) {
    return { ok: false, blocked: true, error: "尝试次数过多，请稍后再试" };
  }
  const candidate = typeof password === "string" ? password : "";
  const account = normalized ? await context.accountStore.findByUsername(normalized) : null;
  const matches = await verifyPassword(candidate, account);
  if (!account || !matches) {
    context.loginLimiter.recordFailure(key);
    return { ok: false, blocked: false, error: "用户名或密码错误" };
  }
  context.loginLimiter.reset(key);
  return { ok: true, account };
}

/** 内存限流与一次性 code（仅开发）。 */
import { randomBytes } from "node:crypto";

export function createAttemptLimiter({ windowMs, maxAttempts, now = Date.now }) {
  const attempts = new Map();

  const prune = (current) => {
    for (const [key, entry] of attempts) {
      if (entry.resetAt <= current) {
        attempts.delete(key);
      }
    }
  };

  return {
    isBlocked(key) {
      const current = now();
      prune(current);
      const entry = attempts.get(key);
      return Boolean(entry && entry.count >= maxAttempts);
    },
    recordFailure(key) {
      const current = now();
      prune(current);
      const entry = attempts.get(key);
      if (!entry || entry.resetAt <= current) {
        attempts.set(key, { count: 1, resetAt: current + windowMs });
      } else {
        entry.count += 1;
      }
    },
    reset(key) {
      attempts.delete(key);
    },
  };
}

export function createOneTimeCodeStore({ ttlMs, now = Date.now }) {
  const codes = new Map();

  const prune = (current) => {
    for (const [code, entry] of codes) {
      if (entry.expiresAt <= current) {
        codes.delete(code);
      }
    }
  };

  return {
    issue(account) {
      prune(now());
      const code = randomBytes(24).toString("hex");
      codes.set(code, { account, expiresAt: now() + ttlMs });
      return code;
    },
    consume(code) {
      prune(now());
      const entry = codes.get(code);
      if (!entry) {
        return null;
      }
      codes.delete(code);
      return entry.account;
    },
  };
}

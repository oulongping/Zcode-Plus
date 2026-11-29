/** 管理端日期口径：默认使用部署服务器时区，可用 LOCAL_ACCOUNT_TIME_ZONE 覆盖。 */

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

export function isValidTimeZone(value) {
  if (typeof value !== "string" || !value.trim()) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value.trim() });
    return true;
  } catch {
    return false;
  }
}

/** 管理端展示与筛选使用的时区；LOCAL_ACCOUNT_TIME_ZONE > TZ > 系统时区 > UTC。 */
export function resolveAdminTimeZone(env = process.env) {
  for (const candidate of [
    env.LOCAL_ACCOUNT_TIME_ZONE,
    env.TZ,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    "UTC",
  ]) {
    if (isValidTimeZone(candidate)) {
      return candidate.trim();
    }
  }
  return "UTC";
}

/** 把时间点格式化成指定时区的 YYYY-MM-DD。 */
export function formatDateInTimeZone(date = new Date(), timeZone = resolveAdminTimeZone()) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone,
    year: "numeric",
  });
  const parts = Object.fromEntries(
    formatter
      .formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
  const year = parts.year;
  const month = parts.month;
  const day = parts.day;
  if (!year || !month || !day) {
    return new Date(date).toISOString().slice(0, 10);
  }
  return `${year}-${month}-${day}`;
}

/** 日期字符串加减天数；只做日历日运算，不受夏令时影响。 */
export function shiftDate(date, days) {
  const text = String(date ?? "");
  if (!DATE_PATTERN.test(text)) {
    throw new Error(`Invalid date: ${date}`);
  }
  const [year, month, day] = text.split("-").map(Number);
  const timestamp = Date.UTC(year, month - 1, day, 12) + days * 86_400_000;
  return new Date(timestamp).toISOString().slice(0, 10);
}

export function daysInclusive(from, to) {
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  return Math.max(1, Math.round((end - start) / 86_400_000) + 1);
}

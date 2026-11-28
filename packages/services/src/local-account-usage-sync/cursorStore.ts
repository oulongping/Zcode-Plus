import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { LocalAccountUsageCursor, LocalAccountUsageCursorStore } from "./sync.js";

/**
 * 游标的文件实现。写入使用同目录临时文件 + rename 原子替换，
 * 避免进程中断留下半个 JSON；读取失败（缺失/损坏）返回 null，从最早记录重读，
 * 服务端幂等键会去重。
 */
export function createFileLocalAccountUsageCursorStore(
  filePath: string,
): LocalAccountUsageCursorStore {
  return {
    async read(): Promise<LocalAccountUsageCursor | null> {
      try {
        const parsed: unknown = JSON.parse(await readFile(filePath, "utf8"));
        if (!parsed || typeof parsed !== "object") return null;
        const record = parsed as { sinceMs?: unknown; sinceId?: unknown };
        if (typeof record.sinceMs !== "number" || !Number.isFinite(record.sinceMs)) return null;
        if (typeof record.sinceId !== "string") return null;
        return { sinceMs: record.sinceMs, sinceId: record.sinceId };
      } catch {
        return null;
      }
    },
    async write(cursor: LocalAccountUsageCursor): Promise<void> {
      await mkdir(dirname(filePath), { recursive: true });
      const tempPath = `${filePath}.${process.pid}.tmp`;
      await writeFile(tempPath, `${JSON.stringify(cursor)}\n`, { encoding: "utf8", mode: 0o600 });
      await rename(tempPath, filePath);
    },
  };
}

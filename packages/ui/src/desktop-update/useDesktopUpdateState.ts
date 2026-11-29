import { useEffect, useState } from "react";
import type { UpdateStatePayload } from "@zcode/shared";
import { usePlatform } from "@/hooks/usePlatform.js";
import { logger } from "@/logger.js";

/**
 * 桌面端更新状态（自动更新或私有化手动更新）的统一订阅。
 * main 是唯一状态所有者；这里只做首帧补齐与事件跟随，Web 或非桌面返回 null。
 */
export function useDesktopUpdateState(enabled: boolean): UpdateStatePayload | null {
  const platform = usePlatform();
  const [state, setState] = useState<UpdateStatePayload | null>(null);

  useEffect(() => {
    if (!enabled) {
      setState(null);
      return;
    }

    let active = true;
    let eventRevision = 0;
    const dispose = platform.onUpdateStateChanged?.((payload) => {
      eventRevision += 1;
      if (active) setState(payload);
    });
    const requestRevision = eventRevision;

    const pending = platform.getUpdateState?.();
    if (pending) {
      void pending.then(
        (payload) => {
          if (active && eventRevision === requestRevision) setState(payload);
        },
        (error) => logger.warn("[update] 同步桌面更新状态失败", { error }),
      );
    }

    return () => {
      active = false;
      dispose?.();
    };
  }, [enabled, platform]);

  return state;
}

import { useEffect, useState } from "react";
import { useOptionalServices } from "@/hooks/useServices.js";

/**
 * 是否为自建账号服务部署。
 *
 * 自建账号服务已提供反馈、插件市场、部署链接等能力，但会话分享后端仍依赖官方
 * `/shares/*`。分享入口据此隐藏，避免私有化环境打开后只能看到加载失败。
 * 见 docs/todo/private-deployment-official-dependencies.md。
 */
export function useIsLocalAccountDeployment(): boolean {
  const services = useOptionalServices();
  const usageStatsService = services?.usageStatsService;
  const [isLocalAccount, setIsLocalAccount] = useState(false);

  useEffect(() => {
    if (!usageStatsService || typeof usageStatsService.getLocalAccountShareInfo !== "function") {
      setIsLocalAccount(false);
      return;
    }
    let active = true;
    void usageStatsService.getLocalAccountShareInfo().then(
      (info) => {
        if (active) {
          setIsLocalAccount(info.available === true);
        }
      },
      () => {
        // 读取失败按官方部署处理，避免网络抖动误隐藏官方分享入口。
      },
    );
    return () => {
      active = false;
    };
  }, [usageStatsService]);

  return isLocalAccount;
}

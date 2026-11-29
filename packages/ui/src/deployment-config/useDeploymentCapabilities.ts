import { useEffect, useState } from "react";
import { DEPLOYMENT_CAPABILITIES, type DeploymentCapabilities } from "@zcode/shared";
import { useOptionalServices } from "@/hooks/useServices.js";

/**
 * 构建期能力表 + 自建控制面运行时覆盖。
 *
 * 服务端只下发自己确实提供的能力；未下发的键保持构建期默认值。读取失败或未登录时
 * 继续使用构建期能力，不阻塞 UI。
 */
export function useDeploymentCapabilities(): DeploymentCapabilities {
  const services = useOptionalServices();
  const service = services?.clientConfigService;
  const [snapshot, setSnapshot] = useState<{
    service: typeof service;
    capabilities: DeploymentCapabilities;
  }>();

  useEffect(() => {
    if (!service) return;
    let active = true;
    void service.getSnapshot().then(
      ({ deploymentCapabilities }) => {
        if (active) {
          setSnapshot({
            service,
            capabilities: { ...DEPLOYMENT_CAPABILITIES, ...deploymentCapabilities },
          });
        }
      },
      () => {
        // 配置读取失败时继续使用构建期能力；client-config 已记录失败日志。
      },
    );
    return () => {
      active = false;
    };
  }, [service]);

  return snapshot && snapshot.service === service ? snapshot.capabilities : DEPLOYMENT_CAPABILITIES;
}

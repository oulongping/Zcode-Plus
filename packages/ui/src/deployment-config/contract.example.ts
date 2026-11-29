/**
 * deployment-config-ui 标准调用示例。
 */
import { useDeploymentCapabilities } from "./index.js";

export function useExampleDeploymentCapabilities(): boolean {
  const capabilities = useDeploymentCapabilities();
  return capabilities.pluginMarketplace;
}

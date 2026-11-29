/**
 * shared-deployment-capabilities 对外契约。
 *
 * 只描述部署形态对应的能力集合，不持有 UI 状态，也不读取业务配置。
 * 官方构建与私有化构建的差异必须收敛在这里，调用方不要再各自判断部署形态。
 */
import type { DeploymentCapabilities, DeploymentMode } from "./index.js";

export type { DeploymentCapabilities, DeploymentMode };

export interface SharedDeploymentCapabilitiesContract {
  /** 纯函数：按部署形态返回能力表；同一输入永远返回同一份只读对象。 */
  resolve(mode: DeploymentMode): DeploymentCapabilities;
  /**
   * Host / CLI 用运行时 env 判定部署形态。
   * 只读取 `ZCODE_DEPLOYMENT_MODE`；缺失或非 private 时按官方构建处理。
   */
  resolveRuntime(env: Record<string, string | undefined>): DeploymentCapabilities;
}

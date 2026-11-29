/**
 * deployment-config-ui 对外契约。
 *
 * 只把自建控制面 `/api/v1/client/configs` 下发的 `deploymentCapabilities` 合并到构建期能力表；
 * 不保存业务状态，也不负责入口渲染。
 */
export type { DeploymentCapabilities } from "@zcode/shared";

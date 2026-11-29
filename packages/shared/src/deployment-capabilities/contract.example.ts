/**
 * shared-deployment-capabilities 标准调用示例。
 */
import { DEPLOYMENT_CAPABILITIES, resolveRuntimeDeploymentCapabilities } from "./index.js";

export function exampleSharedDeploymentCapabilities(): void {
  // Renderer / Web：读取编译期部署形态。
  if (!DEPLOYMENT_CAPABILITIES.conversationShare) return;

  // Host / CLI：读取运行时 env，只用它决定服务能力，不复制部署判断。
  const capabilities = resolveRuntimeDeploymentCapabilities(process.env);
  void capabilities.voiceInput;
}

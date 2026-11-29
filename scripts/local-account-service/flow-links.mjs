/** 登录 flow 与授权页链接构造；从 server.mjs 拆出以控制入口文件长度。 */

export function resolveFlow(context, { flowId, state }) {
  const flow = flowId ? context.flowStore.getById(flowId) : null;
  if (flow) {
    return state && flow.state !== state ? null : flow;
  }
  return state ? context.flowStore.getByState(state) : null;
}

function buildAuthHref(path, { flow, state, redirectUri, redirect }) {
  const params = new URLSearchParams();
  if (flow) params.set("flow", flow.id);
  if (state) params.set("state", state);
  if (redirectUri) params.set("redirect_uri", redirectUri);
  if (redirect) params.set("redirect", redirect);
  return `${path}${params.size > 0 ? `?${params.toString()}` : ""}`;
}

export function buildRegistrationHref(input) {
  return buildAuthHref("/register", input);
}

export function buildLoginHref(input) {
  return buildAuthHref("/authorize", input);
}

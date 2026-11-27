/**
 * 本地账号服务的登录 flow 状态（仅开发）。
 * 状态机：init -> pending -> ready；过期 flow 由 poll 返回终态错误。
 */
import { randomBytes } from "node:crypto";
import { issueLocalAccountTokens } from "./tokens.mjs";

export const FLOW_TTL_MS = 5 * 60 * 1000;

export function createLocalAccountFlowStore(options = {}) {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? FLOW_TTL_MS;
  const flows = new Map();
  const byState = new Map();

  const prune = () => {
    const current = now();
    for (const [id, flow] of flows) {
      if (flow.expiresAt <= current) {
        flows.delete(id);
        byState.delete(flow.state);
      }
    }
  };

  const create = ({ provider, pollToken }) => {
    prune();
    const id = randomBytes(12).toString("hex");
    const state = randomBytes(16).toString("hex");
    const flow = {
      id,
      state,
      provider,
      pollToken,
      status: "pending",
      account: null,
      code: `local-${randomBytes(12).toString("hex")}`,
      createdAt: now(),
      expiresAt: now() + ttlMs,
      tokens: null,
    };
    flows.set(id, flow);
    byState.set(state, flow);
    return flow;
  };

  const getById = (id) => {
    prune();
    const flow = flows.get(id);
    return flow && flow.expiresAt > now() ? flow : null;
  };

  const getByState = (state) => {
    prune();
    const flow = byState.get(state);
    return flow && flow.expiresAt > now() ? flow : null;
  };

  const complete = (flow, account) => {
    flow.account = account;
    flow.status = "ready";
    flow.tokens = issueLocalAccountTokens(account, now());
    return flow;
  };

  return { create, getById, getByState, complete };
}

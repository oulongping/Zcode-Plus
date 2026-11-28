import { describe, expect, it } from "vitest";
import type { ApiClient } from "@zcode/shared";
import {
  createLocalAccountQuotaProvider,
  type LocalAccountQuotaProviderOptions,
} from "../src/local-account-model-sync/contract.js";

class StubApiClient implements ApiClient {
  readonly requests: Array<{ url: string; init: RequestInit | undefined }> = [];
  status = 200;
  payload: unknown = {};

  async request(input: string | URL, init?: RequestInit): Promise<Response> {
    this.requests.push({ url: String(input), init });
    return new Response(JSON.stringify(this.payload), {
      status: this.status,
      headers: { "content-type": "application/json" },
    });
  }
}

function createProvider(
  overrides: Partial<LocalAccountQuotaProviderOptions> = {},
): {
  provider: ReturnType<typeof createLocalAccountQuotaProvider>;
  apiClient: StubApiClient;
  clock: { advance(ms: number): void; now(): number };
} {
  const apiClient = new StubApiClient();
  let current = 1_700_000_000_000;
  const clock = {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
  const provider = createLocalAccountQuotaProvider({
    apiClient,
    resolveEndpointOrigin: () => "http://127.0.0.1:4780",
    loadZcodeJwtToken: () => "jwt-token",
    now: clock.now,
    ...overrides,
  });
  return { provider, apiClient, clock };
}

const VALID_PAYLOAD = {
  code: 0,
  msg: "",
  data: {
    effective: {
      rpm_limit: 60,
      daily_token_limit: 100000,
      period: "month",
      period_token_limit: 500000,
      credit_limit: 100,
    },
    personal: {
      rpm_limit: 30,
      daily_token_limit: 50000,
      period: "month",
      period_token_limit: 200000,
      credit_limit: 40,
    },
    organization: {
      id: "org-1",
      name: "Org One",
      rpm_limit: 60,
      daily_token_limit: 100000,
      period: "month",
      period_token_limit: 500000,
      credit_limit: 100,
    },
    usage: {
      window: { period: "month", from: "2026-11-01", to: "2026-11-30" },
      period_tokens: 1234,
      period_credits: 5.5,
      daily_tokens: 120,
    },
  },
};

describe("createLocalAccountQuotaProvider", () => {
  it("reports unauthenticated without calling the endpoint", async () => {
    const { provider, apiClient } = createProvider({ loadZcodeJwtToken: () => null });
    const snapshot = await provider.getSnapshot();
    expect(snapshot.available).toBe(false);
    expect(snapshot.reason).toBe("unauthenticated");
    expect(apiClient.requests).toHaveLength(0);
  });

  it("skips public endpoints", async () => {
    const { provider, apiClient } = createProvider({
      resolveEndpointOrigin: () => "https://zcode.z.ai",
    });
    const snapshot = await provider.getSnapshot();
    expect(snapshot.reason).toBe("not-local-account");
    expect(apiClient.requests).toHaveLength(0);
  });

  it("treats missing endpoint as not a local account environment", async () => {
    const { provider } = createProvider({ resolveEndpointOrigin: () => "" });
    const snapshot = await provider.getSnapshot();
    expect(snapshot.reason).toBe("not-local-account");
  });

  it("maps a valid response and caches it", async () => {
    const { provider, apiClient, clock } = createProvider();
    apiClient.payload = VALID_PAYLOAD;
    const first = await provider.getSnapshot();
    expect(first.available).toBe(true);
    expect(first.effective).toEqual({
      rpmLimit: 60,
      dailyTokenLimit: 100000,
      period: "month",
      periodTokenLimit: 500000,
      creditLimit: 100,
    });
    expect(first.personal?.creditLimit).toBe(40);
    expect(first.organization).toMatchObject({ id: "org-1", name: "Org One" });
    expect(first.usage).toEqual({
      window: { period: "month", from: "2026-11-01", to: "2026-11-30" },
      periodTokens: 1234,
      periodCredits: 5.5,
      dailyTokens: 120,
    });

    const second = await provider.getSnapshot();
    expect(second).toBe(first);
    expect(apiClient.requests).toHaveLength(1);

    clock.advance(30_001);
    await provider.getSnapshot();
    expect(apiClient.requests).toHaveLength(2);
  });

  it("coalesces concurrent requests into one fetch", async () => {
    const { provider, apiClient } = createProvider();
    apiClient.payload = VALID_PAYLOAD;
    const [a, b] = await Promise.all([provider.getSnapshot(), provider.getSnapshot()]);
    expect(a).toBe(b);
    expect(apiClient.requests).toHaveLength(1);
  });

  it("treats 404 as an unavailable capability and does not cache it", async () => {
    const { provider, apiClient } = createProvider();
    apiClient.status = 404;
    const first = await provider.getSnapshot();
    expect(first.reason).toBe("not-local-account");
    await provider.getSnapshot();
    expect(apiClient.requests).toHaveLength(2);
  });

  it("rejects invalid payloads", async () => {
    const { provider, apiClient } = createProvider();
    apiClient.payload = { code: 0, data: { effective: null } };
    const snapshot = await provider.getSnapshot();
    expect(snapshot.available).toBe(false);
    expect(snapshot.reason).toBe("invalid-payload");
  });
});

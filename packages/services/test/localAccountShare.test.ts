import { describe, expect, it } from "vitest";
import type { ApiClient } from "@zcode/shared";
import {
  createLocalAccountShareProvider,
  type LocalAccountShareProviderOptions,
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

function createProvider(overrides: Partial<LocalAccountShareProviderOptions> = {}) {
  const apiClient = new StubApiClient();
  let current = 1_700_000_000_000;
  const clock = {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
  const provider = createLocalAccountShareProvider({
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
  data: {
    deployment: {
      origin: "http://127.0.0.1:4780",
      registration_enabled: true,
      registration_url: "http://127.0.0.1:4780/register",
    },
  },
};

describe("createLocalAccountShareProvider", () => {
  it("reports unauthenticated without calling the endpoint", async () => {
    const { provider, apiClient } = createProvider({ loadZcodeJwtToken: () => null });
    const info = await provider.getInfo();
    expect(info.available).toBe(false);
    expect(info.reason).toBe("unauthenticated");
    expect(apiClient.requests).toHaveLength(0);
  });

  it("skips public endpoints", async () => {
    const { provider, apiClient } = createProvider({
      resolveEndpointOrigin: () => "https://zcode.z.ai",
    });
    const info = await provider.getInfo();
    expect(info.reason).toBe("not-local-account");
    expect(apiClient.requests).toHaveLength(0);
  });

  it("maps a valid response and caches it", async () => {
    const { provider, apiClient, clock } = createProvider();
    apiClient.payload = VALID_PAYLOAD;
    const first = await provider.getInfo();
    expect(first).toMatchObject({
      available: true,
      origin: "http://127.0.0.1:4780",
      registrationEnabled: true,
      registrationUrl: "http://127.0.0.1:4780/register",
    });
    const second = await provider.getInfo();
    expect(second).toBe(first);
    expect(apiClient.requests).toHaveLength(1);

    clock.advance(60_001);
    await provider.getInfo();
    expect(apiClient.requests).toHaveLength(2);
  });

  it("treats 404 and missing deployment as not a local account capability", async () => {
    const missing = createProvider();
    missing.apiClient.status = 404;
    expect((await missing.provider.getInfo()).reason).toBe("not-local-account");
    await missing.provider.getInfo();
    expect(missing.apiClient.requests).toHaveLength(2);

    const legacy = createProvider();
    legacy.apiClient.payload = { code: 0, data: {} };
    expect((await legacy.provider.getInfo()).reason).toBe("not-local-account");
  });

  it("rejects invalid payloads", async () => {
    const { provider, apiClient } = createProvider();
    apiClient.payload = { code: 0, data: { deployment: { origin: 1 } } };
    const info = await provider.getInfo();
    expect(info.available).toBe(false);
    expect(info.reason).toBe("invalid-payload");
  });
});

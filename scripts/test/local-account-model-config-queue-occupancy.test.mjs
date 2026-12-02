import assert from "node:assert/strict";
import test from "node:test";
import {
  buildClientModelConfig,
  validateModelConfig,
} from "../local-account-service/model-config-schema.mjs";

const BASE_CONFIG = {
  schemaVersion: 1,
  defaults: { providerId: "corp", modelId: "m1" },
  providers: [
    {
      providerId: "corp",
      displayName: "Corp",
      kind: "openai-compatible",
      upstreamBaseUrl: "https://api.example.com/v1",
      models: [{ modelId: "m1", displayName: "M1" }],
      enabled: true,
      locked: true,
    },
  ],
};

test("model config pushes queue occupancy only for enabled built-in providers", () => {
  const normalized = validateModelConfig({
    ...BASE_CONFIG,
    providers: [
      {
        ...BASE_CONFIG.providers[0],
        queueOccupancy: { enabled: true, timeoutMs: 1500 },
      },
    ],
  });
  assert.deepEqual(normalized.providers[0].queueOccupancy, {
    enabled: true,
    path: "models/{model}/occupancy",
    timeoutMs: 1500,
  });

  const client = buildClientModelConfig({
    configJson: normalized,
    revision: 1,
    source: { type: "admin", configId: "cfg-1", assignmentId: "asg-1" },
    gatewayBaseUrl: "http://127.0.0.1:4780",
  });
  assert.deepEqual(client.providers[0].queueOccupancy, {
    enabled: true,
    path: "models/{model}/occupancy",
    timeoutMs: 1500,
  });

  const disabled = validateModelConfig({
    ...BASE_CONFIG,
    providers: [
      {
        ...BASE_CONFIG.providers[0],
        queueOccupancy: { enabled: false, timeoutMs: 1500 },
      },
    ],
  });
  assert.equal("queueOccupancy" in disabled.providers[0], false);

  assert.throws(
    () =>
      validateModelConfig({
        ...BASE_CONFIG,
        providers: [
          {
            ...BASE_CONFIG.providers[0],
            queueOccupancy: { enabled: true, path: "/custom/occupancy" },
          },
        ],
      }),
    /queueOccupancy\.path/u,
  );
});

import { describe, expect, it } from "vitest";
import { parseClientConfigResponse } from "../src/clientConfig.js";

function envelope(deploymentLinks: unknown) {
  return {
    code: 0,
    data: { configs: { deploymentLinks } },
  };
}

describe("client/configs deploymentLinks", () => {
  it("解析合法的部署链接", () => {
    const snapshot = parseClientConfigResponse(
      envelope({
        docsUrl: "https://zcode.intranet/help/docs",
        communityUrl: "http://zcode.intranet/help/community",
        feedbackUrl: "https://zcode.intranet/feedback",
        termsUrl: "https://zcode.intranet/help/terms",
        privacyUrl: "https://zcode.intranet/help/privacy",
      }),
    ).snapshot;
    expect(snapshot.deploymentLinks).toEqual({
      docsUrl: "https://zcode.intranet/help/docs",
      communityUrl: "http://zcode.intranet/help/community",
      feedbackUrl: "https://zcode.intranet/feedback",
      termsUrl: "https://zcode.intranet/help/terms",
      privacyUrl: "https://zcode.intranet/help/privacy",
    });
  });

  it("缺失字段回落为 null，不影响其他公开字段", () => {
    const snapshot = parseClientConfigResponse({
      code: 0,
      data: {
        configs: {
          zsrc: { url: "https://src.zhipuai.cn" },
          deploymentLinks: { docsUrl: "https://zcode.intranet/help/docs" },
        },
      },
    }).snapshot;
    expect(snapshot.zsrcUrl).toBe("https://src.zhipuai.cn");
    expect(snapshot.deploymentLinks).toEqual({
      docsUrl: "https://zcode.intranet/help/docs",
      communityUrl: null,
      feedbackUrl: null,
      termsUrl: null,
      privacyUrl: null,
    });
  });

  it("非法协议或坏类型只丢弃对应链接", () => {
    const snapshot = parseClientConfigResponse(
      envelope({
        docsUrl: "javascript:alert(1)",
        communityUrl: "not-a-url",
        feedbackUrl: 42,
        termsUrl: "https://zcode.intranet/help/terms",
        privacyUrl: "",
      }),
    ).snapshot;
    expect(snapshot.deploymentLinks).toEqual({
      docsUrl: null,
      communityUrl: null,
      feedbackUrl: null,
      termsUrl: "https://zcode.intranet/help/terms",
      privacyUrl: null,
    });
  });

  it("未下发 deploymentLinks 时返回空链接组", () => {
    const snapshot = parseClientConfigResponse({ code: 0, data: { configs: {} } }).snapshot;
    expect(snapshot.deploymentLinks).toEqual({
      docsUrl: null,
      communityUrl: null,
      feedbackUrl: null,
      termsUrl: null,
      privacyUrl: null,
    });
  });
});

describe("client/configs deploymentCapabilities", () => {
  it("只接受已知布尔能力，非法值忽略", () => {
    const snapshot = parseClientConfigResponse({
      code: 0,
      data: {
        configs: {
          deploymentCapabilities: {
            pluginMarketplace: true,
            community: false,
            unknownCapability: true,
            productDocs: "yes",
          },
        },
      },
    }).snapshot;
    expect(snapshot.deploymentCapabilities).toEqual({
      pluginMarketplace: true,
      community: false,
    });
  });

  it("未下发能力表时返回空对象", () => {
    const snapshot = parseClientConfigResponse({ code: 0, data: { configs: {} } }).snapshot;
    expect(snapshot.deploymentCapabilities).toEqual({});
  });
});

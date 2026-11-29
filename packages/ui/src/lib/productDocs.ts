import { useEffect, useState } from "react";
import { IS_PRIVATE_DEPLOYMENT, type ClientDeploymentLinks } from "@zcode/shared";
import { useOptionalServices } from "@/hooks/useServices.js";

// 帮助外链统一收口：运行时配置优先；私有化构建没有运行时/构建期配置时隐藏入口。
interface DeploymentLinkEnv {
  readonly VITE_ZCODE_PRODUCT_DOCS_URL?: string;
  readonly VITE_ZCODE_COMMUNITY_URL?: string;
  readonly VITE_ZCODE_FEEDBACK_URL?: string;
  readonly VITE_ZCODE_TERMS_URL?: string;
  readonly VITE_ZCODE_PRIVACY_URL?: string;
}

function readLinkEnv(): DeploymentLinkEnv {
  return ((import.meta as ImportMeta & { env?: DeploymentLinkEnv }).env ?? {}) as DeploymentLinkEnv;
}

function resolveHttpUrl(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" || url.protocol === "http:" ? trimmed : "";
  } catch {
    return "";
  }
}

const env = readLinkEnv();

export interface DeploymentLinks {
  productDocsUrl: string;
  communityUrl: string;
  feedbackUrl: string;
  termsUrl: string;
  privacyUrl: string;
}

/** 构建期兜底：官方构建保持原地址；私有化只在显式配置时展示内部页面。 */
const BUILD_TIME_DEPLOYMENT_LINKS: DeploymentLinks = {
  productDocsUrl:
    resolveHttpUrl(env.VITE_ZCODE_PRODUCT_DOCS_URL) ||
    (IS_PRIVATE_DEPLOYMENT ? "" : "https://zcode.z.ai/docs"),
  communityUrl: resolveHttpUrl(env.VITE_ZCODE_COMMUNITY_URL),
  feedbackUrl: resolveHttpUrl(env.VITE_ZCODE_FEEDBACK_URL),
  termsUrl:
    resolveHttpUrl(env.VITE_ZCODE_TERMS_URL) ||
    (IS_PRIVATE_DEPLOYMENT ? "" : "https://zcode.z.ai/terms"),
  privacyUrl:
    resolveHttpUrl(env.VITE_ZCODE_PRIVACY_URL) ||
    (IS_PRIVATE_DEPLOYMENT ? "" : "https://zcode.z.ai/privacy"),
};

/** 运行时配置逐项覆盖构建期默认值；单项缺失不隐藏整组入口。 */
function resolveDeploymentLinks(
  runtime: ClientDeploymentLinks | null | undefined,
): DeploymentLinks {
  return {
    productDocsUrl: runtime?.docsUrl || BUILD_TIME_DEPLOYMENT_LINKS.productDocsUrl,
    communityUrl: runtime?.communityUrl || BUILD_TIME_DEPLOYMENT_LINKS.communityUrl,
    feedbackUrl: runtime?.feedbackUrl || BUILD_TIME_DEPLOYMENT_LINKS.feedbackUrl,
    termsUrl: runtime?.termsUrl || BUILD_TIME_DEPLOYMENT_LINKS.termsUrl,
    privacyUrl: runtime?.privacyUrl || BUILD_TIME_DEPLOYMENT_LINKS.privacyUrl,
  };
}

export function hasExternalFeedbackForm(
  links: DeploymentLinks = BUILD_TIME_DEPLOYMENT_LINKS,
): boolean {
  return links.feedbackUrl.length > 0;
}

/** 打开反馈表单时带上界面语言与反馈类型，服务端会作为 hidden 字段落库。 */
export function buildFeedbackUrl(
  links: DeploymentLinks,
  locale?: string,
  kind?: "bug" | "feature" | "other",
  prefill?: { readonly title?: string; readonly content?: string },
): string {
  if (!links.feedbackUrl) return links.feedbackUrl;
  try {
    const url = new URL(links.feedbackUrl);
    if (!url.searchParams.has("locale") && locale) url.searchParams.set("locale", locale);
    if (!url.searchParams.has("kind") && kind) url.searchParams.set("kind", kind);
    const title = prefill?.title?.trim().slice(0, 120);
    if (!url.searchParams.has("title") && title) url.searchParams.set("title", title);
    const content = prefill?.content?.trim().slice(0, 3500);
    if (!url.searchParams.has("content") && content) url.searchParams.set("content", content);
    return url.toString();
  } catch {
    return links.feedbackUrl;
  }
}

/**
 * 读取自建控制面下发的部署链接。缓存与请求合并归 ClientConfigService；
 * 本 hook 只投影当前服务的结果，加载中或失败时保持构建期链接。
 */
export function useDeploymentLinks(): DeploymentLinks {
  const services = useOptionalServices();
  const service = services?.clientConfigService;
  const [snapshot, setSnapshot] = useState<{
    service: typeof service;
    links: DeploymentLinks;
  }>();

  useEffect(() => {
    if (!service) return;
    let active = true;
    void service.getSnapshot().then(
      ({ deploymentLinks }) => {
        if (active) setSnapshot({ service, links: resolveDeploymentLinks(deploymentLinks) });
      },
      () => {
        // 配置服务失败时继续使用构建期链接；client-config 已记录失败日志。
      },
    );
    return () => {
      active = false;
    };
  }, [service]);

  return snapshot && snapshot.service === service ? snapshot.links : BUILD_TIME_DEPLOYMENT_LINKS;
}

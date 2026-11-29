import { useCallback } from "react";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  buildFeedbackUrl,
  hasExternalFeedbackForm,
  useDeploymentLinks,
} from "@/lib/productDocs.js";
import {
  appendFeedbackLinkToken,
  useLocalAccountFeedbackLinkToken,
} from "./useLocalAccountFeedback.js";

export interface LocalAccountFeedbackEntryDraft {
  readonly kind?: "bug" | "feature" | "other";
  readonly title?: string;
  readonly content?: string;
}

/**
 * 统一的反馈入口：自建部署优先打开外部表单并自动关联账号。
 *
 * 返回 false 表示没有外部反馈表单，调用方继续使用内置反馈中心。
 */
export function useOpenLocalAccountFeedbackEntry(): (
  draft?: LocalAccountFeedbackEntryDraft,
) => Promise<boolean> {
  const platform = usePlatform();
  const { locale } = useZCodeIntl();
  const deploymentLinks = useDeploymentLinks();
  const { requestLinkToken } = useLocalAccountFeedbackLinkToken();

  return useCallback(
    async (draft) => {
      if (!hasExternalFeedbackForm(deploymentLinks)) return false;
      const baseUrl = buildFeedbackUrl(
        deploymentLinks,
        locale,
        draft?.kind ?? "bug",
        draft ? { title: draft.title, content: draft.content } : undefined,
      );
      const token = await requestLinkToken();
      void platform.openExternal(appendFeedbackLinkToken(baseUrl, token));
      return true;
    },
    [deploymentLinks, locale, platform, requestLinkToken],
  );
}

import { useCallback } from "react";
import { TID_V4_RETRY_SUBSCRIBE } from "@zcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useFeedbackStore } from "@/feedback/feedbackStore.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { buildErrorFeedbackDescription } from "@/lib/errorFeedbackDraft.js";
import { useOpenLocalAccountFeedbackEntry } from "@/local-account-feedback/index.js";

export interface SessionSubscriptionErrorPanelProps {
  error: string;
  sessionId: string;
  workspacePath: string;
  onReconnect: () => void;
  reconnectLabel?: string;
}

export function SessionSubscriptionErrorPanel({
  error,
  sessionId,
  workspacePath,
  onReconnect,
  reconnectLabel,
}: SessionSubscriptionErrorPanelProps) {
  const { intl } = useZCodeIntl();
  const openFeedbackSubmit = useFeedbackStore((state) => state.openSubmit);
  const openExternalFeedback = useOpenLocalAccountFeedbackEntry();
  const handleOpenFeedback = useCallback(async () => {
    const title = error.slice(0, 80);
    const description = buildErrorFeedbackDescription({
      message: error,
      contextLines: [
        intl.formatMessage({ id: "feedback.submit.template.section.taskInfo" }),
        intl.formatMessage({ id: "feedback.submit.template.section.taskId" }, { id: sessionId }),
        intl.formatMessage(
          { id: "feedback.submit.template.section.taskWorkspace" },
          { path: workspacePath },
        ),
      ],
      formatMessage: (id: string, values?: Record<string, string>) =>
        intl.formatMessage({ id }, values),
    });
    if (await openExternalFeedback({ kind: "bug", title, content: description })) {
      toast(intl.formatMessage({ id: "chat.error.feedbackOpened" }));
      return;
    }
    openFeedbackSubmit({
      title,
      type: "bug",
      module: "Agent任务执行失败",
      severity: "P2-中",
      includeLogs: true,
      description,
      screenshots: [],
    });
    toast(intl.formatMessage({ id: "chat.error.feedbackOpened" }));
  }, [error, intl, openExternalFeedback, openFeedbackSubmit, sessionId, workspacePath]);

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-ui-base">
      <p className="max-w-full break-words text-center font-mono text-destructive">{error}</p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button type="button" variant="outline" onClick={handleOpenFeedback}>
          {intl.formatMessage({ id: "chat.error.feedback" })}
        </Button>
        <Button type="button" data-testid={TID_V4_RETRY_SUBSCRIBE} onClick={onReconnect}>
          {reconnectLabel ?? intl.formatMessage({ id: "workspaceSidebar.reconnect" })}
        </Button>
      </div>
    </div>
  );
}

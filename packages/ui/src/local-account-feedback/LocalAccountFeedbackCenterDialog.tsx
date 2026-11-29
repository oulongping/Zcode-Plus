import { useEffect, useState } from "react";
import type { JSX } from "react";
import { Inbox, LoaderCircle, RefreshCcw, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import { ScrollFadeViewport } from "@/components/ui/scroll-fade-viewport.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type {
  LocalAccountFeedbackKind,
  LocalAccountFeedbackStatus,
  LocalAccountFeedbackSubmissionView,
} from "./contract.js";
import { useLocalAccountFeedbackUiStore } from "./store.js";
import {
  acknowledgeLocalAccountFeedbackNotifications,
  useLocalAccountFeedbackNotifications,
  useLocalAccountFeedbackSubmissions,
} from "./useLocalAccountFeedback.js";

const STATUS_BADGE_VARIANTS: Record<
  LocalAccountFeedbackStatus,
  "default" | "secondary" | "outline"
> = {
  open: "secondary",
  in_progress: "default",
  closed: "outline",
};

const KIND_MESSAGE_IDS: Record<LocalAccountFeedbackKind, string> = {
  bug: "feedback.mine.kind.bug",
  feature: "feedback.mine.kind.feature",
  other: "feedback.mine.kind.other",
};

function formatUpdatedAt(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

/** 根层挂载：启动轮询并承载「我的反馈」弹窗。 */
export function LocalAccountFeedbackCenter(): JSX.Element {
  useLocalAccountFeedbackNotifications();
  return <LocalAccountFeedbackCenterDialog />;
}

function LocalAccountFeedbackCenterDialog(): JSX.Element {
  const services = useOptionalServices();
  const { intl, locale } = useZCodeIntl();
  const open = useLocalAccountFeedbackUiStore((state) => state.dialogOpen);
  const close = useLocalAccountFeedbackUiStore((state) => state.closeDialog);
  const clearUnreadNotifications = useLocalAccountFeedbackUiStore(
    (state) => state.clearUnreadNotifications,
  );
  const { items, loading, error, refresh } = useLocalAccountFeedbackSubmissions(open);
  const [acknowledgedForOpen, setAcknowledgedForOpen] = useState(false);
  const formatMessage = intl.formatMessage;

  useEffect(() => {
    if (!open) setAcknowledgedForOpen(false);
  }, [open]);

  // 列表加载成功且拿到数据后才确认已读；请求失败返回空列表时不清角标。
  useEffect(() => {
    if (!open || loading || acknowledgedForOpen || items.length === 0) return;
    const service = services?.usageStatsService;
    if (!service) return;
    setAcknowledgedForOpen(true);
    void acknowledgeLocalAccountFeedbackNotifications(service).then((acknowledged) => {
      if (acknowledged) clearUnreadNotifications();
    });
  }, [
    acknowledgedForOpen,
    clearUnreadNotifications,
    items.length,
    loading,
    open,
    services?.usageStatsService,
  ]);

  const handleRefresh = () => {
    setAcknowledgedForOpen(false);
    void refresh();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="grid h-[min(32rem,calc(100vh-2rem))] w-[min(34rem,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-2xl border border-popover-border bg-popover p-0 text-foreground shadow-md backdrop-blur-2xl max-sm:h-[calc(100vh-1rem)] max-sm:w-[calc(100vw-1rem)]"
      >
        <DialogHeader className="flex-row items-center justify-between gap-2 p-6 pb-2">
          <DialogTitle className="min-w-0 truncate text-ui-lg font-medium text-foreground">
            {formatMessage({ id: "feedback.mine.title" })}
          </DialogTitle>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              className="rounded-xl text-foreground-subtle hover:text-foreground"
              aria-label={formatMessage({ id: "common.refresh" })}
              disabled={loading}
              onClick={handleRefresh}
            >
              {loading ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <RefreshCcw className="size-4" />
              )}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              className="rounded-xl"
              aria-label={formatMessage({ id: "common.close" })}
              onClick={close}
            >
              <XIcon className="size-4" />
            </Button>
          </div>
        </DialogHeader>

        {loading && items.length === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 py-8 text-ui-base text-foreground-subtle">
            <LoaderCircle className="size-4 animate-spin text-primary" />
            <span>{formatMessage({ id: "common.loading" })}</span>
          </div>
        ) : (
          <ScrollFadeViewport className="px-6 pb-6 pt-2">
            {error && items.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-4 pt-12 text-center">
                <p className="text-ui-base text-destructive">
                  {formatMessage({ id: "feedback.mine.loadFailed" })}
                </p>
                <Button type="button" variant="outline" size="sm" onClick={handleRefresh}>
                  {formatMessage({ id: "common.retry" })}
                </Button>
              </div>
            ) : null}
            {!loading && !error && items.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-4 pt-12 text-center">
                <div className="flex size-9 items-center justify-center rounded-lg border border-border bg-card">
                  <Inbox className="size-4 text-foreground-subtle" />
                </div>
                <p className="text-ui-base text-foreground">
                  {formatMessage({ id: "feedback.mine.empty" })}
                </p>
                <p className="max-w-[22rem] text-ui-xs text-foreground-subtle">
                  {formatMessage({ id: "feedback.mine.emptyHint" })}
                </p>
              </div>
            ) : null}
            {items.length > 0 ? (
              <ul className="overflow-hidden rounded-lg border border-border bg-card">
                {items.map((item) => (
                  <FeedbackSubmissionRow
                    key={item.id}
                    item={item}
                    statusLabel={formatMessage({
                      id: `feedback.statusNotification.${item.status}`,
                    })}
                    kindLabel={formatMessage({ id: KIND_MESSAGE_IDS[item.kind] })}
                    unreadLabel={formatMessage({ id: "feedback.mine.unread" })}
                    updatedLabel={formatMessage(
                      { id: "feedback.mine.updatedAt" },
                      { time: formatUpdatedAt(item.updatedAt, locale) },
                    )}
                    untitledLabel={formatMessage({ id: "feedback.statusNotification.untitled" })}
                  />
                ))}
              </ul>
            ) : null}
          </ScrollFadeViewport>
        )}
      </DialogContent>
    </Dialog>
  );
}

function FeedbackSubmissionRow({
  item,
  statusLabel,
  kindLabel,
  unreadLabel,
  updatedLabel,
  untitledLabel,
}: {
  item: LocalAccountFeedbackSubmissionView;
  statusLabel: string;
  kindLabel: string;
  unreadLabel: string;
  updatedLabel: string;
  untitledLabel: string;
}) {
  const title = item.title.trim() || untitledLabel;
  return (
    <li className="flex items-start gap-3 border-b border-border px-3 py-3 last:border-b-0">
      <span
        className={
          item.unread
            ? "mt-1.5 size-1.5 shrink-0 rounded-full bg-destructive"
            : "mt-1.5 size-1.5 shrink-0 rounded-full bg-transparent"
        }
        aria-label={item.unread ? unreadLabel : undefined}
        title={item.unread ? unreadLabel : undefined}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-start justify-between gap-2">
          <span className="line-clamp-2 min-w-0 text-ui-base leading-5 text-foreground">
            {title}
          </span>
          <Badge variant={STATUS_BADGE_VARIANTS[item.status]} className="shrink-0">
            {statusLabel}
          </Badge>
        </div>
        <div className="mt-1 flex min-w-0 items-center gap-2 text-ui-xs text-foreground-subtle">
          <span className="shrink-0">{kindLabel}</span>
          <span className="truncate">{updatedLabel}</span>
        </div>
      </div>
    </li>
  );
}

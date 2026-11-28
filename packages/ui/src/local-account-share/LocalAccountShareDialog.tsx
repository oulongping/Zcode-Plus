import { Check, Copy, ExternalLink, Link2, Share2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useConversationShareSelectionStore } from "@/store/conversationShareSelectionStore.js";
import type { LocalAccountShareDialogProps } from "./contract.js";
import { useLocalAccountShareInfo } from "./useLocalAccountShareInfo.js";
import shareHero from "./assets/share-hero.png";

type CopyTarget = "origin" | "registration" | "invite" | "generic";

const REASON_MESSAGE_IDS = {
  unauthenticated: "share.reason.unauthenticated",
  "not-local-account": "share.reason.notLocalAccount",
  unavailable: "share.reason.unavailable",
  "invalid-payload": "share.reason.invalidPayload",
  unsupported: "share.reason.unsupported",
} as const;

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * 私有化部署分享面板：邀请同事 + 分享当前任务。
 *
 * 邀请区块始终可操作：读取失败时给出原因、重试与通用邀请文案，不留空白面板。
 */
export function LocalAccountShareDialog({
  open,
  onOpenChange,
  activeTaskId,
}: LocalAccountShareDialogProps) {
  const { intl } = useZCodeIntl();
  const platform = usePlatform();
  const openShare = useConversationShareSelectionStore((state) => state.openShare);
  const { info, loading, error, refresh } = useLocalAccountShareInfo({ enabled: open });
  const [copied, setCopied] = useState<CopyTarget | null>(null);

  const copy = async (target: CopyTarget, text: string) => {
    if (!(await writeClipboard(text))) {
      return;
    }
    setCopied(target);
    window.setTimeout(() => setCopied((current) => (current === target ? null : current)), 1500);
  };

  const origin = info?.origin?.trim() ?? "";
  const registrationUrl =
    info?.registrationEnabled && info.registrationUrl?.trim() ? info.registrationUrl.trim() : "";
  const showInvite = info?.available === true && Boolean(origin);
  const reason = info?.reason ?? (error === "unsupported" ? "unsupported" : null);
  const reasonMessageId = reason ? REASON_MESSAGE_IDS[reason] : undefined;
  const inviteMessage = showInvite
    ? [
        intl.formatMessage({ id: "share.inviteMessage" }),
        origin,
        registrationUrl
          ? `${intl.formatMessage({ id: "share.inviteMessageRegister" })}${registrationUrl}`
          : intl.formatMessage({ id: "share.inviteMessageContactAdmin" }),
      ].join("\n")
    : "";
  const genericInviteMessage = intl.formatMessage({ id: "share.genericInvite" });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-lg gap-0 overflow-hidden p-0"
        data-testid="local-account-share-dialog"
      >
        <div className="relative h-40 w-full overflow-hidden bg-[#071426]">
          <img
            src={shareHero}
            alt=""
            aria-hidden="true"
            className="absolute inset-0 h-full w-full object-cover object-[center_35%]"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-popover via-popover/50 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 p-5">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Share2 className="size-4" />
                {intl.formatMessage({ id: "share.title" })}
              </DialogTitle>
              <DialogDescription>
                {intl.formatMessage({ id: "share.description" })}
              </DialogDescription>
            </DialogHeader>
          </div>
        </div>

        <div className="space-y-4 p-5">
          <section className="space-y-2">
            <div className="text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "share.invite.title" })}
            </div>
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "share.invite.description" })}
            </p>

            {showInvite ? (
              <div className="space-y-3 rounded-xl border border-border p-3">
                <div className="space-y-1.5">
                  <div className="text-ui-sm text-foreground-subtle">
                    {intl.formatMessage({ id: "share.deploymentUrl" })}
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md bg-surface-hover px-2 py-1.5">
                      <Link2 className="size-3.5 shrink-0 text-foreground-subtle" />
                      <span className="min-w-0 truncate font-mono text-ui-sm">{origin}</span>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="shrink-0"
                      onClick={() => void copy("origin", origin)}
                    >
                      {copied === "origin" ? (
                        <Check className="size-3.5" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                      {intl.formatMessage({
                        id: copied === "origin" ? "share.copied" : "share.copy",
                      })}
                    </Button>
                  </div>
                </div>

                {registrationUrl ? (
                  <div className="space-y-1.5">
                    <div className="text-ui-sm text-foreground-subtle">
                      {intl.formatMessage({ id: "share.registrationUrl" })}
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md bg-surface-hover px-2 py-1.5">
                        <span className="min-w-0 truncate font-mono text-ui-sm">
                          {registrationUrl}
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        onClick={() => void copy("registration", registrationUrl)}
                      >
                        {copied === "registration" ? (
                          <Check className="size-3.5" />
                        ) : (
                          <Copy className="size-3.5" />
                        )}
                        {intl.formatMessage({
                          id: copied === "registration" ? "share.copied" : "share.copy",
                        })}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="shrink-0"
                        aria-label={intl.formatMessage({ id: "share.openRegistration" })}
                        onClick={() => void platform.openExternal(registrationUrl)}
                      >
                        <ExternalLink className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="text-ui-sm text-foreground-subtle">
                    {intl.formatMessage({ id: "share.registrationClosed" })}
                  </p>
                )}

                <Button
                  size="sm"
                  className="w-full"
                  onClick={() => void copy("invite", inviteMessage)}
                >
                  {copied === "invite" ? (
                    <Check className="size-3.5" />
                  ) : (
                    <Copy className="size-3.5" />
                  )}
                  {intl.formatMessage({
                    id: copied === "invite" ? "share.copied" : "share.copyInvite",
                  })}
                </Button>
              </div>
            ) : (
              <div className="space-y-2 rounded-xl border border-dashed border-border p-3">
                <div className="text-ui-sm text-foreground">
                  {intl.formatMessage({ id: "share.unavailable.title" })}
                </div>
                <p className="text-ui-sm text-foreground-subtle">
                  {intl.formatMessage({
                    id: reasonMessageId ?? (loading ? "share.loading" : "share.reason.unavailable"),
                  })}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={loading}
                    onClick={() => void refresh()}
                  >
                    {intl.formatMessage({ id: "share.retry" })}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => void copy("generic", genericInviteMessage)}
                  >
                    {copied === "generic" ? (
                      <Check className="size-3.5" />
                    ) : (
                      <Copy className="size-3.5" />
                    )}
                    {intl.formatMessage({
                      id: copied === "generic" ? "share.copied" : "share.copyInvite",
                    })}
                  </Button>
                </div>
              </div>
            )}
          </section>

          <section className="space-y-2 border-t border-border pt-4">
            <div className="text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "share.task.title" })}
            </div>
            <p className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "share.task.description" })}
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={!activeTaskId}
              onClick={() => {
                if (!activeTaskId) {
                  return;
                }
                openShare(activeTaskId);
                onOpenChange(false);
              }}
            >
              <Share2 className="size-3.5" />
              {intl.formatMessage({ id: "share.task.action" })}
            </Button>
            {!activeTaskId ? (
              <p className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "share.task.noActiveTask" })}
              </p>
            ) : null}
          </section>

          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "share.note" })}
          </p>
        </div>

        <DialogFooter className="px-5 pb-5">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {intl.formatMessage({ id: "common.close" })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

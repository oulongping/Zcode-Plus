import { PreinstalledToolsDialog } from "@/preinstalled-tools/index.js";
import { useState } from "react";
import { DEPLOYMENT_CAPABILITIES, DesktopCommandIds } from "@zcode/shared";
import {
  TID_WORKSPACE_HELP_MENU_RESOURCE_MANAGER,
  TID_WORKSPACE_HELP_MENU_TRIGGER,
} from "@zcode/shared/test-ids";
import {
  ActivityIcon,
  BookOpenIcon,
  CircleHelpIcon,
  CopyIcon,
  DownloadIcon,
  LightbulbIcon,
  InfoIcon,
  InboxIcon,
  MessageSquareIcon,
  UsersIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { cn } from "@/components/lib/utils.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useFeedbackStore } from "@/feedback/feedbackStore.js";
import { useDesktopUpdateMenu } from "@/desktop-update/index.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useVulnerabilityReportUrl } from "@/hooks/useVulnerabilityReportUrl.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { createHelpMenuActionHandlers } from "@/lib/helpMenuActions.js";
import {
  appendFeedbackLinkToken,
  openLocalAccountFeedbackCenter,
  useLocalAccountFeedbackLinkToken,
  useLocalAccountFeedbackUnreadCount,
} from "@/local-account-feedback/index.js";
import {
  buildFeedbackUrl,
  hasExternalFeedbackForm,
  useDeploymentLinks,
} from "@/lib/productDocs.js";
import { toast } from "@/components/ui/toast.js";

export function WorkspaceHelpMenuButton({
  className,
  isDesktop = false,
}: {
  className?: string;
  /**
   * 是否桌面端。由挂载处注入而不是在组件内嗅探：Web 的 IPlatformService 桩同样实现了
   * executeDesktopCommand（no-op），拿它判定会让 Web 端出现一个点了没反应的「资源管理器」。
   */
  isDesktop?: boolean;
}) {
  const { intl, locale } = useZCodeIntl();
  const platform = usePlatform();
  const deploymentLinks = useDeploymentLinks();
  const [open, setOpen] = useState(false);
  const [preinstalledToolsOpen, setPreinstalledToolsOpen] = useState(false);
  const { url: vulnerabilityReportUrl, loading: vulnerabilityReportLoading } =
    useVulnerabilityReportUrl(open && DEPLOYMENT_CAPABILITIES.feedback);
  const updateMenu = useDesktopUpdateMenu(isDesktop);
  const openFeedbackSubmit = useFeedbackStore((state) => state.openSubmit);
  const openFeatureRequest = useFeedbackStore((state) => state.openFeatureRequest);
  const { requestLinkToken } = useLocalAccountFeedbackLinkToken();
  const unreadFeedbackCount = useLocalAccountFeedbackUnreadCount();
  const helpMenuLabel = intl.formatMessage({ id: "workspaceHeader.help.menu" });
  const helpMenuActions = createHelpMenuActionHandlers({
    platform,
    intl,
    openSubmit: openFeedbackSubmit,
    productDocsUrl: deploymentLinks.productDocsUrl,
  });
  const handleOpenCommunity = () => {
    if (deploymentLinks.communityUrl) {
      void platform.openExternal(deploymentLinks.communityUrl);
      return;
    }
    void platform.openCommunity();
  };
  // 自建部署：先取短时效 link token，让反馈页提交时关联登录账号并接收状态通知。
  const openExternalFeedback = async (kind?: "bug" | "feature") => {
    const baseUrl = buildFeedbackUrl(deploymentLinks, locale, kind);
    const token = await requestLinkToken();
    void platform.openExternal(appendFeedbackLinkToken(baseUrl, token));
  };
  const handleOpenIssueReport = () => {
    if (hasExternalFeedbackForm(deploymentLinks)) {
      void openExternalFeedback();
      return;
    }
    helpMenuActions.openIssueReport();
  };
  // 自建部署没有官方工单接口：产品需求同样走内部反馈表单，预选「产品建议」。
  const handleOpenProductRequest = () => {
    if (hasExternalFeedbackForm(deploymentLinks)) {
      void openExternalFeedback("feature");
      return;
    }
    openFeatureRequest();
  };
  const handleOpenResourceManager = () => {
    void platform.executeDesktopCommand(DesktopCommandIds.OpenResourceManager);
  };

  const handleShowAbout = () => {
    void platform.executeDesktopCommand(DesktopCommandIds.ShowAbout);
  };

  const handleCopyDeviceMid = async () => {
    try {
      const deviceMid = platform.getDeviceId();
      if (!deviceMid || typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(deviceMid);
      toast(intl.formatMessage({ id: "workspaceHeader.help.deviceMidCopied" }));
    } catch {
      toast(intl.formatMessage({ id: "workspaceHeader.help.deviceMidCopyFailed" }));
    }
  };

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <ControlHintTooltip title={helpMenuLabel} side="bottom">
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-md"
              // Settings 页会把帮助按钮绝对定位在 Electron 顶部拖拽区上方。
              // 只依赖外层容器 no-drag 时，真实 trigger 仍可能被标题栏 drag 区吞掉点击。
              className={cn(
                "relative text-foreground hover:bg-hover hover:text-foreground [app-region:no-drag]",
                className,
              )}
              aria-label={helpMenuLabel}
              data-testid={TID_WORKSPACE_HELP_MENU_TRIGGER}
            >
              <CircleHelpIcon className="size-4" />
              {unreadFeedbackCount > 0 ? (
                <span className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-destructive" />
              ) : null}
            </Button>
          </DropdownMenuTrigger>
        </ControlHintTooltip>
        <DropdownMenuContent
          align="end"
          className="min-w-0 w-max [&_[data-slot=dropdown-menu-item]]:pr-6"
        >
          {deploymentLinks.productDocsUrl ? (
            <DropdownMenuItem onSelect={helpMenuActions.openProductDocs}>
              <BookOpenIcon className="size-4" />
              {intl.formatMessage({ id: "workspaceHeader.help.docs" })}
            </DropdownMenuItem>
          ) : null}
          {DEPLOYMENT_CAPABILITIES.community || deploymentLinks.communityUrl ? (
            <DropdownMenuItem onSelect={handleOpenCommunity}>
              <UsersIcon className="size-4" />
              {intl.formatMessage({ id: "workspaceHeader.help.community" })}
            </DropdownMenuItem>
          ) : null}
          {DEPLOYMENT_CAPABILITIES.feedback || hasExternalFeedbackForm(deploymentLinks) ? (
            <>
              <DropdownMenuItem onSelect={handleOpenIssueReport}>
                <MessageSquareIcon className="size-4" />
                {intl.formatMessage({ id: "workspaceHeader.help.issueReport" })}
              </DropdownMenuItem>
              {DEPLOYMENT_CAPABILITIES.feedback &&
              (vulnerabilityReportLoading || vulnerabilityReportUrl) ? (
                <DropdownMenuItem
                  disabled={vulnerabilityReportLoading}
                  aria-busy={vulnerabilityReportLoading}
                  onSelect={
                    vulnerabilityReportUrl
                      ? () => platform.openExternal(vulnerabilityReportUrl)
                      : undefined
                  }
                >
                  <ShieldAlertIcon className="size-4" />
                  {intl.formatMessage({ id: "workspaceHeader.help.reportVulnerability" })}
                </DropdownMenuItem>
              ) : null}
              {DEPLOYMENT_CAPABILITIES.feedback || hasExternalFeedbackForm(deploymentLinks) ? (
                <DropdownMenuItem onSelect={handleOpenProductRequest}>
                  <LightbulbIcon className="size-4" />
                  {intl.formatMessage({ id: "workspaceHeader.help.productRequest" })}
                </DropdownMenuItem>
              ) : null}
              {hasExternalFeedbackForm(deploymentLinks) ? (
                <DropdownMenuItem onSelect={openLocalAccountFeedbackCenter}>
                  <InboxIcon className="size-4" />
                  {intl.formatMessage({ id: "workspaceHeader.help.myFeedback" })}
                  {unreadFeedbackCount > 0 ? (
                    <Badge variant="destructive" className="ml-1 h-4 min-w-4 px-1 text-[10px]">
                      {unreadFeedbackCount > 99 ? "99+" : unreadFeedbackCount}
                    </Badge>
                  ) : null}
                </DropdownMenuItem>
              ) : null}
            </>
          ) : null}
          {/* Windows/Linux 没有原生菜单栏，自绘标题栏箭头菜单也已下线，
            资源管理器只能从这里进；Web 端没有该窗口，不渲染。 */}
          {isDesktop ? (
            <>
              <DropdownMenuSeparator />
              {/* 独立导出入口曾被移除；复用原菜单动作，保持打包、系统定位与提示一致。 */}
              <DropdownMenuItem onSelect={helpMenuActions.exportLogs}>
                <DownloadIcon className="size-4" />
                {intl.formatMessage({ id: "titleBar.menu.help.exportLogs" })}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={handleCopyDeviceMid}>
                <CopyIcon className="size-4" />
                {intl.formatMessage({ id: "workspaceHeader.help.copyDeviceMid" })}
              </DropdownMenuItem>
              <DropdownMenuItem
                data-testid={TID_WORKSPACE_HELP_MENU_RESOURCE_MANAGER}
                onSelect={handleOpenResourceManager}
              >
                <ActivityIcon className="size-4" />
                {intl.formatMessage({ id: "titleBar.menu.help.resourceManager" })}
              </DropdownMenuItem>
              <DropdownMenuItem
                data-testid="workspace-help-menu-preinstalled-tools"
                onSelect={() => setPreinstalledToolsOpen(true)}
              >
                <DownloadIcon className="size-4" />
                {intl.formatMessage({ id: "preinstalledTools.title" })}
              </DropdownMenuItem>
              {updateMenu.visible ? (
                <DropdownMenuItem
                  disabled={updateMenu.disabled}
                  onSelect={updateMenu.checkForUpdates}
                >
                  <RefreshCwIcon className="size-4" />
                  {updateMenu.labelId === "desktopMenu.help.restartToUpdate" ? (
                    <>
                      <span className="whitespace-nowrap">
                        {intl.formatMessage({ id: "desktopMenu.help.restartUpdateAction" })}
                      </span>
                      <Badge
                        variant="secondary"
                        className="h-4 px-1.5 py-0 bg-success/10 text-success"
                      >
                        {updateMenu.labelValues?.version}
                      </Badge>
                    </>
                  ) : (
                    intl.formatMessage({ id: updateMenu.labelId }, updateMenu.labelValues)
                  )}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onSelect={handleShowAbout}>
                <InfoIcon className="size-4" />
                {intl.formatMessage({ id: "titleBar.menu.help.about" })}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {isDesktop ? (
        <PreinstalledToolsDialog
          open={preinstalledToolsOpen}
          onOpenChange={setPreinstalledToolsOpen}
        />
      ) : null}
    </>
  );
}

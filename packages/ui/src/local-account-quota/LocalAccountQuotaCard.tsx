import { RefreshCcw } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useLocalAccountQuota } from "./useLocalAccountQuota.js";

const PERIOD_LABEL_KEYS = {
  day: "settings.usage.localAccountQuota.period.day",
  week: "settings.usage.localAccountQuota.period.week",
  month: "settings.usage.localAccountQuota.period.month",
} as const;

function formatQuotaNumber(locale: string, value: number): string {
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: value > 0 && value < 100 ? 2 : 0,
  }).format(value);
}

function QuotaMetric({
  label,
  used,
  limit,
  locale,
  unlimitedLabel,
}: {
  label: string;
  used: number | null;
  limit: number | null;
  locale: string;
  unlimitedLabel: string;
}) {
  const percentage =
    limit != null && limit > 0 && used != null
      ? Math.min(100, Math.max(0, (used / limit) * 100))
      : null;
  const value =
    limit == null
      ? unlimitedLabel
      : used == null
        ? formatQuotaNumber(locale, limit)
        : `${formatQuotaNumber(locale, used)} / ${formatQuotaNumber(locale, limit)}`;
  return (
    <div className="min-w-0 rounded-lg border border-border px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-ui-sm text-foreground-subtle">{label}</span>
        <span className="shrink-0 text-ui-base font-medium text-foreground">{value}</span>
      </div>
      {percentage != null ? (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-hover">
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-500 ease-out motion-reduce:transition-none"
            style={{ width: `${percentage}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

/**
 * 本地账号额度卡。
 *
 * 只在本地账号服务返回可用快照时渲染；官方 Z.ai/BigModel 环境不显示。
 * 额度由管理端配置、网关强制校验，这里只做只读展示。
 */
export function LocalAccountQuotaCard() {
  const { intl, locale } = useZCodeIntl();
  const { snapshot, loading, error, refresh } = useLocalAccountQuota();
  if (!snapshot?.available) {
    return null;
  }
  const effective = snapshot.effective;
  const usage = snapshot.usage;
  const organization = snapshot.organization;
  const period = usage?.window.period ?? effective?.period ?? "month";
  const unlimitedLabel = intl.formatMessage({ id: "settings.usage.localAccountQuota.unlimited" });
  return (
    <section className="rounded-xl bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-ui-base font-medium text-foreground">
            {intl.formatMessage({ id: "settings.usage.localAccountQuota.title" })}
          </div>
          <div className="mt-1 text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.usage.localAccountQuota.description" })}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {usage ? (
            <span className="rounded-md bg-surface-hover px-2 py-1 text-ui-xs text-foreground-subtle">
              {intl.formatMessage({ id: PERIOD_LABEL_KEYS[period] })} · {usage.window.from} ~{" "}
              {usage.window.to}
            </span>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 rounded-md bg-background"
            disabled={loading}
            onClick={() => {
              void refresh();
            }}
          >
            <RefreshCcw className={loading ? "size-3.5 animate-spin" : "size-3.5"} />
            {intl.formatMessage({ id: "settings.usage.refresh" })}
          </Button>
        </div>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <QuotaMetric
          label={intl.formatMessage({ id: "settings.usage.localAccountQuota.rpm" })}
          used={null}
          limit={effective?.rpmLimit ?? null}
          locale={locale}
          unlimitedLabel={unlimitedLabel}
        />
        <QuotaMetric
          label={intl.formatMessage({ id: "settings.usage.localAccountQuota.dailyTokens" })}
          used={usage?.dailyTokens ?? null}
          limit={effective?.dailyTokenLimit ?? null}
          locale={locale}
          unlimitedLabel={unlimitedLabel}
        />
        <QuotaMetric
          label={intl.formatMessage({ id: "settings.usage.localAccountQuota.periodTokens" })}
          used={usage?.periodTokens ?? null}
          limit={effective?.periodTokenLimit ?? null}
          locale={locale}
          unlimitedLabel={unlimitedLabel}
        />
        <QuotaMetric
          label={intl.formatMessage({ id: "settings.usage.localAccountQuota.periodCredits" })}
          used={usage?.periodCredits ?? null}
          limit={effective?.creditLimit ?? null}
          locale={locale}
          unlimitedLabel={unlimitedLabel}
        />
      </div>

      {organization ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-3 text-ui-sm text-foreground-subtle">
          <span>{intl.formatMessage({ id: "settings.usage.localAccountQuota.organizationPool" })}</span>
          <span className="font-medium text-foreground">{organization.name ?? organization.id}</span>
          <span>
            {intl.formatMessage({ id: "settings.usage.localAccountQuota.periodTokens" })} ·{" "}
            {organization.periodTokenLimit == null
              ? unlimitedLabel
              : `${formatQuotaNumber(locale, usage?.periodTokens ?? 0)} / ${formatQuotaNumber(locale, organization.periodTokenLimit)}`}
          </span>
          <span>
            {intl.formatMessage({ id: "settings.usage.localAccountQuota.periodCredits" })} ·{" "}
            {organization.creditLimit == null
              ? unlimitedLabel
              : `${formatQuotaNumber(locale, usage?.periodCredits ?? 0)} / ${formatQuotaNumber(locale, organization.creditLimit)}`}
          </span>
        </div>
      ) : null}

      {error ? (
        <div className="mt-2 text-ui-sm text-destructive">
          {intl.formatMessage({ id: "settings.usage.localAccountQuota.loadFailed" })}
        </div>
      ) : null}
    </section>
  );
}

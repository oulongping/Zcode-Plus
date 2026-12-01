import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { ZCodeQueueOccupancySnapshot } from "@zcode/shared";

const PERSON_SLOT_COUNT = 10;

const TONE_BY_STATE = {
  idle: "text-success",
  busy: "text-warning",
  congested: "text-orange-500 dark:text-orange-400",
  queued: "text-destructive",
} as const;

function PersonIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 10 12"
      fill="currentColor"
      aria-hidden="true"
      className={cn("size-[9px] shrink-0", className)}
    >
      <circle cx="5" cy="2.4" r="2.05" />
      <path d="M0.7 11.5c0-2.55 1.9-4.6 4.3-4.6s4.3 2.05 4.3 4.6z" />
    </svg>
  );
}

export interface ModelQueueOccupancyBadgeProps {
  snapshot: ZCodeQueueOccupancySnapshot;
  /** full：选择器整排；compact：输入区触发器与手机选择器行。 */
  variant?: "full" | "compact";
  /** 紧凑形态只在拥堵/排队时出现，避免空闲时占用输入区宽度。 */
  onlyWhenCongested?: boolean;
  className?: string;
}

/**
 * 网关繁忙度小人。颜色只作用于图标，状态仍由文字/aria 表达；
 * 只有拥堵与排队时让最后一个小人轻微呼吸，避免整排同时动画。
 */
export function ModelQueueOccupancyBadge({
  snapshot,
  variant = "full",
  onlyWhenCongested = false,
  className,
}: ModelQueueOccupancyBadgeProps) {
  const { intl } = useZCodeIntl();
  if (onlyWhenCongested && snapshot.state !== "congested" && snapshot.state !== "queued") {
    return null;
  }

  const percent = Math.round(snapshot.worstPercent);
  const ariaLabel = intl.formatMessage(
    { id: "chat.modelOccupancy.aria" },
    { percent, count: snapshot.personCount },
  );
  const ageSeconds = Math.max(0, Math.round((Date.now() - snapshot.observedAt) / 1_000));
  const tooltipLabel =
    ageSeconds < 5
      ? intl.formatMessage(
          { id: "chat.modelOccupancy.tooltipJustNow" },
          { active: snapshot.active, max: snapshot.maxConcurrent, queued: snapshot.queued },
        )
      : intl.formatMessage(
          { id: "chat.modelOccupancy.tooltip" },
          {
            active: snapshot.active,
            max: snapshot.maxConcurrent,
            queued: snapshot.queued,
            seconds: ageSeconds,
          },
        );
  const tone = TONE_BY_STATE[snapshot.state];
  const breathing = snapshot.state === "congested" || snapshot.state === "queued";

  if (variant === "compact") {
    return (
      <span
        role="img"
        aria-label={ariaLabel}
        title={tooltipLabel}
        data-model-queue-occupancy="compact"
        data-model-queue-state={snapshot.state}
        className={cn(
          "inline-flex h-5 w-12 shrink-0 items-center justify-center gap-0.5 tabular-nums",
          className,
        )}
      >
        <span className={cn("inline-flex", tone)}>
          <PersonIcon className={cn(breathing && "animate-pulse motion-reduce:animate-none")} />
        </span>
        <span className="text-ui-xs text-foreground-subtle">
          {snapshot.personCount}/{PERSON_SLOT_COUNT}
        </span>
      </span>
    );
  }

  const stateLabel =
    snapshot.state === "queued" && snapshot.queued > 0
      ? intl.formatMessage({ id: "chat.modelOccupancy.queuedCount" }, { count: snapshot.queued })
      : intl.formatMessage({ id: `chat.modelOccupancy.${snapshot.state}` });

  return (
    <span
      role="img"
      aria-label={ariaLabel}
      title={tooltipLabel}
      data-model-queue-occupancy="full"
      data-model-queue-state={snapshot.state}
      className={cn("inline-flex shrink-0 items-center gap-1", className)}
    >
      <span aria-hidden="true" className={cn("inline-flex w-[108px] items-center gap-0.5", tone)}>
        {Array.from({ length: PERSON_SLOT_COUNT }, (_, index) => {
          const filled = index < snapshot.personCount;
          const isLast = index === snapshot.personCount - 1;
          return (
            <span
              key={index}
              className="inline-flex size-[9px] shrink-0 items-center justify-center"
            >
              {filled ? (
                <PersonIcon
                  className={cn(isLast && breathing && "animate-pulse motion-reduce:animate-none")}
                />
              ) : null}
            </span>
          );
        })}
      </span>
      <span className="whitespace-nowrap text-ui-xs text-foreground-subtle">{stateLabel}</span>
    </span>
  );
}

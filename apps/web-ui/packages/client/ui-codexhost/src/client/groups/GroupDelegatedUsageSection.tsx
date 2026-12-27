/** Harness-grouped delegated sub-session token usage for the desktop usage popover. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import type {
  GroupDelegatedHarnessUsage,
  GroupDelegatedThreadUsage,
  GroupDelegatedUsageSummary,
} from "@codexhost/shared-contracts";
import type { TranslateNS } from "@deepseek-ai/dsh-client-ui-slots";
import {
  StateDot,
  Tooltip,
  UiIcon,
  type StateDotState,
} from "@deepseek-ai/dsh-client-ui-primitives";
import { ArrowDown01Icon, ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { RoleHarnessIcon } from "../roles/RoleHarnessIcon.tsx";
import {
  formatGroupPercent,
  formatGroupTokenTotal,
  formatGroupTokens,
  resolveCacheHitRatePercent,
  resolveConsumedTokenUsage,
  resolveContextTone,
  resolveMemberContextPercent,
  sortDelegatedUsageThreads,
} from "./usage-summary.ts";
import css from "./GroupDelegatedUsageSection.module.css";

const MAX_VISIBLE_ROWS = 5;

export interface GroupDelegatedUsageSectionProps {
  readonly threads: readonly GroupDelegatedThreadUsage[];
  readonly summary?: GroupDelegatedUsageSummary | undefined;
  readonly harnessLabelOf: (harnessId: string) => string;
  readonly onOpenThread: (threadId: string) => void;
  readonly t: TranslateNS<"codexhostGroups">;
}

function isActiveThread(thread: GroupDelegatedThreadUsage): boolean {
  return thread.status === "needsYou" || thread.status === "running";
}

function statusDotState(status: GroupDelegatedThreadUsage["status"]): StateDotState {
  switch (status) {
    case "needsYou":
      return "warning";
    case "running":
      return "ongoing";
    case "failed":
      return "error";
    case "completed":
      return "done";
  }
}

function shortThreadLabel(threadId: string): string {
  const trimmed = threadId.trim();
  if (trimmed.length <= 12) return trimmed;
  return `…${trimmed.slice(-8)}`;
}

function optionalTokens(value: number | undefined): string {
  return value !== undefined ? formatGroupTokens(value) : "—";
}

function tokenBreakdownLabel(
  t: TranslateNS<"codexhostGroups">,
  tokens: {
    readonly inputTokens?: number | undefined;
    readonly outputTokens?: number | undefined;
    readonly cachedInputTokens?: number | undefined;
    readonly cacheHitInputTokens?: number | undefined;
  },
): string {
  const cacheRate = resolveCacheHitRatePercent(
    tokens.cachedInputTokens,
    tokens.cacheHitInputTokens,
  );
  return t("usage.tokenBreakdown", {
    input: optionalTokens(tokens.inputTokens),
    cacheRate: cacheRate !== undefined ? formatGroupPercent(cacheRate) : "—",
    output: optionalTokens(tokens.outputTokens),
  });
}

function compareHarnessGroups(
  left: GroupDelegatedHarnessUsage,
  right: GroupDelegatedHarnessUsage,
): number {
  const activeDelta = Number(right.activeCount > 0) - Number(left.activeCount > 0);
  if (activeDelta !== 0) return activeDelta;
  const tokenDelta = (right.totalTokens ?? -1) - (left.totalTokens ?? -1);
  if (tokenDelta !== 0) return tokenDelta;
  const countDelta = right.totalCount - left.totalCount;
  if (countDelta !== 0) return countDelta;
  return left.harnessId.localeCompare(right.harnessId);
}

function DelegatedThreadRow({
  entry,
  visibleIds,
  onOpenThread,
  t,
}: {
  readonly entry: GroupDelegatedThreadUsage;
  readonly visibleIds: ReadonlySet<string>;
  readonly onOpenThread: (threadId: string) => void;
  readonly t: TranslateNS<"codexhostGroups">;
}): ReactNode {
  const contextPct = resolveMemberContextPercent(entry.usage);
  const active = isActiveThread(entry);
  const tone = active ? resolveContextTone(contextPct) : "normal";
  const statusText = t(`subsessions.status.${entry.status}`);
  const title = entry.title?.trim() || shortThreadLabel(entry.threadId);
  const tokens = resolveConsumedTokenUsage(entry.usage, entry.error, entry.harnessId);
  const tokensText =
    entry.usage?.contextUsedTokens !== undefined && entry.usage?.contextWindowTokens !== undefined
      ? `${formatGroupTokens(entry.usage.contextUsedTokens)} / ${formatGroupTokens(entry.usage.contextWindowTokens)}`
      : undefined;
  const visualDepth = entry.depth >= 2 && !visibleIds.has(entry.parentThreadId) ? 1 : entry.depth;
  return (
    <div
      className={clsx(
        css.subsessionRow,
        visualDepth >= 2 ? css.depth2 : visualDepth === 1 ? css.depth1 : undefined,
      )}
      data-group-usage-delegated-thread={entry.threadId}
      data-status={entry.status}
    >
      <div className={css.subsessionTop}>
        <button
          type="button"
          className={css.subsessionJumpBtn}
          title={`${title} · ${statusText}`}
          onClick={() => onOpenThread(entry.threadId)}
        >
          <span className={css.subsessionTitle}>{title}</span>
          <span className={css.statusDot} title={statusText} aria-label={statusText}>
            <StateDot state={statusDotState(entry.status)} size={10} />
          </span>
        </button>
        <span
          className={css.subsessionCost}
          data-group-usage-delegated-tokens=""
          title={tokens.totalTokens !== undefined ? tokenBreakdownLabel(t, tokens) : undefined}
        >
          {formatGroupTokenTotal(tokens.totalTokens, tokens.isTokenLowerBound)}
        </span>
      </div>
      <div className={css.subsessionBottom}>
        <div className={css.subsessionContextTrack} aria-hidden="true">
          <div
            className={clsx(
              css.subsessionContextFill,
              !active
                ? css.subsessionContextFillHistory
                : tone === "warn"
                  ? css.subsessionContextFillWarn
                  : tone === "critical"
                    ? css.subsessionContextFillCritical
                    : undefined,
            )}
            style={{ width: `${contextPct !== undefined ? Math.round(contextPct) : 0}%` }}
          />
        </div>
        <span className={css.subsessionContextPct}>
          {contextPct !== undefined
            ? tokensText !== undefined
              ? `${tokensText} · ${formatGroupPercent(contextPct)}`
              : formatGroupPercent(contextPct)
            : "—"}
        </span>
      </div>
    </div>
  );
}

function HarnessGroup({
  group,
  threads,
  harnessLabelOf,
  onOpenThread,
  t,
}: {
  readonly group: GroupDelegatedHarnessUsage;
  readonly threads: readonly GroupDelegatedThreadUsage[];
  readonly harnessLabelOf: (harnessId: string) => string;
  readonly onOpenThread: (threadId: string) => void;
  readonly t: TranslateNS<"codexhostGroups">;
}): ReactNode {
  const activeThreads = threads.filter(isActiveThread);
  const finishedThreads = threads.filter((entry) => !isActiveThread(entry));
  const totalFinished = Math.max(0, group.totalCount - group.activeCount);
  const missingFinished = Math.max(0, totalFinished - finishedThreads.length);
  const [expanded, setExpanded] = useState(group.activeCount > 0);
  const [showAllActive, setShowAllActive] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showAllHistory, setShowAllHistory] = useState(false);

  const prevActiveCountRef = useRef(group.activeCount);

  useEffect(() => {
    const previous = prevActiveCountRef.current;
    prevActiveCountRef.current = group.activeCount;
    if (previous === 0 && group.activeCount > 0) {
      setExpanded(true);
    }
  }, [group.activeCount]);

  const activeVisible = showAllActive ? activeThreads : activeThreads.slice(0, MAX_VISIBLE_ROWS);
  const activeHidden = activeThreads.length - activeVisible.length;
  const historyVisible = showAllHistory
    ? finishedThreads
    : finishedThreads.slice(0, MAX_VISIBLE_ROWS);
  const historyHidden = finishedThreads.length - historyVisible.length;
  const activeVisibleIds = new Set(activeVisible.map((entry) => entry.threadId));
  const historyVisibleIds = new Set(historyVisible.map((entry) => entry.threadId));
  const statusText =
    group.activeCount > 0
      ? t("usage.delegatedHarnessActive", {
          active: String(group.activeCount),
          maxContext:
            group.maxActiveContextPercent !== null
              ? formatGroupPercent(group.maxActiveContextPercent)
              : "—",
        })
      : t("usage.delegatedHarnessFinished");
  const groupTooltip = tokenBreakdownLabel(t, group);

  const historyList = (visibleIds: ReadonlySet<string>, marker: string): ReactNode => (
    <div className={css.delegatedList} data-group-usage-history-list={marker}>
      {historyVisible.length > 0 && (
        <div className={css.delegatedList}>
          {historyVisible.map((entry) => (
            <DelegatedThreadRow
              key={entry.threadId}
              entry={entry}
              visibleIds={visibleIds}
              onOpenThread={onOpenThread}
              t={t}
            />
          ))}
        </div>
      )}
      {historyHidden > 0 && (
        <button
          type="button"
          className={css.showMoreBtn}
          data-group-usage-history-more=""
          onClick={() => setShowAllHistory(true)}
        >
          {t("usage.delegatedShowMore", { count: String(historyHidden) })}
        </button>
      )}
      {missingFinished > 0 && (
        <div className={css.olderNote} data-group-usage-history-omitted="">
          {t("usage.delegatedOlderIncluded", { count: String(missingFinished) })}
        </div>
      )}
    </div>
  );

  return (
    <div
      className={css.harnessGroup}
      data-group-usage-harness={group.harnessId}
      data-group-usage-harness-active={group.activeCount}
    >
      <button
        type="button"
        className={css.harnessHeader}
        aria-expanded={expanded}
        data-group-usage-harness-toggle={group.harnessId}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <UiIcon icon={expanded ? ArrowDown01Icon : ArrowRight01Icon} size={13} />
        <RoleHarnessIcon harnessId={group.harnessId} size={12} />
        <span className={css.harnessIdentity}>
          <span className={css.harnessName}>{harnessLabelOf(group.harnessId)}</span>
          <span className={css.harnessCount}>×{group.totalCount}</span>
        </span>
        <span className={css.harnessStatus}>{statusText}</span>
        <Tooltip label={groupTooltip} side="top" align="end">
          <span className={css.harnessTokens} data-group-usage-harness-tokens="">
            {formatGroupTokenTotal(group.totalTokens, group.isTokenLowerBound)}
          </span>
        </Tooltip>
      </button>

      {expanded &&
        (group.activeCount > 0 ? (
          <>
            {activeVisible.length > 0 && (
              <div className={css.delegatedList} data-group-usage-active-list="">
                {activeVisible.map((entry) => (
                  <DelegatedThreadRow
                    key={entry.threadId}
                    entry={entry}
                    visibleIds={activeVisibleIds}
                    onOpenThread={onOpenThread}
                    t={t}
                  />
                ))}
              </div>
            )}
            {activeHidden > 0 && (
              <button
                type="button"
                className={css.showMoreBtn}
                data-group-usage-active-more=""
                onClick={() => setShowAllActive(true)}
              >
                {t("usage.delegatedShowMore", { count: String(activeHidden) })}
              </button>
            )}
            {totalFinished > 0 && !showHistory && (
              <button
                type="button"
                className={css.finishedToggle}
                data-group-usage-finished-toggle={group.harnessId}
                onClick={() => setShowHistory(true)}
              >
                {t("usage.delegatedViewFinished", { count: String(totalFinished) })}
              </button>
            )}
            {totalFinished > 0 && showHistory && historyList(historyVisibleIds, group.harnessId)}
          </>
        ) : (
          historyList(historyVisibleIds, group.harnessId)
        ))}
    </div>
  );
}

export function GroupDelegatedUsageSection({
  threads,
  summary,
  harnessLabelOf,
  onOpenThread,
  t,
}: GroupDelegatedUsageSectionProps): ReactNode {
  const orderedThreads = useMemo(() => sortDelegatedUsageThreads(threads), [threads]);
  const groups = useMemo(
    () => [...(summary?.byHarness ?? [])].sort(compareHarnessGroups),
    [summary?.byHarness],
  );
  const threadsByHarness = useMemo(() => {
    const result = new Map<string, GroupDelegatedThreadUsage[]>();
    for (const entry of orderedThreads) {
      const list = result.get(entry.harnessId) ?? [];
      list.push(entry);
      result.set(entry.harnessId, list);
    }
    return result;
  }, [orderedThreads]);

  if (groups.length === 0) return null;

  return (
    <div className={css.delegatedBlock} data-group-usage-delegated="">
      {groups.map((group) => (
        <HarnessGroup
          key={group.harnessId}
          group={group}
          threads={threadsByHarness.get(group.harnessId) ?? []}
          harnessLabelOf={harnessLabelOf}
          onOpenThread={onOpenThread}
          t={t}
        />
      ))}
    </div>
  );
}

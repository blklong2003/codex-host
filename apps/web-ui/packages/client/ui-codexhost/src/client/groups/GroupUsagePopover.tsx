/** Group Chat header context & cost summary button + per-member compaction popover. */
import { memo, useState, type ReactNode } from "react";
import clsx from "clsx";
import type { GroupMember, GroupMemberUsageSnapshot, GroupRoom } from "@codexhost/shared-contracts";
import type { WorkspaceSnapshot } from "@deepseek-ai/dsh-api-workspace-controller/client";
import type { TranslateNS } from "@deepseek-ai/dsh-client-ui-slots";
import { IconRefreshOutlineRegular, Menu, Tooltip } from "@deepseek-ai/dsh-client-ui-primitives";
import { MemberAvatar } from "./GroupAvatarStack.tsx";
import { GroupDelegatedUsageSection } from "./GroupDelegatedUsageSection.tsx";
import { resolveMemberHost, type RemotePeerSummaryLike } from "./derive.ts";
import {
  formatGroupPercent,
  formatGroupTokenTotal,
  formatGroupTokens,
  GROUP_CONTEXT_WARN_PERCENT,
  resolveCacheHitRatePercent,
  resolveContextTone,
  resolveMemberContextPercent,
  resolveMemberBranchTokens,
  type GroupUsageSummary,
} from "./usage-summary.ts";
import css from "./GroupUsagePopover.module.css";

export interface GroupUsagePopoverProps {
  readonly room: GroupRoom;
  readonly members: readonly GroupMember[];
  readonly snapshotsByMemberId: ReadonlyMap<string, GroupMemberUsageSnapshot>;
  readonly summary: GroupUsageSummary;
  readonly loading: boolean;
  readonly error: string | null;
  readonly compactingMemberIds: ReadonlySet<string>;
  readonly memberCompactErrors: ReadonlyMap<string, string>;
  readonly runningMemberIds: ReadonlySet<string>;
  readonly workspacesSnapshot?: Pick<WorkspaceSnapshot, "items"> | undefined;
  readonly peersByHostId?: ReadonlyMap<string, RemotePeerSummaryLike> | undefined;
  readonly harnessLabelOf: (harnessId: string) => string;
  readonly onRefresh: () => void;
  readonly onCompactMember: (member: GroupMember) => void;
  readonly onJumpMemberThread: (member: GroupMember) => void;
  readonly onOpenDelegatedThread: (threadId: string) => void;
  readonly t: TranslateNS<"codexhostGroups">;
}

function ContextGaugeIcon({ size = 14 }: { readonly size?: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3 11.5a5.5 5.5 0 1 1 10 0"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
      <path d="M8 9.25 10.6 6.4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      <circle cx="8" cy="9.5" r="1.15" fill="currentColor" />
    </svg>
  );
}

export function CompactContextIcon({ size = 12 }: { readonly size?: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3 2.75h10M3 13.25h10M8 4.75v3m0 0L6.25 6M8 7.75 9.75 6M8 11.25v-3m0 0L6.25 10M8 8.25 9.75 10"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function optionalTokens(value: number | undefined): string {
  return value !== undefined ? formatGroupTokens(value) : "—";
}

function tokenBreakdownLabel(
  t: TranslateNS<"codexhostGroups">,
  values: {
    readonly inputTokens?: number | undefined;
    readonly outputTokens?: number | undefined;
    readonly cachedInputTokens?: number | undefined;
    readonly cacheHitInputTokens?: number | undefined;
  },
): string {
  const cacheRate = resolveCacheHitRatePercent(
    values.cachedInputTokens,
    values.cacheHitInputTokens,
  );
  return t("usage.tokenBreakdown", {
    input: optionalTokens(values.inputTokens),
    cacheRate: cacheRate !== undefined ? formatGroupPercent(cacheRate) : "—",
    output: optionalTokens(values.outputTokens),
  });
}

export const GroupUsagePopover = memo(function GroupUsagePopover({
  room,
  members,
  snapshotsByMemberId,
  summary,
  loading,
  error,
  compactingMemberIds,
  memberCompactErrors,
  runningMemberIds,
  workspacesSnapshot,
  peersByHostId,
  harnessLabelOf,
  onRefresh,
  onCompactMember,
  onJumpMemberThread,
  onOpenDelegatedThread,
  t,
}: GroupUsagePopoverProps): ReactNode {
  const [open, setOpen] = useState(false);

  const groupTokensText = formatGroupTokenTotal(summary.totalTokens, summary.isTokenLowerBound);
  const triggerText =
    summary.totalTokens !== undefined ? groupTokensText : t("usage.triggerFallback");
  const triggerTooltip =
    summary.totalTokens !== undefined && summary.maxActiveContextPercent !== undefined
      ? t("usage.triggerTooltipTokensWithContext", {
          tokens: groupTokensText,
          maxContext: formatGroupPercent(summary.maxActiveContextPercent),
        })
      : summary.totalTokens !== undefined
        ? t("usage.triggerTooltipTokens", {
            tokens: groupTokensText,
          })
        : t("usage.triggerTooltipDefault");
  const hasTopBreakdown =
    summary.inputTokens !== undefined ||
    summary.outputTokens !== undefined ||
    summary.cachedInputTokens !== undefined;

  const handleToggle = (): void => {
    setOpen((prev) => {
      const next = !prev;
      if (next) onRefresh();
      return next;
    });
  };

  const anchor = (
    <Tooltip label={triggerTooltip} side="bottom" align="end" portal>
      <button
        type="button"
        className={clsx(
          css.triggerBtn,
          summary.maxActiveContextTone === "warn" && css.triggerBtnWarn,
          summary.maxActiveContextTone === "critical" && css.triggerBtnCritical,
          open && css.triggerBtnOpen,
        )}
        aria-label={triggerTooltip}
        aria-expanded={open}
        data-group-usage-trigger=""
        data-group-usage-tone={summary.maxActiveContextTone}
        onClick={handleToggle}
      >
        <ContextGaugeIcon size={14} />
        <span className={css.triggerCost} data-group-usage-total-tokens="">
          {triggerText}
        </span>
        {summary.maxActiveContextPercent !== undefined &&
          summary.maxActiveContextTone !== "normal" && (
            <span className={css.triggerContextBadge}>
              {formatGroupPercent(summary.maxActiveContextPercent)}
            </span>
          )}
      </button>
    </Tooltip>
  );

  return (
    <Menu open={open} onClose={() => setOpen(false)} align="end" portal anchor={anchor}>
      <div
        className={css.popover}
        data-group-usage-popover=""
        onClick={(event) => event.stopPropagation()}
      >
        <div className={css.popoverHeader}>
          <div className={css.popoverTitleGroup}>
            <span className={css.popoverTitle}>{t("usage.popoverTitle")}</span>
          </div>
          <Tooltip label={t("usage.refresh")} side="bottom" align="end">
            <button
              type="button"
              className={css.refreshBtn}
              aria-label={t("usage.refresh")}
              disabled={loading}
              data-group-usage-refresh=""
              onClick={onRefresh}
            >
              <IconRefreshOutlineRegular size={13} className={clsx(loading && css.spin)} />
            </button>
          </Tooltip>
        </div>

        <div className={css.summaryStrip} data-group-usage-summary="">
          <div className={css.summaryTopRow}>
            <span className={css.summaryLabel}>{t("usage.totalTokensLabel")}</span>
            <span className={css.summaryCostValue} data-group-usage-total-tokens="">
              {groupTokensText}
            </span>
          </div>
          {hasTopBreakdown && (
            <div className={css.summaryDetail}>{tokenBreakdownLabel(t, summary)}</div>
          )}
        </div>

        {error !== null && (
          <div className={css.errorBanner} role="alert">
            {error}
          </div>
        )}

        <div className={css.list} data-group-usage-list="">
          {members.length === 0 ? (
            <div className={css.emptyState}>{t("usage.empty")}</div>
          ) : (
            members.map((member) => {
              const snapshot = snapshotsByMemberId.get(member.memberId);
              const usage = snapshot?.usage ?? null;
              const contextPct = resolveMemberContextPercent(usage);
              const contextTone = resolveContextTone(contextPct);
              const memberHost = resolveMemberHost(member, room, workspacesSnapshot, peersByHostId);
              const memberOffline = memberHost.isRemote && !memberHost.online;
              const memberBusy =
                runningMemberIds.has(member.memberId) || snapshot?.running === true;
              const compacting = compactingMemberIds.has(member.memberId);
              const unsupported = snapshot?.compactSupported === false;
              const compactDisabled = compacting || memberBusy || memberOffline || unsupported;
              const compactTooltip = memberOffline
                ? t("usage.compactDisabledOffline")
                : memberBusy
                  ? t("usage.compactDisabledBusy")
                  : unsupported
                    ? t("usage.compactDisabledUnsupported")
                    : t("usage.compactTooltip", { name: member.displayName });

              const branchTokens = resolveMemberBranchTokens(snapshot);
              const memberTokensText = formatGroupTokenTotal(
                branchTokens.totalTokens,
                branchTokens.isTokenLowerBound,
              );
              const memberTokenTooltip = t("usage.branchTokenTooltip", {
                direct: optionalTokens(branchTokens.directTotalTokens),
                delegated: optionalTokens(branchTokens.delegatedTotalTokens),
                breakdown: tokenBreakdownLabel(t, branchTokens),
              });

              const tokensText =
                usage?.contextUsedTokens !== undefined && usage?.contextWindowTokens !== undefined
                  ? `${formatGroupTokens(usage.contextUsedTokens)} / ${formatGroupTokens(usage.contextWindowTokens)}`
                  : contextPct !== undefined
                    ? ""
                    : t("usage.contextUnavailable");

              const rowError = memberCompactErrors.get(member.memberId) ?? snapshot?.error;

              return (
                <div
                  key={member.memberId}
                  className={css.memberRow}
                  data-group-usage-member={member.memberId}
                >
                  <div className={css.memberTop}>
                    <button
                      type="button"
                      className={css.memberJumpBtn}
                      onClick={() => {
                        setOpen(false);
                        onJumpMemberThread(member);
                      }}
                    >
                      <MemberAvatar member={member} size={18} />
                      <span className={css.memberIdentity}>
                        <span className={css.memberName} title={member.displayName}>
                          {member.displayName}
                        </span>
                        <span className={css.memberHarness}>
                          {harnessLabelOf(member.harnessId)}
                        </span>
                      </span>
                    </button>
                    <Tooltip label={memberTokenTooltip} side="top" align="end">
                      <span className={css.memberCost} data-group-usage-member-tokens="">
                        {memberTokensText}
                      </span>
                    </Tooltip>
                  </div>

                  <div className={css.memberBottom}>
                    <div className={css.contextBlock}>
                      <div className={css.contextMeta}>
                        <span
                          className={clsx(
                            css.contextPercent,
                            contextTone === "warn" && css.contextPercentWarn,
                            contextTone === "critical" && css.contextPercentCritical,
                          )}
                          data-group-usage-member-context=""
                        >
                          {contextPct !== undefined ? formatGroupPercent(contextPct) : "—"}
                        </span>
                        {tokensText && <span className={css.contextTokens}>{tokensText}</span>}
                      </div>
                      <div className={css.contextTrack} aria-hidden="true">
                        <div
                          className={clsx(
                            css.contextFill,
                            contextTone === "warn" && css.contextFillWarn,
                            contextTone === "critical" && css.contextFillCritical,
                          )}
                          style={{
                            width: `${contextPct !== undefined ? Math.round(contextPct) : 0}%`,
                          }}
                        />
                      </div>
                    </div>

                    <Tooltip label={compactTooltip} side="top" align="end">
                      <span>
                        <button
                          type="button"
                          className={clsx(
                            css.compactBtn,
                            contextPct !== undefined &&
                              contextPct >= GROUP_CONTEXT_WARN_PERCENT &&
                              css.compactBtnRecommend,
                          )}
                          disabled={compactDisabled}
                          data-group-usage-compact={member.memberId}
                          onClick={() => onCompactMember(member)}
                        >
                          <CompactContextIcon size={12} />
                          <span>
                            {compacting ? t("usage.compacting") : t("usage.compactAction")}
                          </span>
                        </button>
                      </span>
                    </Tooltip>
                  </div>

                  {rowError !== undefined && (
                    <div className={css.rowError} role="alert">
                      {rowError}
                    </div>
                  )}
                  {(snapshot?.delegatedUsage?.byHarness.length ?? 0) > 0 && (
                    <GroupDelegatedUsageSection
                      threads={snapshot?.delegatedThreads ?? []}
                      summary={snapshot.delegatedUsage}
                      harnessLabelOf={harnessLabelOf}
                      onOpenThread={(threadId) => {
                        setOpen(false);
                        onOpenDelegatedThread(threadId);
                      }}
                      t={t}
                    />
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </Menu>
  );
});

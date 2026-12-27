/** Pure aggregation and formatting helpers for Group Chat member context, tokens, and legacy cost. */
import type {
  GroupDelegatedThreadUsage,
  GroupMember,
  GroupMemberUsageSnapshot,
  ThreadUsageSnapshot,
} from "@codexhost/shared-contracts";

export const GROUP_CONTEXT_WARN_PERCENT = 75;
export const GROUP_CONTEXT_CRITICAL_PERCENT = 90;

export type GroupContextTone = "normal" | "warn" | "critical";

export interface TokenTotals {
  totalTokens: number | undefined;
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  cachedInputTokens: number | undefined;
  cacheHitInputTokens: number | undefined;
  isTokenLowerBound: boolean;
}

export interface GroupHarnessTokenUsage extends TokenTotals {
  readonly harnessId: string;
}

export interface GroupUsageSummary extends TokenTotals {
  readonly totalCostUsd: number | undefined;
  readonly isCostLowerBound: boolean;
  readonly pricedMemberCount: number;
  readonly activeMemberCount: number;
  readonly delegatedCount: number;
  readonly delegatedActiveCount: number;
  readonly totalCredits: number | undefined;
  readonly maxContextPercent: number | undefined;
  readonly maxContextTone: GroupContextTone;
  readonly highContextCount: number;
  readonly byHarness: readonly GroupHarnessTokenUsage[];
  readonly maxActiveContextPercent: number | undefined;
  readonly maxActiveContextTone: GroupContextTone;
  readonly activeHighContextCount: number;
}

export interface MemberBranchTokens extends TokenTotals {
  readonly directTotalTokens: number | undefined;
  readonly delegatedTotalTokens: number | undefined;
}

function trimDecimal(value: number, digits = 1): string {
  return value.toFixed(digits).replace(/\.?0+$/u, "");
}

export function formatGroupTokens(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0";
  if (value < 1_000) return String(Math.round(value));
  if (value < 1_000_000) return `${trimDecimal(value / 1_000)}K`;
  if (value < 1_000_000_000) return `${trimDecimal(value / 1_000_000)}M`;
  return `${trimDecimal(value / 1_000_000_000)}B`;
}

export function formatGroupTokenTotal(
  value: number | null | undefined,
  lowerBound = false,
): string {
  if (value === null || value === undefined) return "—";
  return `${lowerBound ? "≥" : ""}${formatGroupTokens(value)}`;
}

export function formatGroupUsd(amount: number, lowerBound = false): string {
  const formatted = `$${amount.toFixed(amount >= 1 ? 2 : 3)}`;
  return lowerBound ? `≥${formatted}` : formatted;
}

export function formatGroupCredits(value: number): string {
  if (value > 0 && value < 0.001) return "<0.001";
  return trimDecimal(value, 3);
}

export function formatGroupPercent(value: number): string {
  const clamped = Math.max(0, Math.min(100, value));
  return `${Math.round(clamped)}%`;
}

export function resolveCacheHitRatePercent(
  cachedInputTokens: number | undefined,
  cacheHitInputTokens: number | undefined,
): number | undefined {
  if (
    cachedInputTokens === undefined ||
    cacheHitInputTokens === undefined ||
    !Number.isFinite(cachedInputTokens) ||
    !Number.isFinite(cacheHitInputTokens) ||
    cacheHitInputTokens <= 0
  ) {
    return undefined;
  }
  return Math.max(0, Math.min(100, (cachedInputTokens / cacheHitInputTokens) * 100));
}

export function resolveMemberContextPercent(
  usage: ThreadUsageSnapshot | null | undefined,
): number | undefined {
  if (!usage) return undefined;
  const raw =
    usage.contextUsagePercent ??
    (usage.contextUsedTokens !== undefined &&
    usage.contextWindowTokens !== undefined &&
    usage.contextWindowTokens > 0
      ? (usage.contextUsedTokens / usage.contextWindowTokens) * 100
      : undefined);
  if (raw === undefined || !Number.isFinite(raw)) return undefined;
  return Math.max(0, Math.min(100, raw));
}

export function resolveContextTone(percent: number | undefined): GroupContextTone {
  if (percent === undefined) return "normal";
  if (percent >= GROUP_CONTEXT_CRITICAL_PERCENT) return "critical";
  if (percent >= GROUP_CONTEXT_WARN_PERCENT) return "warn";
  return "normal";
}

function nonNegativeNumber(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) ? Math.max(0, value) : undefined;
}

function emptyTokenTotals(): TokenTotals {
  return {
    totalTokens: undefined,
    inputTokens: undefined,
    outputTokens: undefined,
    cachedInputTokens: undefined,
    cacheHitInputTokens: undefined,
    isTokenLowerBound: false,
  };
}

function normalizeTokenUsageForHarness(
  usage: ThreadUsageSnapshot | null | undefined,
  harnessId: string | undefined,
): ThreadUsageSnapshot | null | undefined {
  if (!usage || usage.totalTokens !== undefined) return usage;
  if (
    usage.inputTokens === undefined &&
    usage.cachedInputTokens === undefined &&
    usage.cacheWriteInputTokens === undefined &&
    usage.outputTokens === undefined
  ) {
    return usage;
  }
  const rawInput = usage.inputTokens ?? 0;
  const cachedInput = usage.cachedInputTokens ?? 0;
  const cacheWriteInput = usage.cacheWriteInputTokens ?? 0;
  if (harnessId !== "deepseek-harness" && cachedInput + cacheWriteInput <= rawInput) {
    return usage;
  }
  const inputTokens = rawInput + cachedInput + cacheWriteInput;
  return {
    ...usage,
    inputTokens,
    totalTokens: inputTokens + (usage.outputTokens ?? 0),
  };
}

/** Consumed tokens never fall back to live context occupancy. */
export function resolveConsumedTokenUsage(
  usage: ThreadUsageSnapshot | null | undefined,
  error?: string,
  harnessId?: string,
): TokenTotals {
  const normalizedUsage = normalizeTokenUsageForHarness(usage, harnessId);
  const inputTokens = nonNegativeNumber(normalizedUsage?.inputTokens);
  const outputTokens = nonNegativeNumber(normalizedUsage?.outputTokens);
  const explicitTotal = nonNegativeNumber(normalizedUsage?.totalTokens);
  const fallbackTotal =
    inputTokens === undefined && outputTokens === undefined
      ? undefined
      : (inputTokens ?? 0) + (outputTokens ?? 0);
  const totalTokens = explicitTotal ?? fallbackTotal;
  const cachedInputTokens = nonNegativeNumber(normalizedUsage?.cachedInputTokens);
  return {
    totalTokens,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    cacheHitInputTokens: cachedInputTokens !== undefined ? inputTokens : undefined,
    isTokenLowerBound:
      totalTokens === undefined &&
      ((normalizedUsage?.contextUsedTokens ?? 0) > 0 || error !== undefined),
  };
}

function mergeTokenTotals(target: TokenTotals, source: TokenTotals): void {
  if (source.totalTokens !== undefined) {
    target.totalTokens = (target.totalTokens ?? 0) + source.totalTokens;
  }
  if (source.inputTokens !== undefined) {
    target.inputTokens = (target.inputTokens ?? 0) + source.inputTokens;
  }
  if (source.outputTokens !== undefined) {
    target.outputTokens = (target.outputTokens ?? 0) + source.outputTokens;
  }
  if (source.cachedInputTokens !== undefined) {
    target.cachedInputTokens = (target.cachedInputTokens ?? 0) + source.cachedInputTokens;
  }
  if (source.cacheHitInputTokens !== undefined) {
    target.cacheHitInputTokens = (target.cacheHitInputTokens ?? 0) + source.cacheHitInputTokens;
  }
  if (source.isTokenLowerBound) {
    target.isTokenLowerBound = true;
  }
}

function delegatedTokenTotals(
  delegated: GroupMemberUsageSnapshot["delegatedUsage"] | undefined,
): TokenTotals {
  if (!delegated) return emptyTokenTotals();
  return {
    totalTokens: delegated.totalTokens ?? undefined,
    inputTokens: delegated.inputTokens,
    outputTokens: delegated.outputTokens,
    cachedInputTokens: delegated.cachedInputTokens,
    cacheHitInputTokens: delegated.cacheHitInputTokens,
    isTokenLowerBound: delegated.isTokenLowerBound,
  };
}

export function resolveMemberBranchTokens(
  snapshot: GroupMemberUsageSnapshot | undefined,
): MemberBranchTokens {
  const direct = snapshot
    ? resolveConsumedTokenUsage(snapshot.usage, snapshot.error, snapshot.harnessId)
    : emptyTokenTotals();
  const delegated = delegatedTokenTotals(snapshot?.delegatedUsage);
  const totals = emptyTokenTotals();
  mergeTokenTotals(totals, direct);
  mergeTokenTotals(totals, delegated);
  return {
    ...totals,
    directTotalTokens: direct.totalTokens,
    delegatedTotalTokens: delegated.totalTokens,
  };
}

const DELEGATED_STATUS_RANK: Record<GroupDelegatedThreadUsage["status"], number> = {
  needsYou: 0,
  running: 1,
  failed: 2,
  completed: 3,
};

export function sortDelegatedUsageThreads(
  threads: readonly GroupDelegatedThreadUsage[],
): GroupDelegatedThreadUsage[] {
  if (threads.length <= 1) return [...threads];
  const byId = new Map(threads.map((entry) => [entry.threadId, entry]));
  const roots: GroupDelegatedThreadUsage[] = [];
  const childrenByParent = new Map<string, GroupDelegatedThreadUsage[]>();
  for (const entry of threads) {
    if (entry.parentThreadId !== entry.threadId && byId.has(entry.parentThreadId)) {
      const siblings = childrenByParent.get(entry.parentThreadId) ?? [];
      siblings.push(entry);
      childrenByParent.set(entry.parentThreadId, siblings);
    } else {
      roots.push(entry);
    }
  }
  const updatedAtMs = (entry: GroupDelegatedThreadUsage): number => {
    const value = entry.updatedAt !== undefined ? Date.parse(entry.updatedAt) : Number.NaN;
    return Number.isFinite(value) ? value : 0;
  };
  const metricsById = new Map<string, { rank: number; updatedAt: number }>();
  const computing = new Set<string>();
  const metricsOf = (entry: GroupDelegatedThreadUsage) => {
    const cached = metricsById.get(entry.threadId);
    if (cached !== undefined) return cached;
    let rank = DELEGATED_STATUS_RANK[entry.status];
    let updatedAt = updatedAtMs(entry);
    if (!computing.has(entry.threadId)) {
      computing.add(entry.threadId);
      for (const child of childrenByParent.get(entry.threadId) ?? []) {
        const childMetrics = metricsOf(child);
        if (childMetrics.rank < rank) rank = childMetrics.rank;
        if (childMetrics.updatedAt > updatedAt) updatedAt = childMetrics.updatedAt;
      }
      computing.delete(entry.threadId);
    }
    const metrics = { rank, updatedAt };
    metricsById.set(entry.threadId, metrics);
    return metrics;
  };
  const compare = (left: GroupDelegatedThreadUsage, right: GroupDelegatedThreadUsage): number => {
    const leftMetrics = metricsOf(left);
    const rightMetrics = metricsOf(right);
    if (leftMetrics.rank !== rightMetrics.rank) return leftMetrics.rank - rightMetrics.rank;
    if (leftMetrics.updatedAt !== rightMetrics.updatedAt) {
      return rightMetrics.updatedAt - leftMetrics.updatedAt;
    }
    return left.depth - right.depth || String(left.threadId).localeCompare(String(right.threadId));
  };
  const ordered: GroupDelegatedThreadUsage[] = [];
  const visited = new Set<string>();
  const append = (entry: GroupDelegatedThreadUsage): void => {
    if (visited.has(entry.threadId)) return;
    visited.add(entry.threadId);
    ordered.push(entry);
    for (const child of [...(childrenByParent.get(entry.threadId) ?? [])].sort(compare)) {
      append(child);
    }
  };
  for (const root of [...roots].sort(compare)) append(root);
  for (const entry of threads) append(entry);
  return ordered;
}

function hasUnpricedActivity(snapshot: GroupMemberUsageSnapshot): boolean {
  if (snapshot.error !== undefined) return true;
  const usage = snapshot.usage;
  if (!usage) return false;
  return (
    (usage.totalTokens ?? 0) > 0 ||
    (usage.inputTokens ?? 0) > 0 ||
    (usage.outputTokens ?? 0) > 0 ||
    (usage.contextUsedTokens ?? 0) > 0
  );
}

export function summarizeGroupUsage(
  members: readonly GroupMember[],
  snapshotsByMemberId: ReadonlyMap<string, GroupMemberUsageSnapshot>,
): GroupUsageSummary {
  const activeMembers = members.filter((member) => member.status !== "removed");
  let costSum = 0;
  let pricedMemberCount = 0;
  let isCostLowerBound = false;
  let creditsSum = 0;
  let creditsMemberCount = 0;
  let delegatedCount = 0;
  let delegatedActiveCount = 0;
  let maxContextPercent: number | undefined;
  let highContextCount = 0;
  let delegatedMaxActiveContextPercent: number | undefined;
  let delegatedHighActiveContextCount = 0;
  const tokenTotals = emptyTokenTotals();
  const tokenByHarness = new Map<string, TokenTotals>();

  for (const member of activeMembers) {
    const snapshot = snapshotsByMemberId.get(member.memberId);
    if (!snapshot) continue;
    const usage = snapshot.usage;

    if (usage?.totalCostUsd !== undefined && Number.isFinite(usage.totalCostUsd)) {
      costSum += usage.totalCostUsd;
      pricedMemberCount += 1;
      if (usage.unpricedModels && usage.unpricedModels.length > 0) {
        isCostLowerBound = true;
      }
    } else if (hasUnpricedActivity(snapshot)) {
      isCostLowerBound = true;
    }

    if (usage?.totalCredits !== undefined && Number.isFinite(usage.totalCredits)) {
      creditsSum += usage.totalCredits;
      creditsMemberCount += 1;
    }

    const contextPct = resolveMemberContextPercent(usage);
    if (contextPct !== undefined) {
      if (maxContextPercent === undefined || contextPct > maxContextPercent) {
        maxContextPercent = contextPct;
      }
      if (contextPct >= GROUP_CONTEXT_WARN_PERCENT) {
        highContextCount += 1;
      }
    }

    const directTokens = resolveConsumedTokenUsage(usage, snapshot.error, member.harnessId);
    mergeTokenTotals(tokenTotals, directTokens);
    const directHarnessTotals = tokenByHarness.get(member.harnessId) ?? emptyTokenTotals();
    mergeTokenTotals(directHarnessTotals, directTokens);
    tokenByHarness.set(member.harnessId, directHarnessTotals);

    const delegated = snapshot.delegatedUsage;
    if (delegated !== undefined) {
      delegatedCount += delegated.totalCount;
      delegatedActiveCount += delegated.activeCount;
      mergeTokenTotals(tokenTotals, delegatedTokenTotals(delegated));
      for (const group of delegated.byHarness) {
        const groupTotals = tokenByHarness.get(group.harnessId) ?? emptyTokenTotals();
        mergeTokenTotals(groupTotals, {
          totalTokens: group.totalTokens ?? undefined,
          inputTokens: group.inputTokens,
          outputTokens: group.outputTokens,
          cachedInputTokens: group.cachedInputTokens,
          cacheHitInputTokens: group.cacheHitInputTokens,
          isTokenLowerBound: group.isTokenLowerBound,
        });
        tokenByHarness.set(group.harnessId, groupTotals);
      }
      if (delegated.maxActiveContextPercent !== null) {
        if (
          delegatedMaxActiveContextPercent === undefined ||
          delegated.maxActiveContextPercent > delegatedMaxActiveContextPercent
        ) {
          delegatedMaxActiveContextPercent = delegated.maxActiveContextPercent;
        }
      }
      delegatedHighActiveContextCount += delegated.highActiveContextCount;
    }
  }

  const byHarness: GroupHarnessTokenUsage[] = [...tokenByHarness.entries()]
    .map(([harnessId, totals]) => ({ harnessId, ...totals }))
    .sort((left, right) => {
      const tokenDelta = (right.totalTokens ?? -1) - (left.totalTokens ?? -1);
      if (tokenDelta !== 0) return tokenDelta;
      return left.harnessId.localeCompare(right.harnessId);
    });
  const maxActiveContextPercent =
    maxContextPercent === undefined
      ? delegatedMaxActiveContextPercent
      : delegatedMaxActiveContextPercent === undefined
        ? maxContextPercent
        : Math.max(maxContextPercent, delegatedMaxActiveContextPercent);

  return {
    ...tokenTotals,
    totalCostUsd: pricedMemberCount > 0 ? costSum : undefined,
    isCostLowerBound: pricedMemberCount > 0 ? isCostLowerBound : false,
    pricedMemberCount,
    activeMemberCount: activeMembers.length,
    delegatedCount,
    delegatedActiveCount,
    totalCredits: creditsMemberCount > 0 ? creditsSum : undefined,
    maxContextPercent,
    maxContextTone: resolveContextTone(maxContextPercent),
    highContextCount,
    byHarness,
    maxActiveContextPercent,
    maxActiveContextTone: resolveContextTone(maxActiveContextPercent),
    activeHighContextCount: highContextCount + delegatedHighActiveContextCount,
  };
}

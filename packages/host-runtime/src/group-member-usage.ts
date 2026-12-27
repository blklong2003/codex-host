import {
  groupsCompactMemberResultSchema,
  groupsInspectUsageResultSchema,
  type GroupDelegatedThreadUsage,
  type GroupDelegatedUsageSummary,
  type GroupMember,
  type GroupMemberUsageSnapshot,
  type GroupRoom,
  type GroupsCompactMemberParams,
  type GroupsCompactMemberResult,
  type GroupsInspectUsageResult,
  type HarnessId,
  type HostThreadId,
  type RemotePeerHostId,
  type ThreadUsageSnapshot,
} from "@codexhost/shared-contracts";
import { DelegationControlError } from "./delegation-types.js";

export interface InspectedGroupMemberUsage {
  readonly usage: ThreadUsageSnapshot | null;
  readonly compactSupported?: boolean | undefined;
  readonly running?: boolean | undefined;
  readonly error?: string | undefined;
}

export interface CompactGroupMemberOutcome {
  readonly accepted: boolean;
  readonly turnId?: string | undefined;
}

export interface GroupDelegationUsageRelation {
  readonly parentHostThreadId: HostThreadId;
  readonly childHostThreadId: HostThreadId;
  readonly targetHarnessId: HarnessId;
  readonly status: "creating" | "running" | "completed" | "failed" | "interrupted";
  readonly updatedAt?: string | undefined;
}

export interface GroupDelegatedThreadSummary {
  readonly title?: string | undefined;
  readonly archived?: boolean | undefined;
  readonly updatedAt?: string | undefined;
}

export interface GroupMemberUsageAccess {
  inspectUsage(member: GroupMember): Promise<InspectedGroupMemberUsage>;
  isBusy(threadId: HostThreadId, hostId?: RemotePeerHostId): boolean;
  compact(member: GroupMember): Promise<CompactGroupMemberOutcome>;
  /** Local delegation edges used to aggregate descendant subsessions into usage snapshots. */
  listDelegations?(): Promise<readonly GroupDelegationUsageRelation[]>;
  inspectDelegatedThreadUsage?(threadId: HostThreadId): Promise<InspectedGroupMemberUsage>;
  threadSummary?(threadId: HostThreadId): Promise<GroupDelegatedThreadSummary | null>;
  interactionPending?(threadId: HostThreadId): boolean;
}

export type GroupMemberUsageInspectionAccess = Pick<
  GroupMemberUsageAccess,
  "inspectUsage" | "isBusy"
> &
  Partial<
    Pick<
      GroupMemberUsageAccess,
      "listDelegations" | "inspectDelegatedThreadUsage" | "threadSummary" | "interactionPending"
    >
  >;

const DELEGATED_INSPECT_CONCURRENCY = 8;
const MAX_DELEGATED_DETAILS_PER_MEMBER = 50;
const MAX_FINISHED_DETAILS_PER_HARNESS = 10;
const MAX_DELEGATED_DEPTH = 6;
const CONTEXT_WARN_PERCENT = 75;

const STATUS_SORT_RANK: Record<GroupDelegatedThreadUsage["status"], number> = {
  needsYou: 0,
  running: 1,
  failed: 2,
  completed: 3,
};

function errorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error);
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

function consumedTokensOf(usage: ThreadUsageSnapshot | null | undefined): number | undefined {
  if (!usage) return undefined;
  if (typeof usage.totalTokens === "number" && Number.isFinite(usage.totalTokens)) {
    return Math.max(0, usage.totalTokens);
  }
  if (usage.inputTokens === undefined && usage.outputTokens === undefined) return undefined;
  const total = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  return Number.isFinite(total) ? Math.max(0, total) : undefined;
}

function normalizeTokenUsage(
  harnessId: string,
  usage: ThreadUsageSnapshot | null | undefined,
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

interface TokenTotals {
  totalTokens: number | undefined;
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  cachedInputTokens: number | undefined;
  cacheHitInputTokens: number | undefined;
  isTokenLowerBound: boolean;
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

function addTokenTotals(
  target: TokenTotals,
  source: {
    readonly totalTokens?: number | null | undefined;
    readonly inputTokens?: number | undefined;
    readonly outputTokens?: number | undefined;
    readonly cachedInputTokens?: number | undefined;
    readonly cacheHitInputTokens?: number | undefined;
    readonly isTokenLowerBound?: boolean | undefined;
  },
): void {
  if (typeof source.totalTokens === "number") {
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
  if (source.isTokenLowerBound === true) target.isTokenLowerBound = true;
}

function tokenTotalsOfUsage(
  usage: ThreadUsageSnapshot | null | undefined,
  error: string | undefined,
  harnessId: string,
): TokenTotals {
  const normalizedUsage = normalizeTokenUsage(harnessId, usage);
  const totalTokens = consumedTokensOf(normalizedUsage);
  return {
    totalTokens,
    inputTokens: normalizedUsage?.inputTokens,
    outputTokens: normalizedUsage?.outputTokens,
    cachedInputTokens: normalizedUsage?.cachedInputTokens,
    cacheHitInputTokens:
      normalizedUsage?.cachedInputTokens !== undefined ? normalizedUsage.inputTokens : undefined,
    isTokenLowerBound:
      totalTokens === undefined &&
      ((normalizedUsage?.contextUsedTokens ?? 0) > 0 || error !== undefined),
  };
}

function tokenSummaryFields(totals: TokenTotals) {
  return {
    totalTokens: totals.totalTokens ?? null,
    ...(totals.inputTokens !== undefined ? { inputTokens: totals.inputTokens } : {}),
    ...(totals.outputTokens !== undefined ? { outputTokens: totals.outputTokens } : {}),
    ...(totals.cachedInputTokens !== undefined
      ? { cachedInputTokens: totals.cachedInputTokens }
      : {}),
    ...(totals.cacheHitInputTokens !== undefined
      ? { cacheHitInputTokens: totals.cacheHitInputTokens }
      : {}),
    isTokenLowerBound: totals.isTokenLowerBound,
  };
}

function contextPercentOf(usage: ThreadUsageSnapshot | null | undefined): number | undefined {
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

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        results[index] = await run(items[index]!);
      }
    }),
  );
  return results;
}

interface DelegatedCandidate {
  readonly memberId: string;
  readonly relation: GroupDelegationUsageRelation;
  readonly depth: number;
}

async function collectDelegatedCandidates(
  room: GroupRoom,
  targets: readonly GroupMember[],
  access: GroupMemberUsageInspectionAccess,
): Promise<Map<string, DelegatedCandidate[]>> {
  const byMember = new Map<string, DelegatedCandidate[]>();
  if (!access.listDelegations || access.inspectDelegatedThreadUsage === undefined) return byMember;
  let relations: readonly GroupDelegationUsageRelation[];
  try {
    relations = await access.listDelegations();
  } catch {
    return byMember;
  }
  const childrenByParent = new Map<string, GroupDelegationUsageRelation[]>();
  for (const relation of relations) {
    const siblings = childrenByParent.get(relation.parentHostThreadId) ?? [];
    siblings.push(relation);
    childrenByParent.set(relation.parentHostThreadId, siblings);
  }
  // Direct group members always own their own cost; never count them as a delegated branch.
  const claimed = new Set<string>();
  for (const member of room.members) {
    if (member.status === "removed") continue;
    claimed.add(member.threadId);
    for (const former of member.formerThreadIds ?? []) claimed.add(former);
  }
  for (const member of targets) {
    if (member.hostId !== undefined) continue;
    const roots = [member.threadId, ...(member.formerThreadIds ?? [])];
    const seen = new Set<string>(roots);
    const queue: Array<{ readonly threadId: string; readonly depth: number }> = roots.map(
      (threadId) => ({ threadId, depth: 0 }),
    );
    const candidates: DelegatedCandidate[] = [];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const relation of childrenByParent.get(current.threadId) ?? []) {
        const child = relation.childHostThreadId;
        const depth = current.depth + 1;
        if (claimed.has(child) || seen.has(child) || depth > MAX_DELEGATED_DEPTH) continue;
        claimed.add(child);
        seen.add(child);
        candidates.push({ memberId: member.memberId, relation, depth });
        queue.push({ threadId: child, depth });
      }
    }
    if (candidates.length > 0) byMember.set(member.memberId, candidates);
  }
  return byMember;
}

interface DelegatedDetail {
  readonly threadId: HostThreadId;
  readonly parentThreadId: HostThreadId;
  readonly depth: number;
  readonly title?: string | undefined;
  readonly harnessId: HarnessId;
  readonly status: GroupDelegatedThreadUsage["status"];
  readonly archived?: boolean | undefined;
  readonly updatedAt?: string | undefined;
  readonly usage: ThreadUsageSnapshot | null;
  readonly error?: string | undefined;
  readonly sortKey: number;
  readonly active: boolean;
  readonly contextPercent: number | undefined;
}

function orderDelegatedDetails(all: readonly DelegatedDetail[]): DelegatedDetail[] {
  if (all.length <= 1) return [...all];
  const byId = new Map(all.map((item) => [item.threadId, item]));
  const roots: DelegatedDetail[] = [];
  const childrenByParent = new Map<string, DelegatedDetail[]>();
  for (const item of all) {
    if (item.parentThreadId !== item.threadId && byId.has(item.parentThreadId)) {
      const siblings = childrenByParent.get(item.parentThreadId) ?? [];
      siblings.push(item);
      childrenByParent.set(item.parentThreadId, siblings);
    } else {
      roots.push(item);
    }
  }
  const metricsById = new Map<string, { rank: number; updatedAt: number }>();
  const computing = new Set<string>();
  const metricsOf = (item: DelegatedDetail) => {
    const cached = metricsById.get(item.threadId);
    if (cached !== undefined) return cached;
    let rank = STATUS_SORT_RANK[item.status];
    let updatedAt = item.sortKey;
    if (!computing.has(item.threadId)) {
      computing.add(item.threadId);
      for (const child of childrenByParent.get(item.threadId) ?? []) {
        const childMetrics = metricsOf(child);
        if (childMetrics.rank < rank) rank = childMetrics.rank;
        if (childMetrics.updatedAt > updatedAt) updatedAt = childMetrics.updatedAt;
      }
      computing.delete(item.threadId);
    }
    const metrics = { rank, updatedAt };
    metricsById.set(item.threadId, metrics);
    return metrics;
  };
  const compare = (left: DelegatedDetail, right: DelegatedDetail): number => {
    const leftMetrics = metricsOf(left);
    const rightMetrics = metricsOf(right);
    if (leftMetrics.rank !== rightMetrics.rank) return leftMetrics.rank - rightMetrics.rank;
    if (leftMetrics.updatedAt !== rightMetrics.updatedAt) {
      return rightMetrics.updatedAt - leftMetrics.updatedAt;
    }
    return left.depth - right.depth || String(left.threadId).localeCompare(String(right.threadId));
  };
  const ordered: DelegatedDetail[] = [];
  const visited = new Set<string>();
  const append = (node: DelegatedDetail): void => {
    if (visited.has(node.threadId)) return;
    visited.add(node.threadId);
    ordered.push(node);
    for (const child of [...(childrenByParent.get(node.threadId) ?? [])].sort(compare))
      append(child);
  };
  for (const root of [...roots].sort(compare)) append(root);
  for (const item of all) append(item);
  return ordered;
}

async function buildDelegatedSnapshots(
  targets: readonly GroupMember[],
  candidatesByMember: Map<string, DelegatedCandidate[]>,
  access: GroupMemberUsageInspectionAccess,
): Promise<
  Map<string, { threads: GroupDelegatedThreadUsage[]; usage: GroupDelegatedUsageSummary }>
> {
  const result = new Map<
    string,
    { threads: GroupDelegatedThreadUsage[]; usage: GroupDelegatedUsageSummary }
  >();
  if (!access.inspectDelegatedThreadUsage) return result;
  const inspect = access.inspectDelegatedThreadUsage;
  const flat = [...candidatesByMember.values()].flat();
  const inspections = await mapWithConcurrency(
    flat,
    DELEGATED_INSPECT_CONCURRENCY,
    async (item) => {
      const threadId = item.relation.childHostThreadId;
      const [inspected, summary] = await Promise.all([
        inspect(threadId).catch((error: unknown) => ({
          usage: null,
          running: false,
          error: errorMessage(error, "Unable to inspect delegated usage"),
        })),
        access.threadSummary?.(threadId).catch(() => null) ?? Promise.resolve(null),
      ]);
      return { item, inspected, summary };
    },
  );
  const detailsByMember = new Map<string, DelegatedDetail[]>();
  for (const { item, inspected, summary } of inspections) {
    const threadId = item.relation.childHostThreadId;
    const needsYou = access.interactionPending?.(threadId) === true;
    const liveRunning = inspected.running === true || access.isBusy(threadId);
    const failed = item.relation.status === "failed" || item.relation.status === "interrupted";
    const status: GroupDelegatedThreadUsage["status"] = needsYou
      ? "needsYou"
      : liveRunning
        ? "running"
        : failed
          ? "failed"
          : item.relation.status === "running" || item.relation.status === "creating"
            ? "running"
            : "completed";
    const updatedAt = summary?.updatedAt ?? item.relation.updatedAt;
    const updatedMs = updatedAt !== undefined ? Date.parse(updatedAt) : Number.NaN;
    const sortKey = Number.isFinite(updatedMs) ? updatedMs : 0;
    const title = summary?.title;
    const archived = summary?.archived;
    const normalizedUsage =
      normalizeTokenUsage(item.relation.targetHarnessId, inspected.usage) ?? null;
    const contextPercent = contextPercentOf(normalizedUsage);
    const detail: DelegatedDetail = {
      threadId,
      parentThreadId: item.relation.parentHostThreadId,
      depth: item.depth,
      ...(title !== undefined && title.trim().length > 0 ? { title } : {}),
      harnessId: item.relation.targetHarnessId,
      status,
      ...(archived !== undefined ? { archived } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      usage: normalizedUsage,
      ...(inspected.error !== undefined ? { error: inspected.error } : {}),
      sortKey,
      active: status === "needsYou" || status === "running",
      contextPercent,
    };
    const list = detailsByMember.get(item.memberId) ?? [];
    list.push(detail);
    detailsByMember.set(item.memberId, list);
  }
  for (const member of targets) {
    const all = detailsByMember.get(member.memberId);
    if (!all || all.length === 0) continue;
    const summaryTokens = emptyTokenTotals();
    const groups = new Map<
      HarnessId,
      {
        readonly tokens: TokenTotals;
        totalCount: number;
        activeCount: number;
        maxActiveContextPercent: number | undefined;
        highActiveContextCount: number;
      }
    >();
    let activeCount = 0;
    let maxActiveContextPercent: number | undefined;
    let highActiveContextCount = 0;
    for (const row of all) {
      const rowTokens = tokenTotalsOfUsage(row.usage, row.error, row.harnessId);
      addTokenTotals(summaryTokens, rowTokens);
      let group = groups.get(row.harnessId);
      if (group === undefined) {
        group = {
          tokens: emptyTokenTotals(),
          totalCount: 0,
          activeCount: 0,
          maxActiveContextPercent: undefined,
          highActiveContextCount: 0,
        };
        groups.set(row.harnessId, group);
      }
      group.totalCount += 1;
      addTokenTotals(group.tokens, rowTokens);
      if (row.active) {
        activeCount += 1;
        group.activeCount += 1;
        if (row.contextPercent !== undefined) {
          if (maxActiveContextPercent === undefined || row.contextPercent > maxActiveContextPercent)
            maxActiveContextPercent = row.contextPercent;
          if (row.contextPercent >= CONTEXT_WARN_PERCENT) {
            highActiveContextCount += 1;
            group.highActiveContextCount += 1;
          }
          if (
            group.maxActiveContextPercent === undefined ||
            row.contextPercent > group.maxActiveContextPercent
          )
            group.maxActiveContextPercent = row.contextPercent;
        }
      }
    }

    const activeRows = all.filter((row) => row.active);
    const finishedByHarness = new Map<HarnessId, DelegatedDetail[]>();
    for (const row of all) {
      if (row.active) continue;
      const finished = finishedByHarness.get(row.harnessId) ?? [];
      finished.push(row);
      finishedByHarness.set(row.harnessId, finished);
    }
    const finishedCandidates: DelegatedDetail[] = [];
    for (const finished of finishedByHarness.values()) {
      finished.sort(
        (left, right) =>
          right.sortKey - left.sortKey ||
          String(left.threadId).localeCompare(String(right.threadId)),
      );
      finishedCandidates.push(...finished.slice(0, MAX_FINISHED_DETAILS_PER_HARNESS));
    }
    finishedCandidates.sort(
      (left, right) =>
        right.sortKey - left.sortKey || String(left.threadId).localeCompare(String(right.threadId)),
    );
    const historyBudget = Math.max(0, MAX_DELEGATED_DETAILS_PER_MEMBER - activeRows.length);
    const keptIds = new Set<string>([
      ...activeRows.map((row) => row.threadId),
      ...finishedCandidates.slice(0, historyBudget).map((row) => row.threadId),
    ]);
    const threads: GroupDelegatedThreadUsage[] = orderDelegatedDetails(
      all.filter((row) => keptIds.has(row.threadId)),
    ).map(
      ({ sortKey: _sortKey, active: _active, contextPercent: _contextPercent, ...entry }) => entry,
    );
    const detailCounts = new Map<HarnessId, number>();
    for (const thread of threads) {
      detailCounts.set(thread.harnessId, (detailCounts.get(thread.harnessId) ?? 0) + 1);
    }
    const byHarness = [...groups.entries()]
      .map(([harnessId, group]) => ({
        harnessId,
        totalCount: group.totalCount,
        activeCount: group.activeCount,
        detailCount: detailCounts.get(harnessId) ?? 0,
        ...tokenSummaryFields(group.tokens),
        maxActiveContextPercent: group.maxActiveContextPercent ?? null,
        highActiveContextCount: group.highActiveContextCount,
      }))
      .sort((left, right) => {
        const activeDelta = Number(right.activeCount > 0) - Number(left.activeCount > 0);
        if (activeDelta !== 0) return activeDelta;
        const tokenDelta = (right.totalTokens ?? -1) - (left.totalTokens ?? -1);
        if (tokenDelta !== 0) return tokenDelta;
        const countDelta = right.totalCount - left.totalCount;
        if (countDelta !== 0) return countDelta;
        return String(left.harnessId).localeCompare(String(right.harnessId));
      });
    result.set(member.memberId, {
      threads,
      usage: {
        totalCount: all.length,
        activeCount,
        detailCount: threads.length,
        ...tokenSummaryFields(summaryTokens),
        maxActiveContextPercent: maxActiveContextPercent ?? null,
        highActiveContextCount,
        byHarness,
      },
    });
  }
  return result;
}

export async function inspectGroupMembersUsage(
  room: GroupRoom,
  access: GroupMemberUsageInspectionAccess,
  memberId?: string,
): Promise<GroupsInspectUsageResult> {
  const activeMembers = room.members.filter((member) => member.status !== "removed");
  const targets =
    memberId !== undefined
      ? activeMembers.filter((member) => member.memberId === memberId)
      : activeMembers;
  if (memberId !== undefined && targets.length === 0) {
    throw new DelegationControlError("THREAD_NOT_FOUND", "Group member not found");
  }

  const [members, delegatedByMember] = await Promise.all([
    Promise.all(
      targets.map(async (member): Promise<GroupMemberUsageSnapshot> => {
        try {
          const inspected = await access.inspectUsage(member);
          const running =
            inspected.running === true || access.isBusy(member.threadId, member.hostId);
          return {
            memberId: member.memberId,
            threadId: member.threadId,
            ...(member.hostId !== undefined ? { hostId: member.hostId } : {}),
            harnessId: member.harnessId,
            usage: normalizeTokenUsage(member.harnessId, inspected.usage) ?? null,
            ...(inspected.compactSupported !== undefined
              ? { compactSupported: inspected.compactSupported }
              : {}),
            running,
            ...(inspected.error !== undefined ? { error: inspected.error } : {}),
          };
        } catch (error) {
          return {
            memberId: member.memberId,
            threadId: member.threadId,
            ...(member.hostId !== undefined ? { hostId: member.hostId } : {}),
            harnessId: member.harnessId,
            usage: null,
            running: access.isBusy(member.threadId, member.hostId),
            error: errorMessage(error, "Unable to inspect member usage"),
          };
        }
      }),
    ),
    collectDelegatedCandidates(room, targets, access).then((candidates) =>
      buildDelegatedSnapshots(targets, candidates, access),
    ),
  ]);

  return groupsInspectUsageResultSchema.parse({
    roomId: room.roomId,
    members: members.map((snapshot) => {
      const delegated = delegatedByMember.get(snapshot.memberId);
      return delegated
        ? {
            ...snapshot,
            ...(delegated.threads.length > 0 ? { delegatedThreads: delegated.threads } : {}),
            delegatedUsage: delegated.usage,
          }
        : snapshot;
    }),
  });
}

export async function compactGroupMember(
  room: GroupRoom,
  params: GroupsCompactMemberParams,
  access: Pick<GroupMemberUsageAccess, "isBusy" | "compact">,
): Promise<GroupsCompactMemberResult> {
  const member = room.members.find(
    (entry) => entry.memberId === params.memberId && entry.status !== "removed",
  );
  if (!member) {
    throw new DelegationControlError("THREAD_NOT_FOUND", "Group member not found");
  }
  if (access.isBusy(member.threadId, member.hostId)) {
    throw new DelegationControlError(
      "THREAD_BUSY",
      `Cannot compact "${member.displayName}" while it is running`,
    );
  }
  const outcome = await access.compact(member);
  return groupsCompactMemberResultSchema.parse({
    roomId: room.roomId,
    memberId: member.memberId,
    threadId: member.threadId,
    ...(member.hostId !== undefined ? { hostId: member.hostId } : {}),
    accepted: outcome.accepted,
    ...(outcome.turnId !== undefined ? { turnId: outcome.turnId } : {}),
  });
}

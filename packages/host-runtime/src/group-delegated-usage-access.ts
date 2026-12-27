import {
  threadUsageInspectionSchema,
  type HostThreadId,
  type ThreadUsageSnapshot,
} from "@codexhost/shared-contracts";
import type { ExternalThreadRepository } from "./external-thread-repository.js";
import type {
  GroupDelegatedThreadSummary,
  GroupDelegationUsageRelation,
  GroupMemberUsageAccess,
  InspectedGroupMemberUsage,
} from "./group-member-usage.js";

type UsageInspectReply = { result?: unknown; error?: { message?: unknown } };

/** Local delegation edges and read-only usage lookups for group member usage aggregation. */
export function createGroupDelegatedUsageAccess(options: {
  repository: Pick<ExternalThreadRepository, "listDelegations" | "findSummary">;
  isBusy(threadId: HostThreadId): boolean;
  inspectUsageReply(threadId: HostThreadId): Promise<UsageInspectReply>;
  interactionPending?: (threadId: HostThreadId) => boolean;
}): Pick<
  GroupMemberUsageAccess,
  "listDelegations" | "inspectDelegatedThreadUsage" | "threadSummary" | "interactionPending"
> {
  return {
    listDelegations: async (): Promise<readonly GroupDelegationUsageRelation[]> =>
      (await options.repository.listDelegations()).map((record) => ({
        parentHostThreadId: record.parentHostThreadId,
        childHostThreadId: record.childHostThreadId,
        targetHarnessId: record.targetHarnessId,
        status: record.status,
        ...(record.updatedAt !== undefined ? { updatedAt: record.updatedAt } : {}),
      })),
    inspectDelegatedThreadUsage: async (
      threadId: HostThreadId,
    ): Promise<InspectedGroupMemberUsage> => {
      const usageReply = await options.inspectUsageReply(threadId);
      const running = options.isBusy(threadId);
      if (usageReply.error !== undefined) {
        return {
          usage: null,
          running,
          error:
            typeof usageReply.error.message === "string" && usageReply.error.message.trim()
              ? usageReply.error.message
              : "Unable to inspect delegated usage",
        };
      }
      const parsedUsage = threadUsageInspectionSchema.parse(usageReply.result);
      const usage: ThreadUsageSnapshot | null = parsedUsage.usage;
      return { usage, running };
    },
    threadSummary: async (threadId: HostThreadId): Promise<GroupDelegatedThreadSummary | null> =>
      (await options.repository.findSummary(threadId)) ?? null,
    interactionPending: (threadId: HostThreadId) => options.interactionPending?.(threadId) === true,
  };
}

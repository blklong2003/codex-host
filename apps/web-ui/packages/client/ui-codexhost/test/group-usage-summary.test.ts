import { describe, expect, it } from "vitest";
import type {
  GroupDelegatedThreadUsage,
  GroupMember,
  GroupMemberUsageSnapshot,
} from "@codexhost/shared-contracts";
import {
  formatGroupTokenTotal,
  formatGroupTokens,
  formatGroupUsd,
  resolveCacheHitRatePercent,
  resolveConsumedTokenUsage,
  resolveContextTone,
  resolveMemberBranchTokens,
  resolveMemberContextPercent,
  sortDelegatedUsageThreads,
  summarizeGroupUsage,
} from "../src/client/groups/usage-summary.ts";

const CREATED_AT = "2026-12-13T00:00:00.000Z";

function makeMember(memberId: string, status: GroupMember["status"] = "active"): GroupMember {
  return {
    memberId,
    threadId: `thread-${memberId}`,
    handle: `m-${memberId.slice(-1)}`,
    displayName: `Member ${memberId.slice(-1)}`,
    harnessId: "codex",
    status,
    joinedAtSeq: 0,
    lastDeliveredSeq: 0,
    lastRosterVersion: 1,
    lastMemoryVersion: 0,
    createdAt: CREATED_AT,
  };
}

describe("group usage summary", () => {
  it("sums active member USD costs, skips removed members, and tracks peak context", () => {
    const members = [
      makeMember("22222222-2222-4222-8222-222222222221"),
      makeMember("22222222-2222-4222-8222-222222222222"),
      makeMember("22222222-2222-4222-8222-222222222223", "removed"),
    ];
    const snapshots = new Map<string, GroupMemberUsageSnapshot>([
      [
        members[0]!.memberId,
        {
          memberId: members[0]!.memberId,
          threadId: members[0]!.threadId,
          harnessId: "codex",
          usage: {
            contextUsedTokens: 100_000,
            contextWindowTokens: 200_000,
            totalCostUsd: 1.25,
          },
          compactSupported: true,
        },
      ],
      [
        members[1]!.memberId,
        {
          memberId: members[1]!.memberId,
          threadId: members[1]!.threadId,
          harnessId: "claude-code",
          usage: {
            contextUsedTokens: 184_000,
            contextWindowTokens: 200_000,
            totalCostUsd: 2.3,
          },
          compactSupported: true,
        },
      ],
      [
        members[2]!.memberId,
        {
          memberId: members[2]!.memberId,
          threadId: members[2]!.threadId,
          harnessId: "codex",
          usage: { totalCostUsd: 99 },
        },
      ],
    ]);

    const summary = summarizeGroupUsage(members, snapshots);
    expect(summary.totalCostUsd).toBeCloseTo(3.55, 6);
    expect(summary.isCostLowerBound).toBe(false);
    expect(summary.pricedMemberCount).toBe(2);
    expect(summary.activeMemberCount).toBe(2);
    expect(summary.maxContextPercent).toBeCloseTo(92, 6);
    expect(summary.maxContextTone).toBe("critical");
    expect(summary.highContextCount).toBe(1);
    expect(formatGroupUsd(summary.totalCostUsd!, summary.isCostLowerBound)).toBe("$3.55");
  });

  it("marks total cost as lower bound when a member has unpricedModels or failed/unpriced usage", () => {
    const members = [
      makeMember("22222222-2222-4222-8222-222222222221"),
      makeMember("22222222-2222-4222-8222-222222222222"),
    ];
    const snapshots = new Map<string, GroupMemberUsageSnapshot>([
      [
        members[0]!.memberId,
        {
          memberId: members[0]!.memberId,
          threadId: members[0]!.threadId,
          harnessId: "codex",
          usage: { totalCostUsd: 0.456 },
        },
      ],
      [
        members[1]!.memberId,
        {
          memberId: members[1]!.memberId,
          threadId: members[1]!.threadId,
          harnessId: "claude-code",
          usage: null,
          error: "Remote offline",
        },
      ],
    ]);

    const summary = summarizeGroupUsage(members, snapshots);
    expect(summary.totalCostUsd).toBeCloseTo(0.456, 6);
    expect(summary.isCostLowerBound).toBe(true);
    expect(formatGroupUsd(summary.totalCostUsd!, summary.isCostLowerBound)).toBe("≥$0.456");
  });

  it("omits USD total when no member is priced and keeps Credits separate", () => {
    const members = [makeMember("22222222-2222-4222-8222-222222222221")];
    const snapshots = new Map<string, GroupMemberUsageSnapshot>([
      [
        members[0]!.memberId,
        {
          memberId: members[0]!.memberId,
          threadId: members[0]!.threadId,
          harnessId: "copilot",
          usage: { totalCredits: 12.5, contextUsagePercent: 78 },
        },
      ],
    ]);

    const summary = summarizeGroupUsage(members, snapshots);
    expect(summary.totalCostUsd).toBeUndefined();
    expect(summary.totalCredits).toBe(12.5);
    expect(summary.maxContextTone).toBe("warn");
  });

  it("formats tokens and resolves context percent and tones cleanly", () => {
    expect(formatGroupTokens(850)).toBe("850");
    expect(formatGroupTokens(136_400)).toBe("136.4K");
    expect(formatGroupTokens(1_250_000)).toBe("1.3M");
    expect(
      resolveMemberContextPercent({ contextUsedTokens: 150_000, contextWindowTokens: 200_000 }),
    ).toBe(75);
    expect(resolveContextTone(74.9)).toBe("normal");
    expect(resolveContextTone(75)).toBe("warn");
    expect(resolveContextTone(90)).toBe("critical");
  });

  it("derives consumed tokens only from totals or input plus output and marks lower bounds precisely", () => {
    expect(
      resolveConsumedTokenUsage({
        totalTokens: 500,
        inputTokens: 900,
        outputTokens: 100,
      }),
    ).toMatchObject({ totalTokens: 500, isTokenLowerBound: false });
    expect(
      resolveConsumedTokenUsage({
        inputTokens: 120,
        outputTokens: 30,
        contextUsedTokens: 9_000,
        contextWindowTokens: 10_000,
      }),
    ).toMatchObject({ totalTokens: 150, isTokenLowerBound: false });
    expect(
      resolveConsumedTokenUsage({ contextUsedTokens: 4_000, contextWindowTokens: 10_000 }),
    ).toMatchObject({ totalTokens: undefined, isTokenLowerBound: true });
    expect(resolveConsumedTokenUsage({ totalTokens: 75 }, "Partial usage warning")).toMatchObject({
      totalTokens: 75,
      isTokenLowerBound: false,
    });
    expect(resolveConsumedTokenUsage(null, "Inspection failed")).toMatchObject({
      totalTokens: undefined,
      isTokenLowerBound: true,
    });
    expect(formatGroupTokenTotal(1_250_000, true)).toBe("≥1.3M");
    expect(formatGroupTokenTotal(undefined, true)).toBe("—");
  });

  it("normalizes split DeepSeek cache buckets without double-counting inclusive harnesses", () => {
    const split = {
      inputTokens: 100,
      cachedInputTokens: 80,
      cacheWriteInputTokens: 20,
      outputTokens: 10,
    };
    expect(resolveConsumedTokenUsage(split, undefined, "deepseek-harness")).toMatchObject({
      inputTokens: 200,
      totalTokens: 210,
      cachedInputTokens: 80,
      cacheHitInputTokens: 200,
    });
    expect(resolveConsumedTokenUsage(split, undefined, "codex")).toMatchObject({
      inputTokens: 100,
      totalTokens: 110,
      cachedInputTokens: 80,
      cacheHitInputTokens: 100,
    });
    expect(
      resolveConsumedTokenUsage(
        {
          inputTokens: 1_000,
          cachedInputTokens: 400,
          cacheWriteInputTokens: 50,
          outputTokens: 50,
        },
        undefined,
        "antigravity",
      ),
    ).toMatchObject({ inputTokens: 1_000, totalTokens: 1_050, cacheHitInputTokens: 1_000 });
    expect(
      resolveConsumedTokenUsage(
        { inputTokens: 100, cachedInputTokens: 120, outputTokens: 5 },
        undefined,
        "claude-code",
      ),
    ).toMatchObject({ inputTokens: 220, totalTokens: 225, cacheHitInputTokens: 220 });
    expect(
      resolveConsumedTokenUsage(
        { totalTokens: 50, inputTokens: 10, cachedInputTokens: 90 },
        undefined,
        "deepseek-harness",
      ),
    ).toMatchObject({ inputTokens: 10, totalTokens: 50, cacheHitInputTokens: 10 });
  });

  it("computes cache hit rate only over inputs that report cached tokens", () => {
    expect(resolveCacheHitRatePercent(undefined, 100)).toBeUndefined();
    expect(resolveCacheHitRatePercent(50, undefined)).toBeUndefined();
    expect(resolveCacheHitRatePercent(50, 0)).toBeUndefined();
    expect(resolveCacheHitRatePercent(50, 100)).toBe(50);
    expect(resolveCacheHitRatePercent(120, 100)).toBe(100);
    expect(resolveCacheHitRatePercent(-1, 100)).toBe(0);

    const members = [
      { ...makeMember("22222222-2222-4222-8222-222222222323"), harnessId: "deepseek-harness" },
      { ...makeMember("22222222-2222-4222-8222-222222222324"), harnessId: "codex" },
      { ...makeMember("22222222-2222-4222-8222-222222222325"), harnessId: "antigravity" },
    ];
    const snapshots = new Map<string, GroupMemberUsageSnapshot>([
      [
        members[0]!.memberId,
        {
          memberId: members[0]!.memberId,
          threadId: members[0]!.threadId,
          harnessId: "deepseek-harness",
          usage: {
            inputTokens: 100,
            cachedInputTokens: 80,
            cacheWriteInputTokens: 20,
            outputTokens: 10,
          },
        },
      ],
      [
        members[1]!.memberId,
        {
          memberId: members[1]!.memberId,
          threadId: members[1]!.threadId,
          harnessId: "codex",
          usage: {
            totalTokens: 1_100,
            inputTokens: 1_000,
            cachedInputTokens: 800,
            outputTokens: 100,
          },
        },
      ],
      [
        members[2]!.memberId,
        {
          memberId: members[2]!.memberId,
          threadId: members[2]!.threadId,
          harnessId: "antigravity",
          usage: { totalTokens: 550, inputTokens: 500, outputTokens: 50 },
        },
      ],
    ]);
    const summary = summarizeGroupUsage(members, snapshots);
    expect(summary).toMatchObject({
      totalTokens: 1_860,
      inputTokens: 1_700,
      outputTokens: 160,
      cachedInputTokens: 880,
      cacheHitInputTokens: 1_200,
    });
    expect(
      resolveCacheHitRatePercent(summary.cachedInputTokens, summary.cacheHitInputTokens),
    ).toBeCloseTo(73.33, 2);
    expect(
      summary.byHarness.find((entry) => entry.harnessId === "deepseek-harness")
        ?.cacheHitInputTokens,
    ).toBe(200);
    expect(
      summary.byHarness.find((entry) => entry.harnessId === "codex")?.cacheHitInputTokens,
    ).toBe(1_000);
    expect(
      summary.byHarness.find((entry) => entry.harnessId === "antigravity")?.cacheHitInputTokens,
    ).toBeUndefined();
  });

  it("aggregates direct and delegated tokens by harness while keeping mobile context fields direct-only", () => {
    const members = [
      { ...makeMember("22222222-2222-4222-8222-222222222221"), harnessId: "codex" },
      { ...makeMember("22222222-2222-4222-8222-222222222222"), harnessId: "claude-code" },
    ];
    const snapshots = new Map<string, GroupMemberUsageSnapshot>([
      [
        members[0]!.memberId,
        {
          memberId: members[0]!.memberId,
          threadId: members[0]!.threadId,
          harnessId: "codex",
          usage: {
            totalTokens: 100,
            inputTokens: 80,
            outputTokens: 20,
            cachedInputTokens: 30,
            contextUsedTokens: 40,
            contextWindowTokens: 100,
          },
          delegatedUsage: {
            totalCount: 2,
            activeCount: 1,
            detailCount: 2,
            totalTokens: 200,
            inputTokens: 150,
            outputTokens: 50,
            cachedInputTokens: 10,
            isTokenLowerBound: false,
            maxActiveContextPercent: 78,
            highActiveContextCount: 1,
            byHarness: [
              {
                harnessId: "deepseek-harness",
                totalCount: 2,
                activeCount: 1,
                detailCount: 2,
                totalTokens: 200,
                inputTokens: 150,
                outputTokens: 50,
                cachedInputTokens: 10,
                isTokenLowerBound: false,
                maxActiveContextPercent: 78,
                highActiveContextCount: 1,
              },
            ],
          },
        },
      ],
      [
        members[1]!.memberId,
        {
          memberId: members[1]!.memberId,
          threadId: members[1]!.threadId,
          harnessId: "claude-code",
          usage: {
            totalTokens: 300,
            inputTokens: 200,
            outputTokens: 100,
            cachedInputTokens: 20,
          },
        },
      ],
    ]);

    const summary = summarizeGroupUsage(members, snapshots);
    expect(summary.totalTokens).toBe(600);
    expect(summary.inputTokens).toBe(430);
    expect(summary.outputTokens).toBe(170);
    expect(summary.cachedInputTokens).toBe(60);
    expect(summary.byHarness.map(({ harnessId, totalTokens }) => [harnessId, totalTokens])).toEqual(
      [
        ["claude-code", 300],
        ["deepseek-harness", 200],
        ["codex", 100],
      ],
    );
    expect(summary.delegatedCount).toBe(2);
    expect(summary.delegatedActiveCount).toBe(1);
    // Existing mobile-facing fields stay direct-only.
    expect(summary.maxContextPercent).toBe(40);
    expect(summary.highContextCount).toBe(0);
    // Desktop-facing fields include active delegated sessions.
    expect(summary.maxActiveContextPercent).toBe(78);
    expect(summary.maxActiveContextTone).toBe("warn");
    expect(summary.activeHighContextCount).toBe(1);
  });

  it("merges member branch tokens and preserves direct/delegated splits", () => {
    const snapshot: GroupMemberUsageSnapshot = {
      memberId: "22222222-2222-4222-8222-222222222221",
      threadId: "thread-member",
      harnessId: "codex" as GroupMemberUsageSnapshot["harnessId"],
      usage: { totalTokens: 100, inputTokens: 80, outputTokens: 20 },
      delegatedUsage: {
        totalCount: 1,
        activeCount: 0,
        detailCount: 1,
        totalTokens: 200,
        inputTokens: 150,
        outputTokens: 50,
        isTokenLowerBound: true,
        maxActiveContextPercent: null,
        highActiveContextCount: 0,
        byHarness: [],
      },
    };
    expect(resolveMemberBranchTokens(snapshot)).toMatchObject({
      totalTokens: 300,
      directTotalTokens: 100,
      delegatedTotalTokens: 200,
      inputTokens: 230,
      outputTokens: 70,
      isTokenLowerBound: true,
    });
  });

  it("orders nested delegated threads parent-before-child by subtree status and recency", () => {
    const harnessId = "deepseek-harness" as GroupDelegatedThreadUsage["harnessId"];
    const threads: GroupDelegatedThreadUsage[] = [
      {
        threadId: "branch-a",
        parentThreadId: "member-thread",
        depth: 1,
        harnessId,
        status: "completed",
        updatedAt: "2026-12-27T01:00:00.000Z",
        usage: null,
      },
      {
        threadId: "branch-a-child",
        parentThreadId: "branch-a",
        depth: 2,
        harnessId,
        status: "completed",
        updatedAt: "2026-12-27T04:00:00.000Z",
        usage: null,
      },
      {
        threadId: "branch-b",
        parentThreadId: "member-thread",
        depth: 1,
        harnessId,
        status: "completed",
        updatedAt: "2026-12-27T02:00:00.000Z",
        usage: null,
      },
      {
        threadId: "branch-b-child",
        parentThreadId: "branch-b",
        depth: 2,
        harnessId,
        status: "running",
        updatedAt: "2026-12-27T03:00:00.000Z",
        usage: null,
      },
      {
        threadId: "branch-c",
        parentThreadId: "member-thread",
        depth: 1,
        harnessId,
        status: "failed",
        updatedAt: "2026-12-27T00:30:00.000Z",
        usage: null,
      },
    ];
    expect(sortDelegatedUsageThreads(threads).map((entry) => entry.threadId)).toEqual([
      "branch-b",
      "branch-b-child",
      "branch-c",
      "branch-a",
      "branch-a-child",
    ]);
  });
});

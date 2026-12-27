import { describe, expect, it, vi } from "vitest";
import { groupRoomSchema, jsonValueSchema, type GroupRoom } from "@codexhost/shared-contracts";
import { DelegationControlError } from "../src/delegation-types.js";
import {
  compactGroupMember,
  inspectGroupMembersUsage,
  type GroupMemberUsageAccess,
} from "../src/group-member-usage.js";

const ROOM_ID = "11111111-1111-4111-8111-111111111111";
const MEMBER_CODEX_ID = "22222222-2222-4222-8222-222222222221";
const MEMBER_REMOTE_ID = "22222222-2222-4222-8222-222222222222";
const MEMBER_REMOVED_ID = "22222222-2222-4222-8222-222222222223";
const CREATED_AT = "2026-12-13T00:00:00.000Z";

function makeRoom(): GroupRoom {
  return groupRoomSchema.parse({
    roomId: ROOM_ID,
    title: "Usage Test Room",
    defaultCwd: "/repo/main",
    unmentionedPolicy: "none",
    allowAgentMentions: true,
    maxAgentHops: 10,
    lastSeq: 5,
    rosterVersion: 1,
    memoryVersion: 0,
    humanEpoch: 1,
    relayPaused: false,
    pinned: false,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    members: [
      {
        memberId: MEMBER_CODEX_ID,
        threadId: "thread-codex-1",
        handle: "lead",
        displayName: "Lead",
        harnessId: "codex",
        status: "active",
        joinedAtSeq: 0,
        lastDeliveredSeq: 5,
        lastRosterVersion: 1,
        createdAt: CREATED_AT,
      },
      {
        memberId: MEMBER_REMOTE_ID,
        threadId: "thread-remote-1",
        hostId: "remote-peer:peer-b",
        handle: "remote",
        displayName: "Remote",
        harnessId: "claude-code",
        status: "active",
        joinedAtSeq: 0,
        lastDeliveredSeq: 5,
        lastRosterVersion: 1,
        createdAt: CREATED_AT,
      },
      {
        memberId: MEMBER_REMOVED_ID,
        threadId: "thread-removed",
        handle: "old",
        displayName: "Old",
        harnessId: "codex",
        status: "removed",
        joinedAtSeq: 0,
        lastDeliveredSeq: 0,
        lastRosterVersion: 1,
        createdAt: CREATED_AT,
      },
    ],
  });
}

describe("group-member-usage", () => {
  it("inspects active members in parallel, skips removed members, and isolates per-member failures", async () => {
    const room = makeRoom();
    const access: Pick<GroupMemberUsageAccess, "inspectUsage" | "isBusy"> = {
      inspectUsage: vi.fn(async (member) => {
        if (member.memberId === MEMBER_REMOTE_ID) {
          throw new Error("Remote peer offline");
        }
        return {
          usage: {
            contextUsedTokens: 150_000,
            contextWindowTokens: 200_000,
            totalCostUsd: 1.45,
          },
          compactSupported: true,
          running: false,
        };
      }),
      isBusy: vi.fn((threadId) => threadId === "thread-remote-1"),
    };

    const result = await inspectGroupMembersUsage(room, access);
    expect(result.roomId).toBe(ROOM_ID);
    expect(result.members).toHaveLength(2);
    expect(result.members[0]).toMatchObject({
      memberId: MEMBER_CODEX_ID,
      threadId: "thread-codex-1",
      harnessId: "codex",
      compactSupported: true,
      running: false,
      usage: {
        contextUsedTokens: 150_000,
        contextWindowTokens: 200_000,
        totalCostUsd: 1.45,
      },
    });
    expect(result.members[1]).toMatchObject({
      memberId: MEMBER_REMOTE_ID,
      threadId: "thread-remote-1",
      hostId: "remote-peer:peer-b",
      harnessId: "claude-code",
      usage: null,
      running: true,
      error: "Remote peer offline",
    });
  });

  it("rejects inspecting a removed or unknown memberId", async () => {
    const room = makeRoom();
    const access: Pick<GroupMemberUsageAccess, "inspectUsage" | "isBusy"> = {
      inspectUsage: vi.fn(),
      isBusy: () => false,
    };

    await expect(inspectGroupMembersUsage(room, access, MEMBER_REMOVED_ID)).rejects.toMatchObject({
      code: "THREAD_NOT_FOUND",
    });
  });

  it("aggregates recursive delegated sub-sessions from former roots without double-counting direct members", async () => {
    const room = makeRoom();
    room.members[0]!.formerThreadIds = ["thread-lead-old"];
    const delegatedUsage = vi.fn(async (threadId: string) => {
      if (threadId === "dsh-a") {
        return {
          usage: {
            contextUsedTokens: 47_000,
            contextWindowTokens: 100_000,
            totalTokens: 1_000,
            inputTokens: 600,
            outputTokens: 400,
            cachedInputTokens: 300,
          },
          running: true,
        };
      }
      return {
        usage: {
          contextUsagePercent: 92,
          totalTokens: 2_500,
          inputTokens: 1_500,
          outputTokens: 1_000,
          cachedInputTokens: 800,
        },
        running: false,
      };
    });
    const access: GroupMemberUsageAccess = {
      inspectUsage: vi.fn(async () => ({
        usage: { totalCostUsd: 2 },
        compactSupported: true,
      })),
      isBusy: (threadId) => threadId === "thread-remote-1",
      compact: vi.fn(),
      listDelegations: async () => [
        {
          parentHostThreadId: "thread-lead-old",
          childHostThreadId: "dsh-a",
          targetHarnessId: "deepseek-harness",
          status: "running",
          updatedAt: "2026-12-27T01:00:00.000Z",
        },
        {
          parentHostThreadId: "dsh-a",
          childHostThreadId: "dsh-grand",
          targetHarnessId: "deepseek-harness",
          status: "completed",
          updatedAt: "2026-12-27T00:00:00.000Z",
        },
        {
          parentHostThreadId: "dsh-a",
          childHostThreadId: "dsh-a",
          targetHarnessId: "deepseek-harness",
          status: "completed",
        },
        {
          parentHostThreadId: "thread-codex-1",
          childHostThreadId: "thread-remote-1",
          targetHarnessId: "claude-code",
          status: "completed",
        },
        {
          parentHostThreadId: "thread-removed",
          childHostThreadId: "dsh-removed",
          targetHarnessId: "deepseek-harness",
          status: "running",
        },
      ],
      inspectDelegatedThreadUsage: delegatedUsage,
      threadSummary: async (threadId) => ({
        title: threadId === "dsh-a" ? "Inspect diff" : "Grandchild",
        archived: threadId === "dsh-grand",
      }),
    };

    const result = await inspectGroupMembersUsage(room, access);
    const lead = result.members.find((member) => member.memberId === MEMBER_CODEX_ID)!;
    expect(lead.delegatedThreads).toHaveLength(2);
    expect(lead.delegatedThreads?.[0]).toMatchObject({
      threadId: "dsh-a",
      parentThreadId: "thread-lead-old",
      depth: 1,
      title: "Inspect diff",
      harnessId: "deepseek-harness",
      status: "running",
    });
    expect(lead.delegatedThreads?.[1]).toMatchObject({
      threadId: "dsh-grand",
      parentThreadId: "dsh-a",
      depth: 2,
      archived: true,
      status: "completed",
      usage: { contextUsagePercent: 92, totalTokens: 2_500 },
    });
    expect(lead.delegatedUsage).toMatchObject({
      totalCount: 2,
      activeCount: 1,
      detailCount: 2,
      totalTokens: 3_500,
      inputTokens: 2_100,
      outputTokens: 1_400,
      cachedInputTokens: 1_100,
      isTokenLowerBound: false,
      maxActiveContextPercent: 47,
      highActiveContextCount: 0,
      byHarness: [
        {
          harnessId: "deepseek-harness",
          totalCount: 2,
          activeCount: 1,
          detailCount: 2,
          totalTokens: 3_500,
          inputTokens: 2_100,
          outputTokens: 1_400,
          cachedInputTokens: 1_100,
          isTokenLowerBound: false,
          maxActiveContextPercent: 47,
          highActiveContextCount: 0,
        },
      ],
    });
    expect(
      result.members.find((member) => member.memberId === MEMBER_REMOTE_ID)?.delegatedUsage,
    ).toBeUndefined();
    expect(delegatedUsage).toHaveBeenCalledTimes(2);
    expect(() => jsonValueSchema.parse(result)).not.toThrow();
  });

  it("isolates delegated inspection failures and marks token totals as lower bound", async () => {
    const room = makeRoom();
    const access: GroupMemberUsageAccess = {
      inspectUsage: async () => ({ usage: { totalCostUsd: 0.2 }, compactSupported: true }),
      isBusy: () => false,
      compact: vi.fn(),
      listDelegations: async () => [
        {
          parentHostThreadId: "thread-codex-1",
          childHostThreadId: "dsh-failed",
          targetHarnessId: "deepseek-harness",
          status: "failed",
          updatedAt: "2026-12-27T02:00:00.000Z",
        },
      ],
      inspectDelegatedThreadUsage: async () => {
        throw new Error("Delegated usage unavailable");
      },
    };
    const result = await inspectGroupMembersUsage(room, access);
    const lead = result.members.find((member) => member.memberId === MEMBER_CODEX_ID)!;
    expect(lead.delegatedThreads?.[0]).toMatchObject({
      threadId: "dsh-failed",
      status: "failed",
      usage: null,
      error: "Delegated usage unavailable",
    });
    expect(lead.delegatedUsage).toMatchObject({
      totalCount: 1,
      activeCount: 0,
      detailCount: 1,
      totalTokens: null,
      isTokenLowerBound: true,
      maxActiveContextPercent: null,
      byHarness: [
        {
          harnessId: "deepseek-harness",
          totalCount: 1,
          activeCount: 0,
          detailCount: 1,
          totalTokens: null,
          isTokenLowerBound: true,
          maxActiveContextPercent: null,
          highActiveContextCount: 0,
        },
      ],
    });
  });

  it("marks context-only delegated activity as a lower bound without using context as consumed tokens", async () => {
    const room = makeRoom();
    const access: GroupMemberUsageAccess = {
      inspectUsage: async () => ({ usage: { totalCostUsd: 2 }, compactSupported: true }),
      isBusy: () => false,
      compact: vi.fn(),
      listDelegations: async () => [
        {
          parentHostThreadId: "thread-codex-1",
          childHostThreadId: "dsh-unpriced",
          targetHarnessId: "deepseek-harness",
          status: "completed",
        },
      ],
      inspectDelegatedThreadUsage: async () => ({
        usage: { contextUsedTokens: 500, contextWindowTokens: 1_000 },
        running: false,
      }),
    };
    const result = await inspectGroupMembersUsage(room, access);
    const lead = result.members.find((member) => member.memberId === MEMBER_CODEX_ID)!;
    expect(lead.delegatedUsage).toMatchObject({
      totalCount: 1,
      totalTokens: null,
      isTokenLowerBound: true,
    });
  });

  it("falls back to input plus output, ignores context occupancy, and keeps reported totals exact", async () => {
    const room = makeRoom();
    const access: GroupMemberUsageAccess = {
      inspectUsage: async () => ({ usage: { totalTokens: 1 }, compactSupported: true }),
      isBusy: () => false,
      compact: vi.fn(),
      listDelegations: async () =>
        ["fallback", "context-only", "errored"].map((suffix) => ({
          parentHostThreadId: "thread-codex-1",
          childHostThreadId: `dsh-${suffix}`,
          targetHarnessId: "deepseek-harness" as const,
          status: "completed" as const,
        })),
      inspectDelegatedThreadUsage: async (threadId) => {
        if (threadId === "dsh-fallback")
          return {
            usage: {
              inputTokens: 200,
              outputTokens: 50,
              contextUsedTokens: 9_000,
              contextWindowTokens: 10_000,
            },
            running: false,
          };
        if (threadId === "dsh-context-only")
          return {
            usage: { contextUsedTokens: 4_000, contextWindowTokens: 10_000 },
            running: false,
          };
        return { usage: { totalTokens: 75 }, running: false, error: "Partial usage warning" };
      },
    };
    const result = await inspectGroupMembersUsage(room, access);
    const lead = result.members.find((member) => member.memberId === MEMBER_CODEX_ID)!;
    expect(lead.delegatedUsage).toMatchObject({
      totalTokens: 325,
      inputTokens: 200,
      outputTokens: 50,
      isTokenLowerBound: true,
    });
  });

  it("normalizes split DeepSeek cache buckets and isolates the cache-hit input denominator", async () => {
    const room = makeRoom();
    room.members[0]!.harnessId = "deepseek-harness";
    const dshUsage = {
      inputTokens: 100,
      cachedInputTokens: 120,
      cacheWriteInputTokens: 20,
      outputTokens: 10,
    };
    const access: GroupMemberUsageAccess = {
      inspectUsage: async (member) =>
        member.memberId === MEMBER_CODEX_ID
          ? { usage: dshUsage, compactSupported: true }
          : { usage: { totalTokens: 1 }, compactSupported: true },
      isBusy: () => false,
      compact: vi.fn(),
      listDelegations: async () => [
        {
          parentHostThreadId: "thread-codex-1",
          childHostThreadId: "dsh-split",
          targetHarnessId: "deepseek-harness",
          status: "completed",
        },
        {
          parentHostThreadId: "thread-codex-1",
          childHostThreadId: "codex-inclusive",
          targetHarnessId: "codex",
          status: "completed",
        },
        {
          parentHostThreadId: "thread-codex-1",
          childHostThreadId: "antigravity-plain",
          targetHarnessId: "antigravity",
          status: "completed",
        },
      ],
      inspectDelegatedThreadUsage: async (threadId) => {
        if (threadId === "dsh-split") return { usage: dshUsage, running: false };
        if (threadId === "codex-inclusive") {
          return {
            usage: { inputTokens: 1_000, cachedInputTokens: 800, outputTokens: 100 },
            running: false,
          };
        }
        return { usage: { inputTokens: 500, outputTokens: 50 }, running: false };
      },
    };
    const result = await inspectGroupMembersUsage(room, access);
    const lead = result.members.find((member) => member.memberId === MEMBER_CODEX_ID)!;
    expect(lead.usage).toMatchObject({
      inputTokens: 240,
      cachedInputTokens: 120,
      cacheWriteInputTokens: 20,
      totalTokens: 250,
    });
    const details = new Map(lead.delegatedThreads?.map((entry) => [entry.threadId, entry]));
    expect(details.get("dsh-split")?.usage).toMatchObject({
      inputTokens: 240,
      cachedInputTokens: 120,
      totalTokens: 250,
    });
    expect(details.get("codex-inclusive")?.usage).toMatchObject({
      inputTokens: 1_000,
      cachedInputTokens: 800,
    });
    expect(details.get("codex-inclusive")?.usage?.totalTokens).toBeUndefined();
    expect(details.get("antigravity-plain")?.usage).toMatchObject({
      inputTokens: 500,
    });
    expect(details.get("antigravity-plain")?.usage?.totalTokens).toBeUndefined();
    expect(lead.delegatedUsage).toMatchObject({
      totalTokens: 1_900,
      inputTokens: 1_740,
      outputTokens: 160,
      cachedInputTokens: 920,
      cacheHitInputTokens: 1_240,
    });
    const byHarness = lead.delegatedUsage?.byHarness ?? [];
    expect(
      byHarness.find((group) => group.harnessId === "deepseek-harness")?.cacheHitInputTokens,
    ).toBe(240);
    expect(byHarness.find((group) => group.harnessId === "codex")?.cacheHitInputTokens).toBe(1_000);
    expect(
      byHarness.find((group) => group.harnessId === "antigravity")?.cacheHitInputTokens,
    ).toBeUndefined();
    expect(() => jsonValueSchema.parse(result)).not.toThrow();
  });

  it("prioritizes pending interaction and live running over persisted failed and running state", async () => {
    const room = makeRoom();
    const access: GroupMemberUsageAccess = {
      inspectUsage: async () => ({ usage: { totalCostUsd: 1 }, compactSupported: true }),
      isBusy: () => false,
      compact: vi.fn(),
      interactionPending: (threadId) => threadId === "dsh-pending",
      listDelegations: async () => [
        {
          parentHostThreadId: "thread-codex-1",
          childHostThreadId: "dsh-pending",
          targetHarnessId: "deepseek-harness",
          status: "failed",
        },
        {
          parentHostThreadId: "thread-codex-1",
          childHostThreadId: "dsh-retry",
          targetHarnessId: "deepseek-harness",
          status: "failed",
        },
        {
          parentHostThreadId: "thread-codex-1",
          childHostThreadId: "dsh-persisted",
          targetHarnessId: "deepseek-harness",
          status: "running",
        },
      ],
      inspectDelegatedThreadUsage: async (threadId) => ({
        usage: { contextUsagePercent: threadId === "dsh-pending" ? 80 : 40 },
        running: threadId === "dsh-retry",
      }),
    };
    const result = await inspectGroupMembersUsage(room, access);
    const lead = result.members.find((member) => member.memberId === MEMBER_CODEX_ID)!;
    expect(
      Object.fromEntries(
        lead.delegatedThreads?.map(({ threadId, status }) => [threadId, status]) ?? [],
      ),
    ).toEqual({
      "dsh-pending": "needsYou",
      "dsh-retry": "running",
      "dsh-persisted": "running",
    });
    expect(lead.delegatedUsage).toMatchObject({
      activeCount: 3,
      maxActiveContextPercent: 80,
      highActiveContextCount: 1,
    });
  });

  it("orders nested delegated trees by subtree status and recency with parents before children", async () => {
    const room = makeRoom();
    const access: GroupMemberUsageAccess = {
      inspectUsage: async () => ({ usage: { totalCostUsd: 1 }, compactSupported: true }),
      isBusy: () => false,
      compact: vi.fn(),
      listDelegations: async () => [
        {
          parentHostThreadId: "thread-codex-1",
          childHostThreadId: "branch-a",
          targetHarnessId: "deepseek-harness",
          status: "completed",
          updatedAt: "2026-12-27T01:00:00.000Z",
        },
        {
          parentHostThreadId: "branch-a",
          childHostThreadId: "branch-a-child",
          targetHarnessId: "deepseek-harness",
          status: "completed",
          updatedAt: "2026-12-27T04:00:00.000Z",
        },
        {
          parentHostThreadId: "thread-codex-1",
          childHostThreadId: "branch-b",
          targetHarnessId: "deepseek-harness",
          status: "completed",
          updatedAt: "2026-12-27T02:00:00.000Z",
        },
        {
          parentHostThreadId: "branch-b",
          childHostThreadId: "branch-b-child",
          targetHarnessId: "deepseek-harness",
          status: "running",
          updatedAt: "2026-12-27T03:00:00.000Z",
        },
        {
          parentHostThreadId: "thread-codex-1",
          childHostThreadId: "branch-c",
          targetHarnessId: "deepseek-harness",
          status: "failed",
          updatedAt: "2026-12-27T00:30:00.000Z",
        },
      ],
      inspectDelegatedThreadUsage: async (threadId) => ({
        usage: null,
        running: threadId === "branch-b-child",
      }),
    };
    const result = await inspectGroupMembersUsage(room, access);
    const lead = result.members.find((member) => member.memberId === MEMBER_CODEX_ID)!;
    expect(lead.delegatedThreads?.map((entry) => entry.threadId)).toEqual([
      "branch-b",
      "branch-b-child",
      "branch-c",
      "branch-a",
      "branch-a-child",
    ]);
  });

  it("aggregates by harness, keeps all active details, and keeps the 10 newest finished per harness", async () => {
    const room = makeRoom();
    const relations = [];
    const base = Date.parse("2026-12-27T00:00:00.000Z");
    for (let index = 0; index < 18; index += 1) {
      relations.push({
        parentHostThreadId: "thread-codex-1",
        childHostThreadId: `dsh-${index}`,
        targetHarnessId: "deepseek-harness",
        status: index < 2 ? ("running" as const) : ("completed" as const),
        updatedAt: new Date(base + (index + 1) * 60_000).toISOString(),
      });
    }
    for (let index = 0; index < 3; index += 1) {
      relations.push({
        parentHostThreadId: "thread-codex-1",
        childHostThreadId: `codex-${index}`,
        targetHarnessId: "codex",
        status: "completed" as const,
        updatedAt: new Date(base + (index + 1) * 60_000).toISOString(),
      });
    }
    const access: GroupMemberUsageAccess = {
      inspectUsage: async () => ({ usage: { totalTokens: 1 }, compactSupported: true }),
      isBusy: () => false,
      compact: vi.fn(),
      listDelegations: async () => relations,
      inspectDelegatedThreadUsage: async (threadId) => ({
        usage: { totalTokens: 100 },
        running: threadId === "dsh-0" || threadId === "dsh-1",
      }),
    };
    const result = await inspectGroupMembersUsage(room, access);
    const lead = result.members.find((member) => member.memberId === MEMBER_CODEX_ID)!;
    expect(lead.delegatedUsage).toMatchObject({
      totalCount: 21,
      activeCount: 2,
      detailCount: 15,
      totalTokens: 2_100,
      isTokenLowerBound: false,
    });
    expect(
      lead.delegatedUsage?.byHarness.map(
        ({ harnessId, totalCount, activeCount, detailCount, totalTokens }) => ({
          harnessId,
          totalCount,
          activeCount,
          detailCount,
          totalTokens,
        }),
      ),
    ).toEqual([
      {
        harnessId: "deepseek-harness",
        totalCount: 18,
        activeCount: 2,
        detailCount: 12,
        totalTokens: 1_800,
      },
      { harnessId: "codex", totalCount: 3, activeCount: 0, detailCount: 3, totalTokens: 300 },
    ]);
    const details = lead.delegatedThreads ?? [];
    expect(details).toHaveLength(15);
    expect(details.filter((entry) => entry.status === "running")).toHaveLength(2);
    expect(
      details.filter(
        (entry) => entry.harnessId === "deepseek-harness" && entry.status !== "running",
      ),
    ).toHaveLength(10);
    const ids = new Set(details.map((entry) => entry.threadId));
    expect(ids.has("dsh-0")).toBe(true);
    expect(ids.has("dsh-1")).toBe(true);
    expect(ids.has("dsh-17")).toBe(true);
    expect(ids.has("dsh-8")).toBe(true);
    expect(ids.has("dsh-7")).toBe(false);
  });

  it("caps returned details at 50 per member while preserving full harness token totals", async () => {
    const room = makeRoom();
    const relations = [];
    const base = Date.parse("2026-12-27T00:00:00.000Z");
    for (let harness = 0; harness < 6; harness += 1) {
      for (let index = 0; index < 12; index += 1) {
        relations.push({
          parentHostThreadId: "thread-codex-1",
          childHostThreadId: `harness-${harness}-${index}`,
          targetHarnessId: `harness-${harness}`,
          status: "completed" as const,
          updatedAt: new Date(base + (harness * 12 + index) * 60_000).toISOString(),
        });
      }
    }
    const access: GroupMemberUsageAccess = {
      inspectUsage: async () => ({ usage: { totalTokens: 1 }, compactSupported: true }),
      isBusy: () => false,
      compact: vi.fn(),
      listDelegations: async () => relations,
      inspectDelegatedThreadUsage: async () => ({ usage: { totalTokens: 10 }, running: false }),
    };
    const result = await inspectGroupMembersUsage(room, access);
    const lead = result.members.find((member) => member.memberId === MEMBER_CODEX_ID)!;
    expect(lead.delegatedThreads).toHaveLength(50);
    expect(lead.delegatedUsage).toMatchObject({
      totalCount: 72,
      activeCount: 0,
      detailCount: 50,
      totalTokens: 720,
      isTokenLowerBound: false,
    });
    const byHarness = lead.delegatedUsage?.byHarness ?? [];
    expect(byHarness).toHaveLength(6);
    expect(byHarness.reduce((sum, group) => sum + group.totalCount, 0)).toBe(72);
    expect(byHarness.reduce((sum, group) => sum + group.detailCount, 0)).toBe(50);
    expect(byHarness.every((group) => group.totalTokens === 120)).toBe(true);
  });

  it("compacts an idle active member and preserves remote hostId", async () => {
    const room = makeRoom();
    const compact = vi.fn(async () => ({ accepted: true, turnId: "compact-turn-1" }));
    const result = await compactGroupMember(
      room,
      { roomId: ROOM_ID, memberId: MEMBER_REMOTE_ID },
      { isBusy: () => false, compact },
    );

    expect(compact).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      roomId: ROOM_ID,
      memberId: MEMBER_REMOTE_ID,
      threadId: "thread-remote-1",
      hostId: "remote-peer:peer-b",
      accepted: true,
      turnId: "compact-turn-1",
    });
  });

  it("rejects compacting a busy member with THREAD_BUSY", async () => {
    const room = makeRoom();
    const compact = vi.fn();
    await expect(
      compactGroupMember(
        room,
        { roomId: ROOM_ID, memberId: MEMBER_CODEX_ID },
        { isBusy: () => true, compact },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof DelegationControlError && err.code === "THREAD_BUSY",
    );
    expect(compact).not.toHaveBeenCalled();
  });

  it("rejects compacting a removed member with THREAD_NOT_FOUND", async () => {
    const room = makeRoom();
    await expect(
      compactGroupMember(
        room,
        { roomId: ROOM_ID, memberId: MEMBER_REMOVED_ID },
        { isBusy: () => false, compact: vi.fn() },
      ),
    ).rejects.toMatchObject({ code: "THREAD_NOT_FOUND" });
  });
});

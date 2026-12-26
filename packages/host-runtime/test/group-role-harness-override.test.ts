import {
  groupCreateMemberInputSchema,
  hostThreadIdSchema,
  type AgentRole,
} from "@codexhost/shared-contracts";
import { describe, expect, it, vi } from "vitest";
import { planGroupMember, type GroupMemberThreads } from "../src/group-room-members.js";
import { groupRoom } from "./group-chat-fixture.js";

const LEAD_ROLE: AgentRole = {
  slug: "lead",
  name: "总控工程师",
  description: "Lead coordinator",
  avatar: "builtin:pm-otter",
  accentColor: "mist",
  harnessId: "codex",
  model: "gpt-6.2-sol",
  thinkingOptionId: "medium",
  instructions: "Coordinate tasks clearly.",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

describe("group member Role + Harness decoupling", () => {
  it("allows overriding harnessId on kind: role without leaking the Role's default model/thinking", async () => {
    const createThread = vi.fn<GroupMemberThreads["createThread"]>(async (input) => ({
      threadId: hostThreadIdSchema.parse("00000000-0000-4000-8000-000000000001"),
      harnessId: input.harnessId,
      cwd: input.cwd,
    }));
    const threads: GroupMemberThreads = {
      getThread: async () => null,
      getRole: async (slug) => (slug === LEAD_ROLE.slug ? LEAD_ROLE : null),
      createThread,
    };

    const parsed = groupCreateMemberInputSchema.parse({
      kind: "role",
      roleSlug: "lead",
      harnessId: "antigravity",
    });
    const built = await planGroupMember(groupRoom([]), parsed, threads);
    expect(built.member.harnessId).toBe("antigravity");
    expect(built.member.roleSlug).toBe("lead");
    expect(built.member.roleSnapshot?.name).toBe("总控工程师");
    expect(built.start).toBeDefined();

    await built.start!();
    expect(createThread).toHaveBeenCalledTimes(1);
    const call = createThread.mock.calls[0]![0];
    expect(call.harnessId).toBe("antigravity");
    expect(call.role?.slug).toBe("lead");
    expect(call.model).toBeUndefined();
    expect(call.storedModel).toBeUndefined();
    expect(call.thinkingOptionId).toBeUndefined();
  });

  it("passes explicit model/thinking for an overridden Harness and preserves inheritance on the Role's default Harness", async () => {
    const createThread = vi.fn<GroupMemberThreads["createThread"]>(async (input) => ({
      threadId: hostThreadIdSchema.parse("00000000-0000-4000-8000-000000000002"),
      harnessId: input.harnessId,
      cwd: input.cwd,
    }));
    const threads: GroupMemberThreads = {
      getThread: async () => null,
      getRole: async (slug) => (slug === LEAD_ROLE.slug ? LEAD_ROLE : null),
      createThread,
    };

    const explicitOverride = groupCreateMemberInputSchema.parse({
      kind: "role",
      roleSlug: "lead",
      harnessId: "antigravity",
      model: "gemini-4-neon",
      thinkingOptionId: "xhigh",
    });
    const builtOverride = await planGroupMember(groupRoom([]), explicitOverride, threads);
    await builtOverride.start!();
    expect(createThread.mock.calls[0]![0]).toMatchObject({
      harnessId: "antigravity",
      model: "gemini-4-neon",
      thinkingOptionId: "xhigh",
    });
    expect(createThread.mock.calls[0]![0].storedModel).toBeUndefined();

    const defaultInput = groupCreateMemberInputSchema.parse({
      kind: "role",
      roleSlug: "lead",
    });
    const builtDefault = await planGroupMember(groupRoom([]), defaultInput, threads);
    expect(builtDefault.member.harnessId).toBe("codex");
    await builtDefault.start!();
    expect(createThread.mock.calls[1]![0]).toMatchObject({
      harnessId: "codex",
      model: "gpt-6.2-sol",
      storedModel: true,
      thinkingOptionId: "medium",
    });
  });
});

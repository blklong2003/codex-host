// @vitest-environment jsdom
import { CODEXHOST_FORK_FEATURES } from "@codexhost/shared-contracts/fork-features";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountConsoleAnnouncement } from "../src/console/announcement.js";
import { ConsoleState } from "../src/console/state.js";
import { createDefaultRendererSettingsPages } from "../src/settings/pages.js";

describe("personal fork feature switches in renderer & console UI", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("omits updates and sponsor pages while keeping Harness accounts and core pages", () => {
    expect(CODEXHOST_FORK_FEATURES.productUpdates).toBe(false);
    expect(CODEXHOST_FORK_FEATURES.officialCommunityAndSponsor).toBe(false);
    const ids = createDefaultRendererSettingsPages().map((page) => page.id);
    expect(ids).not.toContain("updates");
    expect(ids).not.toContain("sponsor");
    expect(ids).toContain("accounts");
    expect(ids).toContain("about");
    expect(ids).toContain("connections");
    expect(ids).toContain("delegation");
  });

  it("skips console update checks and official NOTICE announcement requests", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const state = new ConsoleState();
    await state.checkUpdate();
    expect(state.update).toBeNull();

    const container = document.createElement("div");
    container.hidden = true;
    await mountConsoleAnnouncement(container);
    expect(container.hidden).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

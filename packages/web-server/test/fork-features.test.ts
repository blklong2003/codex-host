import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { CODEXHOST_FORK_FEATURES } from "@codexhost/shared-contracts/fork-features";
import { createWebNotificationStack } from "../src/apns-push.ts";
import { DataDir } from "../src/store.ts";
import { EventHub, RpcRegistry } from "../src/transport.ts";

it("enables the centralized personal-fork opt-outs", async () => {
  assert.deepEqual(CODEXHOST_FORK_FEATURES, {
    productUpdates: false,
    officialAccountAndSync: false,
    officialRelay: false,
    selfHostedRelay: false,
    lanRemoteAccess: false,
    productTelemetry: false,
    officialCommunityAndSponsor: false,
    mobileApnsPush: false,
  });
});

it("disables the APNs gateway while retaining local Web Push notification plumbing", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "codexhost-fork-apns-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = new DataDir(root);
  let fetchCalls = 0;
  const stack = createWebNotificationStack({
    data,
    events: new EventHub(),
    localCredential: "local",
    hostId: () => "h1",
    hostName: () => "Mac",
    apnsEnabled: false,
    fetchImpl: (async () => {
      fetchCalls += 1;
      throw new Error("APNs must not reach the gateway when disabled");
    }) as typeof fetch,
  });
  t.after(() => stack.close());
  assert.ok(stack.push);
  assert.equal(stack.apns, undefined);
  assert.equal(stack.liveActivity, undefined);

  const rpc = new RpcRegistry();
  stack.register(rpc);
  const registration = await rpc.dispatch("codexhost/apnsRegister", {
    args: {
      deviceId: "iphone-old",
      alertToken: "aa".repeat(32),
      environment: "production",
      gatewayUrl: "https://push.chost.dev/v2/push/apns",
      preferences: {
        enabled: true,
        needsAttention: true,
        taskFinished: true,
        hideTitles: false,
        liveActivityEnabled: false,
      },
    },
  });
  assert.equal(registration.ok, false);
  assert.equal(fetchCalls, 0);
});

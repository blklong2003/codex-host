/**
 * Centralized feature switches for this personal CodexHost fork.
 * Flip any flag back to `true` to re-enable the upstream behavior without
 * maintaining large file deletions across upstream rebases.
 */
export const CODEXHOST_FORK_FEATURES = {
  /** Official CodexHost product update checks, pre-downloads, banners, tray/menu, and CLI update. */
  productUpdates: false,
  /** CodexHost official account login, token refresh, and cloud sync. */
  officialAccountAndSync: false,
  /** Official Relay v1/v2 nodes, official node directory polling, and account device pairing. */
  officialRelay: false,
  /** Self-hosted Relay configuration and relay-v2 latest version checks. */
  selfHostedRelay: false,
  /** LAN direct-access UI/pairing surface (Tailscale remote access remains enabled). */
  lanRemoteAccess: false,
  /** Product telemetry heartbeats and update download telemetry. */
  productTelemetry: false,
  /** Sponsor page, remote contributor fetch, GitHub Star card, and Console official NOTICE. */
  officialCommunityAndSponsor: false,
  /** Official iOS APNs push notification gateway registration and delivery. */
  mobileApnsPush: false,
} as const;

export type CodexHostForkFeature = keyof typeof CODEXHOST_FORK_FEATURES;

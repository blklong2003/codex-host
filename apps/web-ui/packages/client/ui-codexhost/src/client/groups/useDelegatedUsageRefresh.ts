import { useEffect, useMemo, useRef } from "react";

export interface DelegatedUsageRefreshItem {
  readonly threadId: string;
  readonly status: string;
  readonly pendingKind?: string | undefined;
}

/** Refresh usage when delegated child status or pending interaction changes. */
export function useDelegatedUsageRefresh(
  roomId: string,
  items: readonly DelegatedUsageRefreshItem[],
  scheduleUsageRefresh: (delayMs: number) => void,
): void {
  const previousRef = useRef<{ roomId: string; signature: string } | null>(null);
  const signature = useMemo(
    () =>
      items.map((item) => `${item.threadId}:${item.status}:${item.pendingKind ?? ""}`).join("|"),
    [items],
  );
  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = { roomId, signature };
    if (previous !== null && previous.roomId === roomId && previous.signature !== signature) {
      scheduleUsageRefresh(600);
    }
  }, [roomId, signature, scheduleUsageRefresh]);
}

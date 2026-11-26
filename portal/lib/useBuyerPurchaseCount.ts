// useBuyerPurchaseCount — CLIENT hook. The buyer's "do I have any purchases?" count, feeding the persistent
// "My purchases" header entry point ([[vrx-buyer-purchases-tray]]). (phone-test) couldn't find
// his purchases/payments: the PurchasesTray only renders at the BOTTOM of the browse view and vanishes when
// empty — a buyer with a completed deal had no obvious "where are my things" home. The fix is a persistent
// header button; it needs to know the count so it can (a) show a badge and (b) handle the empty case honestly
// (no dead scroll to a tray that rendered nothing).
//
// Reads the existing buyer-scoped feed (/api/buyer/purchases — the same read/aggregation the tray consumes, no
// mint) on mount (= login) and again on any channel/events SSE tick (a reservation issued/paid/closed in a chat
// thread). Returns { live, closed } so the header can label "My purchases (2)" off LIVE reservations while still
// knowing the Past-deals archive exists. 0/0 while signed-out or loading so the button simply shows "none yet".
// Same transport-swappable seam as the other buyer badges (useEventStream, not EventSource directly).

"use client";

import { useCallback, useEffect, useState } from "react";
import { useEventStream } from "./useEventStream";

export type BuyerPurchaseCount = { live: number; closed: number };

export function useBuyerPurchaseCount(account: string | null): BuyerPurchaseCount {
  const [count, setCount] = useState<BuyerPurchaseCount>({ live: 0, closed: 0 });

  const load = useCallback(async () => {
    if (!account) {
      setCount({ live: 0, closed: 0 });
      return;
    }
    try {
      const r = await fetch(`/api/buyer/purchases?account=${encodeURIComponent(account)}`);
      const d = await r.json();
      setCount({
        live: Array.isArray(d.purchases) ? d.purchases.length : 0,
        closed: Array.isArray(d.closed) ? d.closed.length : 0,
      });
    } catch {
      /* best-effort — keep the last known count; a transient failure shouldn't clear the badge */
    }
  }, [account]);

  // On mount / account change (= login) fetch the count so the header paints before the tray is scrolled into view.
  useEffect(() => {
    void load();
  }, [load]);

  // A reservation issued/paid/closed ticks an opaque "channel:<token>" topic or "events"; re-read the count (cheap).
  useEventStream((t) => {
    if (t.topic === "events" || t.topic.startsWith("channel:")) void load();
  }, !!account);

  return count;
}

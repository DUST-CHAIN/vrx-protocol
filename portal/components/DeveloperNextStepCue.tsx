"use client";

// ── DeveloperNextStepCue ([[vrx-surface-the-next-step-never-leave-user-lost]]) ─────────────────────────────
// The developer twin of the buyer's ResumePurchaseCue. Same product principle: the app should always track where
// the user is + surface their most-urgent pending action HIGH on the page — never make them hunt through 15+ nav
// sections to discover a buyer is waiting on them.
//
// On /node, a developer's pending actions (an unanswered buyer enquiry, a payment-term request only they can
// decide) were visible only as a small unread badge on ONE sidebar item (enquiries) or buried inside a panel
// (term-requests has no nav badge at all) — a developer landing on the dashboard doesn't see "3 buyers are
// waiting on you" without clicking around. This renders a compact "📌 Needs your attention" banner right under
// the role banner (DashboardShell topSlot), names the single most-urgent pending thing + its count, and taps
// straight to the right section via the shell's ?section= deep-link.
//
// Build-ON (no new logic): reuses the existing useDirectUnread hook (the same count the sidebar badge shows) and
// the existing /api/term-requests?developer= feed (the same `open` count the panel shows). Derives the single
// most-urgent signal by rank. Renders null when nothing is pending — it never nags an idle developer.
//
// Ranked by "how lost / how much a counterparty is blocked without it":
//   1. Unanswered direct enquiries — a BUYER is waiting on the desk to reply (someone is blocked right now).
//   2. Open term-requests — a buyer asked for terms outside the range; only the developer can decide (blocks a deal).
// (Booking-request queue is a candidate 3rd signal once it exposes a clean cross-building count — left as a seam.)

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useDirectUnread } from "@/lib/useDirectUnread";
import { useEventStream } from "@/lib/useEventStream";
import { NextStepCue, type CueSignal } from "@/components/NextStepCue";

export type DeveloperSignal = {
  rank: number;
  verb: string;       // the call to action
  detail: string;     // the count/context line
  section: string;    // the /node?section=<id> to jump to
};

/**
 * Pure derivation of the developer's MOST-URGENT pending next-step from the raw counts. Extracted so the
 * copy + ranking are frozen in a test without needing the live dashboard. Returns null when nothing is pending
 * (both counts 0) → the cue renders nothing (never nags). Ranked: unanswered enquiries (a buyer is blocked right
 * now) beat term-requests (a deal is blocked). `all` carries every active signal so the caller can show a
 * "+N more" hint.
 */
export function deriveDeveloperNextStep(
  unreadEnquiries: number,
  openTerms: number
): { top: DeveloperSignal | null; all: DeveloperSignal[] } {
  const all: DeveloperSignal[] = [];
  if (unreadEnquiries > 0) {
    all.push({
      rank: 0,
      verb: unreadEnquiries === 1 ? "A buyer is waiting on your reply" : "Buyers are waiting on your reply",
      detail: `${unreadEnquiries} unanswered ${unreadEnquiries === 1 ? "enquiry" : "enquiries"} — open the desk to respond`,
      section: "enquiries",
    });
  }
  if (openTerms > 0) {
    all.push({
      rank: 1,
      verb: "Payment-term requests need your decision",
      detail: `${openTerms} buyer ${openTerms === 1 ? "ask is" : "asks are"} outside your published range — only you can approve`,
      section: "term-requests",
    });
  }
  all.sort((a, b) => a.rank - b.rank);
  return { top: all[0] ?? null, all };
}

export default function DeveloperNextStepCue({ me }: { me: string | null }) {
  const router = useRouter();
  // Direct-enquiry unread count — the SAME hook the sidebar "Direct enquiries" badge uses (no new reader).
  const unreadEnquiries = useDirectUnread(me);
  // Open term-requests — the SAME `open` count the Term requests panel shows.
  const [openTerms, setOpenTerms] = useState(0);

  const loadTerms = useCallback(async () => {
    if (!me) {
      setOpenTerms(0);
      return;
    }
    try {
      const r = await fetch(`/api/term-requests?developer=${encodeURIComponent(me)}`);
      const d = await r.json();
      setOpenTerms(typeof d.open === "number" && d.open >= 0 ? d.open : 0);
    } catch {
      /* best-effort — leave the last known count; a transient failure shouldn't clear the cue */
    }
  }, [me]);

  useEffect(() => {
    void loadTerms();
  }, [loadTerms]);

  // A desk/funnel action ticks "events"; re-read the term-request count on it (cheap). The enquiry count has its
  // own SSE wiring inside useDirectUnread, so we only need to refresh terms here.
  useEventStream((t) => {
    if (t.topic === "events") void loadTerms();
  }, !!me);

  if (!me) return null;
  // Compose the candidate signals (ranked) and hand them to the shared presentational cue.
  const signals: CueSignal[] = deriveDeveloperNextStep(unreadEnquiries, openTerms).all.map((s) => ({
    rank: s.rank,
    verb: s.verb,
    detail: s.detail,
    tone: "urgent",
    onAction: () => router.push(`/node?section=${s.section}`),
  }));

  return <NextStepCue label="Needs your attention" signals={signals} />;
}

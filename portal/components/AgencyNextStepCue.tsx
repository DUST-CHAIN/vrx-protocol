"use client";

// ── AgencyNextStepCue ([[vrx-surface-the-next-step-never-leave-user-lost]]) ────────────────────────────────
// The agency's "needs your attention" cue — fourth consumer of the generic NextStepCue. The agency is READ-MOSTLY
// (it watches deal status + talks in the thread; it does NOT confirm/reply-on-chain — that's the developer's job,
// agency/page.tsx header), so its one genuinely-actionable pending signal is an UNREAD message in one of its deal
// threads (a buyer/developer said something it should read). That showed only as a Deal-inbox badge; this surfaces
// it HIGH via the DashboardShell topSlot (composed with HaltNotices) + taps to the Deal inbox section.
//
// Build-ON (no new logic): reuses the EXISTING useUnreadConversations hook ("one seam, three views" — the SAME
// route + rule the /node + /agent badges use). Pure derivation extracted to a test. Renders null when idle (no nag).

import { useRouter } from "next/navigation";
import { useUnreadConversations } from "@/lib/useUnreadConversations";
import { NextStepCue, type CueSignal } from "@/components/NextStepCue";

/** Pure derivation (testable): the agency's ranked pending signals from the raw unread count. */
export function deriveAgencyNextStep(unreadConversations: number): { verb: string; detail: string; section: string }[] {
  const out: { verb: string; detail: string; section: string }[] = [];
  if (unreadConversations > 0) {
    out.push({
      verb: unreadConversations === 1 ? "A deal thread has an unread message" : "Deal threads have unread messages",
      detail: `${unreadConversations} unread ${unreadConversations === 1 ? "thread" : "threads"} in your deal inbox — catch up`,
      section: "deals",
    });
  }
  return out;
}

export default function AgencyNextStepCue({ me }: { me: string | null }) {
  const router = useRouter();
  const unreadConversations = useUnreadConversations(me);

  if (!me) return null;
  const signals: CueSignal[] = deriveAgencyNextStep(unreadConversations).map((s, i) => ({
    rank: i,
    verb: s.verb,
    detail: s.detail,
    tone: "info",
    onAction: () => router.push(`/agency?section=${s.section}`),
  }));

  return <NextStepCue label="Needs your attention" signals={signals} />;
}

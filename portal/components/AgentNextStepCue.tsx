"use client";

// ── AgentNextStepCue ([[vrx-surface-the-next-step-never-leave-user-lost]]) ─────────────────────────────────
// The agent's "needs your attention" cue — third consumer of the generic NextStepCue. On /agent, a reply landed in
// one of the agent's booking/deal conversations (a buyer or a developer is waiting) shows only as a small badge on
// the "Conversations" nav item — an agent landing on the dashboard doesn't see "2 conversations need you" without
// clicking. This surfaces it HIGH (DashboardShell topSlot) + taps to the Conversations section via ?section=.
//
// Build-ON (no new logic): reuses the EXISTING useUnreadConversations hook (the same count the sidebar badge shows).
// Pure derivation extracted to deriveAgentNextStep so the fire-path is frozen in a test. Renders null when idle.

import { useRouter } from "next/navigation";
import { useUnreadConversations } from "@/lib/useUnreadConversations";
import { NextStepCue, type CueSignal } from "@/components/NextStepCue";

/** Pure derivation (testable): the agent's ranked pending signals from the raw counts. */
export function deriveAgentNextStep(unreadConversations: number): { verb: string; detail: string; section: string }[] {
  const out: { verb: string; detail: string; section: string }[] = [];
  if (unreadConversations > 0) {
    out.push({
      verb: unreadConversations === 1 ? "A conversation needs your reply" : "Conversations need your reply",
      detail: `${unreadConversations} unread ${unreadConversations === 1 ? "thread" : "threads"} — a buyer or developer is waiting`,
      section: "conversations",
    });
  }
  return out;
}

export default function AgentNextStepCue({ me }: { me: string | null }) {
  const router = useRouter();
  const unreadConversations = useUnreadConversations(me);

  if (!me) return null;
  const signals: CueSignal[] = deriveAgentNextStep(unreadConversations).map((s, i) => ({
    rank: i,
    verb: s.verb,
    detail: s.detail,
    tone: "urgent",
    onAction: () => router.push(`/agent?section=${s.section}`),
  }));

  return <NextStepCue label="Needs your attention" signals={signals} />;
}

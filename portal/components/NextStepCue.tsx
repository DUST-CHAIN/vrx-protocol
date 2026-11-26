"use client";

// ── NextStepCue ([[vrx-surface-the-next-step-never-leave-user-lost]]) ──────────────────────────────────────
// The GENERIC "surface the user's most-urgent pending next-step HIGH on the page" banner — the reusable spine behind
// the buyer Resume cue, the developer "Needs your attention" cue, and the agent/agency cues. Extracted at the 3rd
// instance (the right time: ≥2 real consumers): the banner chrome + ranking + "+N more" affordance were being
// copied per role. Each role now just computes its own ranked signals (count → verb/detail/action) and hands them
// here; this renders the top one, or nothing when the list is empty (never nags).
//
// It is PRESENTATIONAL ONLY — it holds no fetching/state. The caller owns the data (its own hooks/feeds) + the
// onAction handler (a section deep-link, a scroll, whatever that surface uses), so the cue stays framework-neutral
// across the buyer page (scroll-to-tray) and the dashboard shells (?section= deep-link).

import type { ReactNode } from "react";
import { T } from "@/lib/theme";

export type CueSignal = {
  /** Lower = more urgent. The caller sorts; this component renders `signals[0]`. */
  rank: number;
  /** The call to action (bold line). */
  verb: string;
  /** The context/count line under the verb. */
  detail: string;
  /** What to do when the button is tapped (scroll / navigate / open). */
  onAction: () => void;
  /** Button label (default "Review →"). */
  actionLabel?: string;
  /** Visual urgency: amber for a live/ticking action, blue for a standing one. Default "info". */
  tone?: "urgent" | "info";
};

/** The eyebrow label above the verb (e.g. "Pick up where you left off" / "Needs your attention"). */
export function NextStepCue({
  signals,
  label,
  icon = "📌",
}: {
  signals: CueSignal[];
  label: string;
  icon?: ReactNode;
}) {
  const sorted = [...signals].sort((a, b) => a.rank - b.rank);
  const top = sorted[0];
  if (!top) return null; // nothing pending → render nothing (no nag)

  const accent = top.tone === "urgent" ? T.hold : T.accent;
  return (
    <section
      aria-label={label}
      style={{
        padding: "13px 16px",
        borderRadius: 12,
        border: `1px solid ${accent}55`,
        background:
          top.tone === "urgent"
            ? "linear-gradient(180deg, rgba(232,184,75,0.08), rgba(232,184,75,0.02))"
            : "linear-gradient(180deg, rgba(61,125,255,0.07), rgba(61,125,255,0.02))",
        display: "flex",
        alignItems: "center",
        gap: 14,
        flexWrap: "wrap",
      }}
    >
      <span aria-hidden style={{ fontSize: 20, lineHeight: 1 }}>{icon}</span>
      <div style={{ flex: "1 1 240px", minWidth: 0 }}>
        <div style={{ fontSize: 11, letterSpacing: 0.6, textTransform: "uppercase", color: accent, fontWeight: 600 }}>
          {label}
        </div>
        <div style={{ fontSize: 15.5, fontWeight: 600, margin: "2px 0 1px" }}>{top.verb}</div>
        <div style={{ fontSize: 13, opacity: 0.75 }}>{top.detail}</div>
        {sorted.length > 1 && (
          <div style={{ fontSize: 12, opacity: 0.55, marginTop: 2 }}>+ {sorted.length - 1} more pending</div>
        )}
      </div>
      <button
        onClick={top.onAction}
        style={{
          flexShrink: 0,
          padding: "9px 18px",
          borderRadius: 9,
          border: "none",
          background: accent,
          color: "#0b1020",
          fontSize: 14,
          fontWeight: 600,
          cursor: "pointer",
        }}
      >
        {top.actionLabel ?? "Review →"}
      </button>
    </section>
  );
}

export default NextStepCue;

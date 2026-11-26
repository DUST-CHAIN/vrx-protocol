"use client";

// ── ResumePurchaseCue ([[vrx-buyer-purchases-tray]], the design docs) ────────────────────────────────
// The UX-audit gate (Layer-2 flow pass) found that a held/mid-purchase buyer landing on /buyer sees the generic
// "Find your home / browse developments" hero first — their actual pending action ("pay the reservation deposit")
// sits ~2.5 screens below the catalog with no cue pointing to it. A flow miss static axe can't see.
//
// This is the fix: a compact, state-aware "pick up where you left off" banner rendered HIGH on the page (right under
// the status strip, above the catalog) whenever the buyer has an un-paid live reservation. It names the most-urgent
// pending step + its unit + figure, and taps straight to the My purchases tray via the page's existing scroll seam
// (onResume = jumpToPurchases). It renders NOTHING for a fresh walk-in or a buyer whose deals are all paid/owned —
// so it never nags; it only speaks when there's an action waiting.
//
// Build-ON (no new logic): it reads the SAME /api/buyer/purchases feed the tray reads (the buyer-scoped aggregation,
// no mint), and derives "the next step" purely from the honest lifecycle status already computed server-side. The
// deposit-paid fix means a bare firm-hold reads `reserved`/`confirmed` here, not `deposit_paid` — so this cue
// correctly fires for a held-but-unpaid buyer (the exact persona the gate flagged).

import { useCallback, useEffect, useState } from "react";
import { NextStepCue, type CueSignal } from "@/components/NextStepCue";

// Mirror of the route's PurchaseStatus (app/api/buyer/purchases/route.ts). Only the subset we branch on is typed
// loosely here; any paid/ratified row is simply not "pending" and is skipped.
type PurchaseStatus = "reserved" | "confirmed" | "window_lapsed" | "deposit_paid" | "ratified";

type Purchase = {
  building: string;
  unit: string;
  depositUsd: number;
  status: PurchaseStatus;
  depositWindowMsLeft: number;
};

// A pending step the buyer still has to take, with display copy. Ordered by urgency (lower rank = more urgent) so a
// buyer with several open deals is pointed at the one that matters most (a running deposit clock beats a fresh one).
type NextStep = {
  rank: number;
  verb: string;      // the action, e.g. "Pay your reservation deposit"
  detail: string;    // the object, e.g. "Garden Court · unit-320 — $370"
  urgent: boolean;   // drives the accent colour (amber for a live/ticking step)
};

const fmtUsd = (n: number) => `$${Math.round(n).toLocaleString()}`;
const prettyBuilding = (b: string) =>
  b.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

// Map a single live row → its pending next step, or null if nothing is owed (paid / ratified / owned).
function stepFor(p: Purchase): NextStep | null {
  const where = `${prettyBuilding(p.building)} · ${p.unit}`;
  const amount = p.depositUsd > 0 ? ` — ${fmtUsd(p.depositUsd)}` : "";
  switch (p.status) {
    case "confirmed":
      // The deposit window is OPEN (clock running) — the single most urgent state.
      return { rank: 0, verb: "Pay your reservation deposit", detail: `${where}${amount}`, urgent: true };
    case "window_lapsed":
      // Confirmed but the window passed with no deposit — they must re-confirm to restart the clock.
      return { rank: 1, verb: "Re-confirm your reservation", detail: `${where} — the deposit window lapsed`, urgent: true };
    case "reserved":
      // A reservation document exists but the buyer hasn't confirmed yet ("time to think").
      return { rank: 2, verb: "Confirm to start your reservation", detail: `${where}${amount} deposit to follow`, urgent: false };
    default:
      return null; // deposit_paid / ratified → nothing pending here
  }
}

export default function ResumePurchaseCue({ account, onResume }: { account: string; onResume: () => void }) {
  const [step, setStep] = useState<NextStep | null>(null);

  const load = useCallback(async () => {
    try {
      const j = await fetch(`/api/buyer/purchases?account=${encodeURIComponent(account)}`).then((r) => r.json());
      const rows: Purchase[] = Array.isArray(j.purchases) ? j.purchases : [];
      // The most-urgent pending step across all live deals (lowest rank wins; ties keep the first seen).
      const best = rows
        .map(stepFor)
        .filter((s): s is NextStep => s !== null)
        .sort((a, b) => a.rank - b.rank)[0];
      setStep(best ?? null);
    } catch {
      setStep(null); // degrade silently — the cue is additive, never a blocker
    }
  }, [account]);

  useEffect(() => {
    void load();
    // Same gentle visible-tab poll cadence as the tray, so a reservation confirmed/paid in a chat thread flips the
    // cue (or clears it) without a reload.
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 15000);
    return () => clearInterval(t);
  }, [load]);

  if (!step) return null; // fresh buyer or all deals settled → stay out of the way (no nag)

  // Hand the single most-urgent step to the shared presentational cue (the buyer has one "Resume" action → the tray).
  const signals: CueSignal[] = [
    {
      rank: step.rank,
      verb: step.verb,
      detail: step.detail,
      tone: step.urgent ? "urgent" : "info",
      actionLabel: "Resume →",
      onAction: onResume,
    },
  ];
  return (
    <div style={{ marginTop: 16 }}>
      <NextStepCue label="Pick up where you left off" signals={signals} />
    </div>
  );
}

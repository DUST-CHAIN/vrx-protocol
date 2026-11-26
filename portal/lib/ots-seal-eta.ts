// NEXT-BITCOIN-SEAL ETA — an HONEST "when does the next Bitcoin seal land" statement for the trust
// surfaces. Pure + deterministic (no IO); the caller feeds it the current OTS queue summary + now.
//
// ── WHY THIS IS NOT A COUNTDOWN TIMER (the honesty rule) ───────────────────────────────────────────────────────
// OpenTimestamps does NOT seal on a fixed clock we control. A stamp is submitted to the calendars (phase 1,
// instant), then UPGRADES to a Bitcoin attestation (phase 2) once the calendars' aggregated commitment is mined
// into a Bitcoin block AND enough confirmations pass. Bitcoin blocks average ~10 min but are a POISSON process
// (no fixed schedule — a block can be 1 min or 40 min away), and calendars batch + wait for confirmations, so a
// stamp typically becomes provable within ~1–2 hours. So we must NEVER render a precise ticking "03:47 to seal"
// (that would be a fabricated promise). We render an honest EXPECTED WINDOW + the real pending state we DO know:
// how long the oldest pending stamp has been waiting. That is truthful and still answers "is my seal coming soon?"
//
// ── WHAT WE KNOW vs CLAIM ─────────────────────────────────────────────────────────────────────────────────────
//   • KNOWN (real): count of pending (stamped-not-yet-proven) items + the age of the oldest pending one.
//   • EXPECTED (stated as typical, not promised): next Bitcoin block ~10 min on average; a stamp confirms within
//     ~1–2h in the normal case. We phrase these as "typically", never as a guarantee.

/** Bitcoin's long-run average block interval (minutes). The protocol retargets difficulty to hold ~10 min; a given
 *  block is Poisson-distributed around it (so this is an AVERAGE, never a schedule). */
export const BTC_AVG_BLOCK_MIN = 10;

/** The typical upper bound (hours) for an OTS stamp to become Bitcoin-provable in the normal case (calendars batch
 *  + wait for a few confirmations). Stated as "typically within", not a promise. */
export const OTS_TYPICAL_CONFIRM_HOURS = 2;

/** The queue facts the ETA needs — all REAL, derivable from the OTS anchor store. */
export type OtsQueueSummary = {
  /** How many items are stamped on the calendar but NOT yet Bitcoin-proven (the normal hours-long state). */
  pendingCount: number;
  /** Epoch ms the OLDEST still-pending item was stamped (0 / undefined if none pending). */
  oldestPendingStampedAt?: number;
  /** How many items ARE Bitcoin-proven (for the "N sealed" reassurance). */
  provenCount: number;
};

export type SealEta = {
  /** The headline line for the trust surface — honest, human, never a fake countdown. */
  headline: string;
  /** A secondary detail line (the real pending state), or "" when nothing is pending. */
  detail: string;
  /** True when there's at least one pending item (so the UI can show the "sealing…" state vs the idle state). */
  hasPending: boolean;
};

/** Format a ms duration as a compact human age ("23m", "2h 5m", "just now"). */
function humanAge(ms: number): string {
  if (ms < 60_000) return "just now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/**
 * Build the honest next-seal statement from the queue summary + now.
 * - Nothing pending → "all sealed" reassurance (the next seal happens when the next record is created).
 * - Something pending → the expected window ("typically within ~1–2h, on an upcoming Bitcoin block") + the REAL
 *   age of the oldest pending stamp. Never a precise ticking timer.
 */
export function sealEta(summary: OtsQueueSummary, now: number): SealEta {
  const pending = Math.max(0, summary.pendingCount | 0);

  if (pending === 0) {
    return {
      headline:
        summary.provenCount > 0
          ? "All records sealed to Bitcoin — the next seal lands when your next record is created."
          : "No records waiting — a Bitcoin seal is requested the moment you create one.",
      detail: "",
      hasPending: false,
    };
  }

  // Something is waiting. State the TYPICAL window (honest, hedged) + the real oldest-pending age.
  const headline = `Next Bitcoin seal: typically within ~1–2h (confirms on an upcoming Bitcoin block, ~${BTC_AVG_BLOCK_MIN} min apart on average).`;

  let detail: string;
  const stampedAt = summary.oldestPendingStampedAt || 0;
  if (stampedAt > 0 && now >= stampedAt) {
    const age = humanAge(now - stampedAt);
    const label = pending === 1 ? "1 record is" : `${pending} records are`;
    detail = `${label} stamped and awaiting Bitcoin confirmation — oldest waiting ${age}. The in-system record is already final; this is the durable Bitcoin seal catching up.`;
  } else {
    const label = pending === 1 ? "1 record is" : `${pending} records are`;
    detail = `${label} stamped and awaiting Bitcoin confirmation. The in-system record is already final; this is the durable Bitcoin seal catching up.`;
  }

  return { headline, detail, hasPending: true };
}

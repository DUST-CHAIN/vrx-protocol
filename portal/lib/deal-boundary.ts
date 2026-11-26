// the deal-lifecycle boundary CUT (pure, isomorphic — NO fs/server imports, so the /chat CLIENT renderer
// and the SERVER thread readers import the IDENTICAL logic). A direct conversation thread accumulates every deal
// it ever held; a bilateral call-off resets the deal (epoch++, closedAt stamped, "Deal closed" vrx notice
// posted). Every reader — the buyer's collapsed /chat view, the AI desk context, any export/summary — must agree
// on what "the current deal" is, or one reader sees a dead deal's unit/terms the other hides (the AI-sees-more-
// than-the-UI bug class). Centralising the cut here (one function, shared both ways) is what keeps them in lockstep.
//
// The cut is MARKER-ANCHORED, not a closedAt knife-edge: the call-off route stamps closedAt, THEN posts the
// "Deal closed" notice a beat later (its `at` is ≥ closedAt). So the FIRST vrx message at-or-after closedAt IS the
// close — it + everything before it is the old deal; everything after is the current deal. Race-proof (no ms tie-
// break) and copy-agnostic (no text match). closedAt absent (never called off) → nothing archived.

/** The minimal message shape the cut needs. (ChannelMessage satisfies it; the client's DeskMsg does too.) */
export type BoundaryMsg = { from: string; at: number };

// ── Close markers — ONE source of truth ──────────────────────────────────────────────────────────────
// A deal ends two ways, each posting a distinct vrx system marker into the thread. The SERVER (call-off route /
// release ladder) posts these EXACT strings; the CLIENT classifies the archived block by them — sharing the
// constants here means the label can never drift from what was posted. (Prose is fine as the key: these are OUR
// frozen constants, not arbitrary user text.)
export const CALL_OFF_MARKER =
  "──────── Deal closed — no prejudice. You can start fresh anytime; details reset to private. ────────";
export const LAPSE_MARKER =
  "──────── Reservation lapsed — the unit was released back to the market. You can start fresh anytime. ────────";

/** How a closed (archived) deal ended — for the sealed-record label so the buyer knows WHAT came of it, not just
 *  "closed". Derived from the close marker already in the archived thread (no new data, no guessing). */
export type CloseOutcome = "called_off" | "lapsed" | "closed";

/** Classify the archived block's outcome from its messages — the LAST matching close marker wins (the most recent
 *  ending). Falls back to the generic "closed" if no known marker is present (legacy / mid-reset). */
export function classifyCloseOutcome(messages: { from: string; text: string }[]): CloseOutcome {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.from !== "vrx") continue;
    if (m.text === LAPSE_MARKER || /Reservation lapsed/.test(m.text)) return "lapsed";
    if (m.text === CALL_OFF_MARKER || /Deal closed/.test(m.text)) return "called_off";
  }
  return "closed";
}

/** The buyer-facing label for a close outcome (the sealed-record header + collapsed toggle). */
export function closeOutcomeLabel(outcome: CloseOutcome): string {
  return outcome === "lapsed"
    ? "Reservation lapsed — unit released"
    : outcome === "called_off"
      ? "Called off — no deal"
      : "Closed deal";
}

/**
 * The index of the LAST message belonging to the CLOSED (prior) deal, given the last-reset `closedAt`. Messages
 * at index > the result are the CURRENT deal. Returns -1 when nothing is archived (never called off, or the
 * closing notice hasn't landed yet and no later message exists). Pure — safe in a client bundle.
 */
export function callOffBoundaryIndex(messages: BoundaryMsg[], closedAt: number | null | undefined): number {
  if (closedAt == null) return -1;
  const byNotice = messages.findIndex((m) => m.from === "vrx" && m.at >= closedAt);
  if (byNotice >= 0) return byNotice;
  // Notice not in this slice yet (mid-reset) → fall back to the timestamp cut so the archive still forms.
  const firstCurrent = messages.findIndex((m) => m.at > closedAt);
  return firstCurrent < 0 ? -1 : firstCurrent - 1;
}

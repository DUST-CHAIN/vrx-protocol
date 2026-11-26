// POST-DEPOSIT COMPLETION LIFECYCLE (#3, [[vrx-post-deposit-lifecycle-gap]]) — PURE, dependency-light.
//
// The "does the deal actually CLOSE" half of the product. Everything below `ratified` proves reserve → deposit
// → hold; this layer models the states ABOVE it, the ones that turn a reservation into a closed sale:
//
//   reserved → confirmed → deposit_paid → ratified          (the pre-existing ladder — unchanged)
//      → contract_signed   — the paper S&P is signed + scanned back + dev-admin sign-off (binding, not a draft)
//      → in_completion     — installments are being paid down against the schedule (ledger variance applies)
//      → completed         — balance paid in full and/or handover done (the final state)
//
// ── Why a pure module (the "one source of truth" rule) ──────────────────────────────────────────────────────
// The lifecycle STATE is derived from the reservation document's completion stamps + its recorded installment
// payments vs the schedule. We compute it in ONE pure place so the buyer tray, the /api/buyer/purchases feed,
// the owner statement, the AI desk, and the evidence pack all agree — no surface re-implements the ladder.
//
// ── Honesty + demo posture ────────────────────────────────────────────────────────────────────
// Demo-phase: installment payments are RECORDED money FACTS (the in-app $VRX rail or a desk-recorded off-chain
// payment), exactly like the deposit — VRX TRACKS + SEALS the schedule, it is NOT a real-money installment
// processor (that is Track B). `in_completion` vs `completed` is decided by whether the recorded payments cover
// the full scheduled total (within the ledger's $1 tolerance). Never claim "paid in full" from a stamp alone —
// the money has to reconcile.

import type { ReservationDocument, InstallmentPayment } from "./ai-desk/reservation-document";

/** The complete lifecycle ladder — the pre-existing pre-ratified stages PLUS the completion stages. */
export type LifecycleStage =
  | "reserved"
  | "confirmed"
  | "window_lapsed"
  | "deposit_paid"
  | "ratified"
  | "contract_signed"
  | "in_completion"
  | "completed";

/** The pre-ratified stage the money/window state already decides (computed by the route today). The completion
 *  layer only ADDS stages above `ratified`, so we take the base stage in and lift it when the doc carries
 *  completion state. This keeps the existing deposit-window logic as the single owner of the lower ladder. */
export type BaseStage = "reserved" | "confirmed" | "window_lapsed" | "deposit_paid" | "ratified";

/** Σ of recorded post-deposit installment payments (USD). Does NOT include the deposit itself — the deposit is
 *  its own money fact; this is what was paid AFTER it toward the schedule. */
export function installmentsPaidUsd(payments: InstallmentPayment[] | undefined): number {
  if (!payments || payments.length === 0) return 0;
  return payments.reduce((s, p) => s + Math.max(0, Math.round(p.amountUsd)), 0);
}

/**
 * Lift the base (pre-ratified) stage to the full lifecycle stage using the doc's completion state. PURE.
 *
 *   - Not yet ratified → return the base stage unchanged (the completion layer never applies below ratified).
 *   - completedAt set  → "completed".
 *   - contractSignedAt set → "in_completion" if any installments have been recorded, else "contract_signed".
 *     (Signing flips the deal to binding; the first recorded post-deposit payment moves it into active
 *      completion. A signed deal with nothing yet paid past the deposit sits at "contract_signed".)
 *
 * `base` must be one of the pre-ratified stages; when it is "ratified" we consider lifting. For any base below
 * ratified the completion stamps are ignored (they cannot legitimately exist — the mutators enforce ordering —
 * but we stay defensive and never show a completion stage over an unpaid/unconfirmed deal).
 */
export function lifecycleStage(base: BaseStage, doc: Pick<ReservationDocument, "contractSignedAt" | "completedAt" | "installmentPayments">): LifecycleStage {
  if (base !== "ratified") return base; // completion layer only lifts a ratified deal
  if (doc.completedAt) return "completed";
  if (doc.contractSignedAt) {
    return installmentsPaidUsd(doc.installmentPayments) > 0 ? "in_completion" : "contract_signed";
  }
  return "ratified";
}

/** Honest badge copy + a palette KEY per stage (the surface maps the key to its theme colour, so this module
 *  stays dependency-light — no import of lib/theme). The completion stages read as PROGRESS, never as a claim
 *  the paperwork doesn't support. */
export const STAGE_META: Record<LifecycleStage, { label: string; tone: "dim" | "hold" | "danger" | "vetted" | "closed" | "progress" | "done" }> = {
  reserved: { label: "Reserved — confirm to start", tone: "dim" },
  confirmed: { label: "Confirmed — deposit due", tone: "hold" },
  window_lapsed: { label: "Window lapsed — re-confirm", tone: "danger" },
  deposit_paid: { label: "Deposit paid", tone: "vetted" },
  ratified: { label: "Signing date ratified", tone: "closed" },
  contract_signed: { label: "Contract signed", tone: "progress" },
  in_completion: { label: "Completion in progress", tone: "progress" },
  completed: { label: "Completed — sale closed", tone: "done" },
};

/** Is this stage one of the post-deposit COMPLETION stages (above ratified)? Lets a surface decide whether to
 *  show the installment statement / completion progress block. PURE. */
export function isCompletionStage(stage: LifecycleStage): boolean {
  return stage === "contract_signed" || stage === "in_completion" || stage === "completed";
}

// ── Ordering guards (the mutators call these; also exported so a surface can pre-check before offering an action) —

/** May the paper contract be signed? Requires the signing date be ratified (vrxApprovedAt) and not already
 *  signed. The honest twin of mayProceedToLandOffice (which gates the handover on ratification). PURE. */
export function maySignContract(
  doc: Pick<ReservationDocument, "vrxApprovedAt" | "contractSignedAt" | "closedAt">
): { ok: true } | { ok: false; reason: "not_ratified" | "already_signed" | "closed" } {
  if (doc.closedAt) return { ok: false, reason: "closed" };
  if (!doc.vrxApprovedAt) return { ok: false, reason: "not_ratified" };
  if (doc.contractSignedAt) return { ok: false, reason: "already_signed" };
  return { ok: true };
}

/** May the deal be marked COMPLETE? Requires the contract be signed and not already completed. The money
 *  reconciliation (is the full schedule actually paid?) is the CALLER's check via the ledger — this guards the
 *  state-machine ordering only, so a surface can still mark a cash-settled deal complete with the ledger as the
 *  evidence. PURE. */
export function mayComplete(
  doc: Pick<ReservationDocument, "contractSignedAt" | "completedAt" | "closedAt">
): { ok: true } | { ok: false; reason: "not_signed" | "already_completed" | "closed" } {
  if (doc.closedAt) return { ok: false, reason: "closed" };
  if (!doc.contractSignedAt) return { ok: false, reason: "not_signed" };
  if (doc.completedAt) return { ok: false, reason: "already_completed" };
  return { ok: true };
}

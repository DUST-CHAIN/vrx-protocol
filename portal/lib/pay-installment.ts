// PAY-INSTALLMENT — the ONE server-side money path for a buyer to pay their NEXT scheduled installment in $VRX
// (#3b, [[vrx-post-deposit-lifecycle-gap]]). SERVER-ONLY. The completion half of the post-deposit lifecycle:
// where payDepositVrx settles the deposit, THIS pays down the schedule after the contract is signed — advancing
// the deal through `in_completion` and, on the final leg, to `completed`.
//
// It mirrors pay-deposit.ts (the proven model: FX-free whole-USD charge, sufficiency, idempotency, debit buyer→
// developer, logPayment, publish) but with the installment-specific invariants a pre-build adversarial pass found
// (Plan agent):
//
//  1. RECORD-FIRST-THEN-DEBIT (idempotency). An installment has no single `paidVrx` bool, and `nextDue` is a
//     RECOMPUTED value — so two concurrent taps both read "Instalment 3 due" and would BOTH debit. The guard: we
//     record the installment onto the doc FIRST, through the doc's serialized `mutate` with an atomic per-ordinal
//     dedup (`recordInstallmentPayment(..., { once: true })`). A `duplicate` result means another tap already
//     claimed this installment → we return alreadyPaid with NO debit. Only a fresh `recorded` proceeds to charge.
//     If the debit then fails (balance race), we COMPENSATE by removing the just-recorded entry (no money moved,
//     no phantom installment left behind).
//  2. ORDINAL POSITIONALLY from the doc schedule — never parsed from the label, and never keyed on nextDue.kind
//     (which is "schedule", not "instalment", for every doc-driven statement). We walk the doc's own schedule,
//     count /instal/i lines up to the nextDue line, and use that count as the ordinal (0 for a non-instalment leg
//     like on-contract / on-key, identified by label).
//  3. DIRECT buyer→developer, never escrow. Escrow custody is the DEPOSIT's buyer-protection veto window; an
//     installment is a recorded money fact that advances the ledger (demo posture), paid straight to the dev.
//  4. COMPLETE on the ledger's own `owned` predicate (paidToDate + $1 tolerance ≥ scheduledTotal), recomputed from
//     a FRESH read AFTER logPayment, on the SAME basis the buyer statement uses (paymentsForBuyer received,
//     paidToDate confirmedOnly=false) — so the doc stamp and the UI badge flip together.
//
// ── The authz seam (same as pay-deposit) ────────────────────────────────────────────────────────────────────
// This function does NOT authorize — the CALLER proves `account` is the doc's buyer (the route does, via
// requireCaller + a buyer match) before calling here. The money-move is an off-chain ledger transfer today; at V5
// the SAME move becomes a signed on-chain $VRX transfer (only transport + authz change). Keep this seam clean.

import {
  getReservationDocument,
  recordInstallmentPayment,
  removeInstallmentPayment,
  completeReservation,
  type ReservationDocument,
} from "./ai-desk/reservation-document";
import { directConversationId } from "./conversations-direct";
import { computeLedgerStatus } from "./payment-ledger";
import { paymentsForBuyer, paidToDate, logPayment } from "./payment-vault";
import { transfer, spend, balanceOf } from "./vrx-token";
import type { SalePlan } from "./sale-contract";
import { publish } from "./bus";
import { grantTopic } from "./grant-topic";

export type PayInstallmentResult =
  | { ok: true; alreadyPaid: true; line: { label: string; amountUsd: number } }
  | {
      ok: true;
      alreadyPaid: false;
      line: { label: string; amountUsd: number; ordinal: number };
      amountVrx: number;
      balanceVrx: number;
      paidTo: string;
      completed: boolean;
    }
  | { ok: false; status: 404 | 409; error: string; balanceVrx?: number; amountVrx?: number };

const lc = (s: string) => s.trim().toLowerCase();

/** The next-due schedule line resolved POSITIONALLY — immune to duplicate labels. Walks the doc's own
 *  schedule accumulating due amounts (the SAME rule the ledger's nextDue uses: the first line whose cumulative-due
 *  exceeds paid-to-date within the $1 tolerance), and returns that line's identity + its 1-based instalment ordinal
 *  (counting /instal/i lines up to it; 0 for a non-instalment leg). We resolve by POSITION, not by matching the
 *  ledger's nextDue label, so two identical schedule rows can't make us lock/charge the wrong line (the adversarial
 *  pass's duplicate-label hazard). `paid` is the buyer's paid-to-date on the SAME basis the ledger was computed. */
const PAY_TOLERANCE_USD = 1; // mirror payment-ledger's TOLERANCE_USD so our nextDue position matches the ledger's
function nextDueLinePositional(
  schedule: SalePlan["schedule"],
  paid: number,
): { label: string; dueUsd: number; ordinal: number } | null {
  if (!Array.isArray(schedule)) return null;
  let cum = 0;
  let instOrd = 0;
  for (const s of schedule) {
    if (typeof s.amountUsd !== "number" || s.amountUsd <= 0) continue;
    const isInst = /instal/i.test(s.label);
    if (isInst) instOrd++;
    cum += s.amountUsd;
    // The first line whose cumulative due is NOT yet covered by paid (within tolerance) is the next due line —
    // exactly computeLedgerStatus's nextDue rule, resolved by position so duplicate labels can't misfire.
    if (cum > paid + PAY_TOLERANCE_USD) {
      return { label: s.label, dueUsd: Math.round(s.amountUsd), ordinal: isInst ? instOrd : 0 };
    }
  }
  return null;
}

/**
 * Pay buyer `account`'s NEXT due scheduled installment on (building, unit) in $VRX, to the developer. The CALLER
 * must have proven `account` is the deal's buyer. Returns a typed result the route maps to HTTP; never throws for
 * an expected money condition. The amount is SERVER-derived from the ledger's nextDue — never client-sent.
 */
export async function payInstallmentVrx(account: string, building: string, unit: string): Promise<PayInstallmentResult> {
  const conversationId = directConversationId(account, building);
  const doc = await getReservationDocument(conversationId, unit);
  if (!doc) return { ok: false, status: 404, error: "no reservation to pay against" };

  // Unit-assert (multi-unit-same-building guard): the resolved doc MUST be this exact unit/building, else a
  // sibling unit's money could land here. getReservationDocument(…, unit) already keys on unit, but assert loudly.
  if (lc(doc.building) !== lc(building) || lc(doc.unit) !== lc(unit)) {
    return { ok: false, status: 404, error: "reservation does not match unit" };
  }
  if (doc.closedAt) return { ok: false, status: 409, error: "this reservation is closed" };
  if (!doc.contractSignedAt) return { ok: false, status: 409, error: "the contract must be signed before paying installments" };

  // ── Compute the ledger over the buyer's CURRENT paid-to-date (same basis as the statement) → the next due line.
  const records = await paymentsForBuyer(account); // "received" side — exactly what app/api/payments reads
  const unitRecs = records.filter((r) => lc(r.buildingId) === lc(building) && lc(r.unitId) === lc(unit));
  const paid = paidToDate(unitRecs, false);
  const plan: SalePlan = { priceUsd: doc.priceUsd, depositUsd: doc.depositUsd, schedule: doc.schedule };
  const ledger = computeLedgerStatus(plan, paid, { priceUsd: doc.priceUsd });
  if (!ledger.nextDue) return { ok: false, status: 409, error: "nothing left to pay — this plan is settled" };

  // Resolve the next-due line POSITIONALLY from the doc's own schedule (duplicate-label-safe — adversarial pass).
  // This agrees with ledger.nextDue on a well-formed plan but never mis-identifies the line on duplicate labels.
  const nextDue = nextDueLinePositional(doc.schedule, paid);
  if (!nextDue) return { ok: false, status: 409, error: "nothing left to pay — this plan is settled" };

  const amountVrx = Math.max(0, Math.round(nextDue.dueUsd));
  if (amountVrx <= 0) return { ok: false, status: 409, error: "the next line is not payable" };
  const ordinal = nextDue.ordinal;

  // Sufficiency pre-check for a clean result (the debit also throws on insufficient — belt-and-suspenders).
  const bal = await balanceOf(account);
  if (bal < amountVrx) return { ok: false, status: 409, error: "insufficient $VRX balance", balanceVrx: bal, amountVrx };

  // ── (1) RECORD FIRST — the atomic idempotency lock. A concurrent duplicate returns `duplicate` → no debit. ──
  const rec = await recordInstallmentPayment(
    conversationId,
    { ordinal, label: nextDue.label, amountUsd: amountVrx, method: "vrx" },
    unit,
    { once: true },
  );
  if (!rec.ok) {
    // not_found / not_signed / closed / invalid_amount — map to the honest HTTP condition.
    const status = rec.status === "not_found" ? 404 : 409;
    return { ok: false, status, error: `cannot record installment (${rec.status})` };
  }
  if (rec.status === "duplicate") {
    // Another tap already claimed this installment — idempotent no-op, NO second debit.
    return { ok: true, alreadyPaid: true, line: { label: nextDue.label, amountUsd: amountVrx } };
  }

  // ── (2) THE DEBIT — buyer → developer (direct; treasury fallback only if no distinct dev). On failure we
  //        COMPENSATE: remove the record we just wrote, so no phantom installment survives an un-charged pay. ──
  const devAccount = typeof doc.developer === "string" ? doc.developer.trim() : "";
  const payToDev = Boolean(devAccount) && lc(devAccount) !== lc(account);
  const paidTo = payToDev ? devAccount : "vrx-treasury.vrx";
  let newBalance: number;
  try {
    if (payToDev) {
      const res = await transfer(account, devAccount, amountVrx, `instalment on unit ${unit}`);
      newBalance = res.fromBalance;
    } else {
      newBalance = await spend(account, amountVrx, `instalment on unit ${unit}`);
    }
  } catch {
    // Lost the balance race (another debit drained it between the check and here) → undo the record, charge nothing.
    await removeInstallmentPayment(conversationId, { ordinal, label: nextDue.label }, unit).catch(() => {});
    return { ok: false, status: 409, error: "insufficient $VRX balance" };
  }

  // ── File the self-proving in_app payment record (so the ledger/statement advance). Best-effort: the money and
  //    the doc record are already truth; a vault hiccup must not swallow the charge.
  try {
    await logPayment({
      developer: devAccount || "vrx-treasury.vrx",
      buildingId: building,
      unitId: unit,
      buyer: account,
      amountUsd: amountVrx,
      paidAt: Date.now(),
      method: "other",
      note: `instalment paid in $VRX (in-app self-pay)${ordinal > 0 ? ` — instalment ${ordinal}` : ""}`,
      rail: "in_app",
    });
  } catch {
    /* the doc record + the debit are authoritative; the vault record is best-effort evidence */
  }

  // ── (4) COMPLETE? Recompute paid-to-date from a FRESH read on the SAME basis, and if the schedule now
  //        reconciles (owned predicate: paid + $1 ≥ total), stamp the deal completed. completeReservation is
  //        idempotent + guards ordering (signed, not already complete). The money reconciliation is OUR job. ──
  let completed = false;
  try {
    const freshRecords = await paymentsForBuyer(account);
    const freshUnit = freshRecords.filter((r) => lc(r.buildingId) === lc(building) && lc(r.unitId) === lc(unit));
    const freshPaid = paidToDate(freshUnit, false);
    const freshLedger = computeLedgerStatus(plan, freshPaid, { priceUsd: doc.priceUsd });
    const owned = freshLedger.scheduledTotalUsd > 0 && freshLedger.paidToDateUsd + 1 >= freshLedger.scheduledTotalUsd;
    if (owned) {
      const done = await completeReservation(conversationId, unit);
      completed = Boolean(done?.completedAt);
    }
  } catch {
    /* completion is a stamp over truth already recorded; a hiccup just leaves the deal in_completion (honest) */
  }

  // Nudge the buyer's own surface so the new paid line + balance + stage appear live.
  publish(grantTopic(account));
  return {
    ok: true,
    alreadyPaid: false,
    line: { label: nextDue.label, amountUsd: amountVrx, ordinal },
    amountVrx,
    balanceVrx: newBalance,
    paidTo,
    completed,
  };
}

export type { ReservationDocument };

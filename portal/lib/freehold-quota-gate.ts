// FOREIGN-FREEHOLD QUOTA — THE HARD SERVER GATE (D-). SERVER-ONLY.
//
// ── Why this exists ──────────────────────────────────────────────────────────────────────────────────────
// Thai condominium law caps FOREIGN freehold ownership at 49% of a building's total sellable floor area (m²);
// a sale past the cap is void/unregistrable at the Land Office. Until now VRX enforced the cap ONLY in the
// agent UI grid (grey-out + a disabled Reserve button — lib/freehold.bookableForBuyer, called in React). The
// server hold/deposit path did NOT re-check it, so the AI desk and any raw API call could reserve a foreign-
// freehold unit PAST the cap (the "does the AI desk know it / is it gated at sell time?" finding). This
// module is the ONE server-side gate every reserve path shares — UI, AI desk, raw API — so the cap is a real
// enforcement, not a client-side grey-out (: "quota is serious, we can't just hop over it").
//
// ── The consumption model (: #2 with #3's cross-check) ─────────────────────────────────────────
// Committed foreign m² = the developer's BASELINE (building.foreignCommittedSqm — their off-platform/Land-Office
// running total, hand-maintained) PLUS the LIVE sum of this system's active foreign-freehold holds
// (unit-holds.foreignCommittedSqmLive). Additive: the baseline is the off-ledger floor (sales closed off-
// platform), the live sum is what OUR reserves add on top. No double-count — when an on-platform hold later
// closes at the Land Office the developer rolls it into the baseline and the hold releases (net zero). The live
// half can't drift (it's derived from the live hold set, not a stored counter).
//
// ── What it gates ────────────────────────────────────────────────────────────────────────────────────────
// Only the FOREIGN FREEHOLD bucket consumes the cap. company / private buyers are never quota-limited → always
// pass (subject to availability, checked elsewhere). A quota-less building (no sellableSqm configured) → the
// whole layer is inert → always pass. An UNRESOLVED buyer type on a quota building (no choice made yet) → the
// caller must ASK first — the gate returns needs_choice, never a silent pass (fail-closed toward the cap).
//
// ── Privacy ─────────────────────────────────────────────────────────────────────────────────────────
// Reads only neutral m² figures + the opaque bucket flag. No PII, no price, nothing on-chain. Pure of the chain.

import type { Building, Unit } from "./catalog-client";
import type { BuyerType } from "./freehold";
import { freeholdQuota, unitSqm, buyerConsumesQuota } from "./freehold";
import { foreignCommittedSqmLive } from "./ai-desk/unit-holds";

// ── THE CONSERVATION LAW (the pure logic the gate enforces) ──────────────────────────────────────────────
// The foreign band is a fixed capacity; every m² of it is in exactly ONE state, and the buckets are DISJOINT:
//
//   foreignCap  =  (developer baseline: sold-off-platform + off-market-allocated)   [building.foreignCommittedSqm]
//              +  (live on-platform foreign-freehold holds, NOT yet in the baseline)[foreignCommittedSqmLive]
//              +  foreignAvailable
//
// Disjointness is the invariant that makes the gate correct: a unit on an active hold is NOT yet in the
// developer's baseline (it enters the baseline only when it closes/transfers, at which point the hold releases —
// net zero). If the two overlap we over-count and wrongly refuse a valid sale; if they gap we leak past 49%. We
// cannot PROVE in code that a developer's hand-baseline excludes a held unit, so we instead (a) surface the total
// committed so a human can reconcile, and (b) FLAG an over-commit (committed > cap) as inconsistent data rather
// than silently clamping it away. Demo data is re-seeded so baseline ∩ holds = ∅ (never special-cased around).

/** The gate outcome. `ok:true` ⇒ the reserve may proceed (quota-wise). `ok:false` carries a typed reason the
 *  caller renders honestly:
 *   - "quota_full"   — a foreign-freehold reserve, but the unit's m² won't fit the remaining foreign band.
 *   - "needs_choice" — a quota building and the buyer hasn't chosen an ownership bucket yet (ask first). */
export type QuotaGateResult =
  | { ok: true; reason: "not_quota" | "not_foreign" | "fits"; availableSqm: number }
  | { ok: false; reason: "quota_full"; neededSqm: number; availableSqm: number }
  | { ok: false; reason: "needs_choice" };

/** A pure accounting view of the foreign band for one building — the conservation law made explicit, for the
 *  gate, the developer alert, and the tests. `inconsistent` is true when the declared commitments EXCEED the cap
 *  (committed > capSqm): the data is self-contradictory (baseline over-declared, or holds that shouldn't exist)
 *  and a human must reconcile — the gate still fails CLOSED (available clamps to 0) but never hides the signal. */
export type ForeignBandAccounting = {
  capSqm: number;
  /** Developer-maintained baseline: sold-off-platform + off-market-allocated (building.foreignCommittedSqm). */
  baselineSqm: number;
  /** Live on-platform foreign-freehold holds (derived; disjoint from the baseline). */
  liveHeldSqm: number;
  /** baselineSqm + liveHeldSqm (the total consumed). */
  committedSqm: number;
  /** max(0, cap − committed) — what a new foreign reserve may still take. */
  availableSqm: number;
  /** committed > cap → the declared data is impossible; reconcile. available is still a safe 0. */
  inconsistent: boolean;
};

/** Build the accounting view (pure). Clamps every figure to a sane non-negative range so malformed data can
 *  never produce a negative band or a false pass — the math guards live here, one place, provable in tests. */
export function foreignBandAccounting(
  capSqm: number,
  baselineSqm: number,
  liveHeldSqm: number
): ForeignBandAccounting {
  const cap = Math.max(0, capSqm);
  const baseline = Math.max(0, baselineSqm);
  const live = Math.max(0, liveHeldSqm);
  const committed = baseline + live;
  return {
    capSqm: cap,
    baselineSqm: baseline,
    liveHeldSqm: live,
    committedSqm: committed,
    availableSqm: Math.max(0, cap - committed),
    inconsistent: committed > cap,
  };
}

/** Pure core: given the building, the unit, the chosen buyer type (or null = unresolved), and the live-derived
 *  foreign-committed m² from active holds, decide whether this reserve may proceed quota-wise. Separated from the
 *  store read so it is trivially unit-testable with hand-built figures. */
export function quotaGateDecision(
  building: Building,
  unit: Unit,
  buyerType: BuyerType | null,
  liveCommittedSqm: number
): QuotaGateResult {
  const q = freeholdQuota(building);
  // Quota-less building → the layer is inert; nothing to gate.
  if (!q.enabled) return { ok: true, reason: "not_quota", availableSqm: Infinity };

  // A quota building but no ownership choice yet → the caller must ASK before completing (fail-closed).
  if (!buyerType) return { ok: false, reason: "needs_choice" };

  // company / private never consume the foreign band → always pass the quota check.
  if (!buyerConsumesQuota(buyerType)) return { ok: true, reason: "not_foreign", availableSqm: Infinity };

  // FOREIGN FREEHOLD — the only quota-consuming bucket. The accounting view carries the math guards:
  // q.foreign.committedSqm is the developer BASELINE (sold-off-platform + off-market-allocated); the live sum is
  // this system's active foreign holds (disjoint). available = max(0, cap − baseline − live). An over-commit is
  // clamped to a safe 0 (fail-closed) and flagged `inconsistent` for the developer, never a silent false pass.
  const band = foreignBandAccounting(q.foreign.capSqm, q.foreign.committedSqm, liveCommittedSqm);
  const neededSqm = unitSqm(unit);

  if (neededSqm <= band.availableSqm) return { ok: true, reason: "fits", availableSqm: band.availableSqm };
  return { ok: false, reason: "quota_full", neededSqm, availableSqm: band.availableSqm };
}

/**
 * The live gate the reserve path calls: resolves the live-committed figure from the active hold set, then runs
 * the pure decision. `asOf` pins the moment for tests/replay (defaults to now). Pass the building + unit the
 * caller already resolved, and the buyer's chosen bucket (null if unresolved → needs_choice).
 */
export async function quotaGateForHold(
  building: Building,
  unit: Unit,
  buyerType: BuyerType | null,
  asOf = Date.now()
): Promise<QuotaGateResult> {
  const q = freeholdQuota(building);
  // Short-circuit the store read for the inert / non-foreign / unresolved cases (no live sum needed).
  if (!q.enabled) return { ok: true, reason: "not_quota", availableSqm: Infinity };
  if (!buyerType) return { ok: false, reason: "needs_choice" };
  if (!buyerConsumesQuota(buyerType)) return { ok: true, reason: "not_foreign", availableSqm: Infinity };
  const liveCommitted = await foreignCommittedSqmLive(building.id, asOf);
  return quotaGateDecision(building, unit, buyerType, liveCommitted);
}

// AI Sales Director — the open_unit ACTION tool (slice 6, the design docs §5). SERVER-ONLY.
// The first STATEFUL tool (the slice-2 query tools are read-only): when the AI decides to HOLD a unit for a deal,
// this resolves the desk, re-checks the unit is actually open, fires the signing SEAM (lib/ai-desk/signing-seam —
// a sealed off-chain soft-hold in the demo, the real vault later), and WRITES the deal sidecar's held/release
// fields. This is where the sidecar finally gets its writer (the §6 foundation from slice 5a comes alive).
//
// ── Gating (defence in depth) ──────────────────────────────────────────────────────────────────────────
// Three gates, fail-closed, before any hold is placed:
//   1. the PERMISSION MATRIX — open_unit is `deny` in base, `allow` only at the book/deposit phases (so the AI
//      can't hold a unit while still browsing). Checked here via can(persona, phase, "open_unit").
//  2. the CONFIG toggle canOpenUnit — the per-action authority switch (default ON per D- flip OFF
//      VRX-root). Passed in by the loop (it reads the live AiDeskConfig). OFF ⇒ the tool PROPOSES, never holds.
//   3. AVAILABILITY — the unit must be on-market/bookable AND not already soft-held by another live deal. We
//      never hold a unit that's taken (the cheap, definitive negative).
// Because the hold is autonomous (canOpenUnit ON), the slice-7 auto-release timers are the mandatory safety net
// — a mistaken hold self-frees (the signing seam stamps an L1 2h window; the timer escalates/releases).
//
// Pure of the LLM transport; reads the catalog (fs) + writes two stores (holds, sidecar). Unit-testable with a
// seeded catalog + a temp cwd.

import { checkAvailability, type ToolScope } from "./query-tools";
import { can } from "./permissions";
import { signGrantExclusive } from "./signing-seam";
import { unitSoftHeld, activeHoldForDeal } from "./unit-holds";
import { upsertSidecar } from "./deal-sidecar";
import { deskDeveloperFor } from "../conversations-direct";
import { bridgeHoldToDirectDeposit } from "./open-unit-bridge";
import { getBuilding } from "../catalog";
import { unitSqm, freeholdQuota, buyerConsumesQuota } from "../freehold";
import { resolveBuyerType } from "../freehold-buyer-type";
import { quotaGateForHold } from "../freehold-quota-gate";
import type { QuotaGuard } from "./unit-holds";
import type { AiDeskConfig } from "./types";
import type { PresentedAuth } from "./signing-vault";

/** The scope an ACTION tool needs beyond the read-only ToolScope: the deal id (to key the hold + sidecar) and
 *  the live canOpenUnit toggle (the config authority the loop reads). The buildingId/persona/phase come from the
 *  base ToolScope. Kept separate so the read-only query tools stay free of action concerns. */
export type ActionScope = ToolScope & {
  /** The deal/conversation id — the hold + sidecar key (DeskContext.conversationId). */
  dealId: string;
  /** The live per-action authority: may the AI hold a unit autonomously? (cfg.canOpenUnit). */
  canOpenUnit: boolean;
  /** The signing posture (slice 9, cfg.signingPosture). Omitted ⇒ "soft_hold" (the stub). When "vault",
   *  a hold requires a one-time human `authorization` below; without it the outcome is "needs_authorization". */
  signingPosture?: AiDeskConfig["signingPosture"];
  /** The one-time human authorization to present to the vault (posture "vault" only). */
  authorization?: PresentedAuth;
  /** Optional "now" hook for tests/replay — the hold window is relative to it. */
  asOf?: number;
};

export type OpenUnitOutcome =
  | { ok: true; outcome: "held"; unitId: string; releaseAt: number; onChain: boolean; authorized: boolean; bridged: boolean }
  | { ok: true; outcome: "propose"; unitId: string; reason: "toggle_off" }
  // The vault posture refused the signature (slice 9). The AI asks a human for the one-time approval and holds
  // nothing. `reason` distinguishes "none presented" from a presented-but-invalid one (so the reply is honest).
  | { ok: true; outcome: "needs_authorization"; unitId: string; reason: "needs_authorization" | "scope_mismatch" | "used" | "expired" | "revoked" }
  // D- — the foreign-freehold quota gate needs the buyer's OWNERSHIP CHOICE before a quota-building reserve
  // can complete, but none has been recorded yet. The AI must ASK (Freehold / Company / Private) and record it on
  // the deal, then retry. No hold placed. Carries the available foreign m² so the desk can frame the choice.
  | { ok: true; outcome: "needs_buyer_type"; unitId: string; reason: "needs_choice" }
  // D- — a FOREIGN-FREEHOLD reserve the 49% band can't fit. The AI routes the buyer to a Company/Private
  // structure or a unit that fits. No hold placed. neededSqm/availableSqm let the desk explain honestly.
  | { ok: false; outcome: "denied"; reason: "quota_full"; neededSqm: number; availableSqm: number }
  | { ok: false; outcome: "denied"; reason: "matrix" | "unavailable" | "already_held" | "no_desk" | "no_unit" };

/**
 * Attempt to open (hold) a unit for a deal. Runs the three gates, then fires the signing seam + writes the
 * sidecar. Returns a structured outcome the dispatcher renders for the model:
 *   held     — the soft-hold is placed; the sidecar now carries heldUnitId/releaseAt; the AI confirms + the
 *              timers will free it if the deal stalls.
 *   propose  — canOpenUnit is OFF: the AI must ASK a human to hold (the design's propose-only posture); no hold.
 *   denied   — a gate refused (matrix/availability/resolution); the AI answers honestly, never confabulates a hold.
 */
export async function openUnit(scope: ActionScope, args: { unitId: string }): Promise<OpenUnitOutcome> {
  const unitId = (args.unitId ?? "").trim();
  if (!unitId) return { ok: false, outcome: "denied", reason: "no_unit" };

  // Gate 1 — the permission matrix (phase-gated: only at book/deposit).
  if (can(scope.persona, scope.phase, "open_unit") !== "allow") {
    return { ok: false, outcome: "denied", reason: "matrix" };
  }

  // Gate 2 — the config authority. OFF ⇒ propose-only (the AI asks a human to hold), never an autonomous hold.
  if (!scope.canOpenUnit) {
    return { ok: true, outcome: "propose", unitId, reason: "toggle_off" };
  }

  // Gate 3a — the unit must be bookable (reuses the slice-2 availability tool — the real/chain-aware check).
  const avail = await checkAvailability(scope, { unitId });
  if (!avail.ok) return { ok: false, outcome: "denied", reason: "matrix" }; // matrix denied inventory → treat as denied
  if (avail.data === "unavailable") return { ok: false, outcome: "denied", reason: "unavailable" };
  // "unknown" (building unresolved) OR "not_in_building" (cross-building / typo) → there is no such unit
  // here to hold. Both map to no_unit so a held claim is never made for a unit this development doesn't own.
  if (avail.data === "unknown" || avail.data === "not_in_building") return { ok: false, outcome: "denied", reason: "no_unit" };

  // Gate 3b — not already soft-held by ANOTHER live deal (don't double-hold). A re-hold by THIS deal is fine
  // (placeHold is idempotent/supersedes); we only block a unit a different deal currently holds.
  const asOf = Number.isFinite(scope.asOf) && (scope.asOf as number) > 0 ? (scope.asOf as number) : Date.now();
  if (await unitSoftHeld(scope.buildingId, unitId, asOf)) {
    const mine = await activeHoldForDeal(scope.dealId);
    const heldByMe = mine && !mine.released && mine.unitId.toLowerCase() === unitId.toLowerCase() && mine.buildingId.toLowerCase() === scope.buildingId.toLowerCase();
    if (!heldByMe) return { ok: false, outcome: "denied", reason: "already_held" };
  }

  // Gate 3c — THE FOREIGN-FREEHOLD QUOTA (D-). For a quota building, a FOREIGN-FREEHOLD reserve may only
  // proceed if the 49% band still fits this unit's m². This is the SERVER enforcement the UI grey-out shadowed:
  // the AI desk (and any raw API path) hit it here, so a foreign buyer can't be sold past the legal cap. The
  // buyer's ownership CHOICE is resolved from the deal (never inferred from nationality); if none
  // has been made on a quota building, we return needs_buyer_type so the AI ASKS before holding. A quota-less
  // building / company / private → the gate passes through (reason not_quota / not_foreign). We also capture the
  // resolved bucket + unit m² to attest onto the hold (so the quota is derivable live — Gate 3c of the band law).
  const building = await getBuilding(scope.buildingId);
  const unit = building?.inventory?.find((u) => u.id.toLowerCase() === unitId.toLowerCase()) ?? null;
  let heldBuyerType: "freehold" | "company" | "private" | undefined;
  let heldSqm: number | undefined;
  let quotaGuard: QuotaGuard | undefined;
  if (building && unit) {
    const resolved = await resolveBuyerType(scope.dealId);
    const gate = await quotaGateForHold(building, unit, resolved.buyerType ?? null, asOf);
    if (!gate.ok && gate.reason === "needs_choice") {
      return { ok: true, outcome: "needs_buyer_type", unitId, reason: "needs_choice" };
    }
    if (!gate.ok && gate.reason === "quota_full") {
      return { ok: false, outcome: "denied", reason: "quota_full", neededSqm: gate.neededSqm, availableSqm: gate.availableSqm };
    }
    // Passed (fits / not_foreign / not_quota) — carry the attested bucket + size onto the hold when resolved.
    heldBuyerType = resolved.buyerType;
    heldSqm = unitSqm(unit);
    // Build the ATOMIC quota guard for a FOREIGN-FREEHOLD reserve on a quota building, so placeHold re-checks the
    // cap INSIDE its write lock (closing the concurrent-reserve race the gate read above can't — Finding 1). The
    // gate above is the fast-path/UX check; THIS is the authoritative lock (same posture as Gate 3b vs placeHold).
    const q = freeholdQuota(building);
    if (q.enabled && resolved.buyerType && buyerConsumesQuota(resolved.buyerType)) {
      quotaGuard = { capSqm: q.foreign.capSqm, baselineSqm: q.foreign.committedSqm, neededSqm: unitSqm(unit) };
    }
  }

  // Resolve the desk the hold is signed as (the real flow's deskDeveloperFor — the same authority).
  const desk = await deskDeveloperFor(scope.buildingId);
  if (!desk) return { ok: false, outcome: "denied", reason: "no_desk" };

  // Fire the signing seam. STUB posture: a sealed off-chain soft-hold with an L1 window. VAULT posture (slice 9):
  // the seam first requires a one-time human authorization scoped to this unit+deal; without a valid one it
  // refuses and NO hold is placed (we surface "needs_authorization" and leave the sidecar's hold fields alone).
  const grant = await signGrantExclusive({
    dealId: scope.dealId,
    desk,
    buildingId: scope.buildingId,
    unitId,
    asOf,
    posture: scope.signingPosture,
    authorization: scope.authorization,
    // D- — attest the chosen bucket + m² onto the hold so the foreign quota is derivable live, and the atomic
    // quota guard so the cap is re-checked inside the write lock (Finding 1).
    buyerType: heldBuyerType,
    sqm: heldSqm,
    quotaGuard,
  });
  if (!grant.ok) {
    // the ATOMIC exclusivity lock rejected a concurrent-race loser: another live deal grabbed this unit
    // between Gate 3b's (racy, fast-path) read and the serialized write. This is the AUTHORITATIVE denial, so
    // surface it exactly like Gate 3b's "already_held" (a denied outcome, NOT a vault authorization prompt).
    if (grant.reason === "already_held") return { ok: false, outcome: "denied", reason: "already_held" };
    // D- — the ATOMIC quota lock rejected a concurrent foreign reserve that would exceed the band (the race
    // loser the Gate 3c read above couldn't catch). Surface it exactly like the gate's quota_full denial.
    if (grant.reason === "quota_full") return { ok: false, outcome: "denied", reason: "quota_full", neededSqm: grant.neededSqm ?? 0, availableSqm: grant.availableSqm ?? 0 };
    // The vault declined — the AI must obtain a one-time human approval. No hold, no sidecar hold-write.
    return { ok: true, outcome: "needs_authorization", unitId, reason: grant.reason };
  }

  // Write the sidecar: this deal now HOLDS this unit, with the auto-release anchor + level L1. The sidecar is
  // the AI's working memory (slice 5a); open_unit is its first writer. counterparty is buyer|agent (matrix
  // persona agency isn't a wired lane — see decide.personaOf), so narrow it for the sidecar's type.
  const counterparty: "buyer" | "agent" = scope.persona === "agent" ? "agent" : "buyer";
  await upsertSidecar(scope.dealId, scope.buildingId, counterparty, {
    phase: scope.phase,
    focusUnitId: unitId,
    heldUnitId: unitId,
    releaseAt: grant.releaseAt,
    releaseLevel: "l1",
    releaseWarned: false,
  });

  //  (D-): BRIDGE the soft-hold into the buyer's direct-deposit rail so "Pay deposit with $VRX" +
  // materialize + the S&P contract light up automatically after an AI hold (the two rails were separate — the AI
  // held a unit the buyer had NOTHING to pay against). Buyer-only, best-effort: a bridge gap (not eligible / no
  // house org / amount unset) NEVER fails the hold — the soft-hold is the source of truth; the pay button simply
  // doesn't appear until the gap is closed. Mirrors the operator `record`+`hold` route's gates server-side.
  const bridge = await bridgeHoldToDirectDeposit({
    dealId: scope.dealId,
    buildingId: scope.buildingId,
    unitId,
    holdUntilMs: grant.releaseAt,
    persona: scope.persona,
  });
  // a bridge GAP (the typed reason, not just an exception) means the hold landed but the buyer has no
  // payable deposit (the exact class of bug). Log the reason so the local drive / live demo can see WHY the
  // "Pay deposit" rail didn't light, instead of a silent miss. The hold still stands (best-effort by design).
  if (!bridge.bridged) {
    console.warn(`[vrx][bridge] hold ${unitId} NOT mirrored to direct-deposit — reason=${bridge.reason}`);
  }

  return { ok: true, outcome: "held", unitId, releaseAt: grant.releaseAt, onChain: grant.onChain, authorized: grant.authorized, bridged: bridge.bridged };
}

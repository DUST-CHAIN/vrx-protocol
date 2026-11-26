// FREEHOLD BUYER-TYPE RESOLVER (D-) — SERVER-ONLY. The prerequisite for a HARD foreign-freehold quota
// gate: the server must know WHICH ownership bucket a reserve is for before it can gate on the 49% cap.
//
// ── Why this exists ──────────────────────────────────────────────────────────────────────────────────────
// Until now the BuyerType (freehold / company / private — lib/freehold.ts) was chosen ONLY in the agent/UI
// grid picker (app/agent/page.tsx) and sealed into the booking. Any OTHER path to a hold — the AI desk, a raw
// API call — never picked a type, so the server had NOTHING to gate on and the quota cap was a client-side
// grey-out only (the "does the AI desk know it?" finding). This module gives the hold path a server-side
// resolution of the buyer's chosen type, so the hard gate (lib/freehold-quota-gate) can refuse an over-quota
// foreign-freehold reserve no matter how it arrived.
//
// ── THE OWNERSHIP BUCKET IS THE BUYER'S CHOICE — NOT DERIVED FROM NATIONALITY ───────────────
// Ownership is a property of the SALE the buyer chooses, and it is NOT dictated by nationality. A FOREIGN
// buyer may deliberately take the COMPANY (Thai-company, TC) structure to AVOID consuming the scarce 49% foreign
// freehold band; a local may buy privately. So the type is a real choice (freehold | company | private — the
// the operator catalog contract's F / TC / T codes), made by the buyer:
//   • freehold  — a buyer taking FOREIGN freehold title. The ONLY bucket that consumes the 49% foreign quota.
//   • company   — a Thai-company structure. Not quota-limited.
//   • private   — a local buying in their own name. Not quota-limited.
// We must NEVER infer the bucket from nationality (that would wrongly force a foreign buyer who wants a company
// structure into the quota-consuming bucket). The server's only job is to use the buyer's EXPLICIT choice, and —
// when no choice has been made yet — to REQUIRE one before a quota-building reserve completes (the AI desk asks,
// exactly like the UI makes you pick before the grid). Unknown is NOT a type; it is "ask first".
//
// ── Privacy ─────────────────────────────────────────────────────────────────────────────────────────
// Only the opaque bucket flag ("freehold" | "company" | "private") is used downstream, and only its hash is
// sealed into the booking (consistent with the moat). Nationality is NOT read here and is irrelevant to the
// bucket. This module signs nothing and touches no chain.

import type { BuyerType } from "./freehold";
import { activeSidecarBuyerType } from "./ai-desk/deal-sidecar";

/** The three ownership buckets a buyer may choose (re-exported for callers that only need the choice vocab). */
export const BUYER_TYPE_CHOICES: readonly BuyerType[] = ["freehold", "company", "private"] as const;

/** Narrow an arbitrary string to a valid BuyerType, or null. Used to validate a UI-picked / caller-supplied
 *  choice before it reaches the gate (an invalid string is treated as "no choice", not silently coerced). */
export function asBuyerType(v: string | undefined | null): BuyerType | null {
  const s = (v ?? "").trim().toLowerCase();
  return (BUYER_TYPE_CHOICES as readonly string[]).includes(s) ? (s as BuyerType) : null;
}

/** How the buyer type for a reserve was resolved — surfaced so the gate/desk can act honestly:
 *  - "explicit": the buyer made a choice (UI pick / caller-supplied / a prior choice on the deal).
 *  - "unresolved": NO choice has been made yet → the caller must ASK before a quota-building reserve. The
 *    carried `buyerType` is undefined in this case (there is no safe default — see the header). */
export type BuyerTypeResolution =
  | { resolved: true; buyerType: BuyerType; source: "explicit" }
  | { resolved: false; buyerType: undefined; source: "unresolved" };

/**
 * Resolve the buyer's chosen ownership bucket for a reserve, server-side. Priority:
 *   1. An `explicit` choice the caller already holds (the sealed UI pick, or a known type).
 *   2. A choice previously recorded on the DEAL (the AI desk asked earlier in the conversation and stored it).
 *   3. Otherwise UNRESOLVED — no choice yet. The caller must require the buyer to pick before a quota reserve.
 *
 * NB: nationality is deliberately NOT consulted — the bucket is the buyer's choice, not an inference.
 */
export async function resolveBuyerType(
  dealId: string,
  explicit?: BuyerType | null
): Promise<BuyerTypeResolution> {
  if (explicit) return { resolved: true, buyerType: explicit, source: "explicit" };
  const onDeal = await activeSidecarBuyerType(dealId);
  if (onDeal) return { resolved: true, buyerType: onDeal, source: "explicit" };
  return { resolved: false, buyerType: undefined, source: "unresolved" };
}

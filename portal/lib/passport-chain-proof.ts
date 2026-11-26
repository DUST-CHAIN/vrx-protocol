// PASSPORT CHAIN-PROOF (3a — "make 'against the chain' literal"). PURE, no IO, client+server safe.
//
// ── WHY THIS EXISTS ─────────────────────────────────────────────────────────────────────────────────────────
// The VRX Passport validator (/v/[account]) makes a trust claim. Two of its facts are genuinely DIFFERENT in
// where they come from, and conflating them would over-claim:
//   (1) ROLE / PARTICIPATION  — on-chain REGISTRATION state, read LIVE from the contract (get_owner/node/org/peer
//       via /api/view). A non-null, active registration IS a literal on-chain fact: "this account is registered
//       in this role on the VRX contract, right now, confirmed by a live contract read." This is the thing we can
//       honestly call "confirmed against the chain" — it's a direct view call, not a VRX-store lookup.
//  (2) CURRENT VETTING STATUS (active/revoked) — a VRX OFF-CHAIN record (lib/identity-revocation). By design (
//       the privacy moat) the revocation reason + mutable status live off-chain; they are NOT an on-chain fact.
//       The issuance of the vetting is separately Bitcoin-ANCHORED (hash-only), which proves "vetted as of T" but
//       is not a live chain read either.
//
// Before the validator READ the on-chain roles (for pills) but never surfaced that the read itself is the
// chain-literal confirmation — so "checked against the chain" was implied by the Bitcoin-anchor copy, not made
// literal by the registration read. This module turns the four reads the validator ALREADY performs into an
// explicit, honest "confirmed on-chain" verdict, with a label a surface renders verbatim. No new network call.
//
// ── HONESTY RULE (the whole point) ──────────────────────────────────────────────────────────────────────────
// `onChain === true` ONLY when a live contract read returned a real registration for this account. If every read
// came back null (unregistered) OR the RPC was unreachable, `onChain` is false and the label says so — never
// claim an on-chain confirmation we didn't get. This keeps the validator strictly chain-truthful (the call:
// the validator must never special-case / invent a role; it reflects exactly what the contract returned).

import { resolveRoleFromReads, type Role } from "./role-resolve";

/** The four live on-chain reads the validator performs, plus the account being verified. Mirrors the args of
 *  resolveRoleFromReads so a caller passes the SAME reads it already fetched — no second fan-out. */
export type ChainReads = {
  accountId: string;
  owner: string | null;
  node: unknown;
  org: unknown;
  peer: unknown;
};

/** The chain-proof verdict a surface renders. `onChain` is the literal "a live contract read confirmed this
 *  account's on-chain registration" fact. `role` is the resolved role (so the caller need not resolve twice).
 *  `label` is ready plain-English, honest about what the read did and did NOT establish. */
export type ChainProof = {
  /** True IFF a live contract read returned a real, active registration for this account (role !== unregistered).
   *  False when unregistered OR the reads were unavailable — we never claim a confirmation we didn't get. */
  onChain: boolean;
  role: Role;
  /** A short badge-style label: "Confirmed on-chain" vs "No on-chain registration". */
  badge: string;
  /** A one-line honest explanation of exactly what the live read did establish (for a tooltip / sub-line). */
  detail: string;
};

// Each role's noun phrase WITH its correct article baked in (avoids an "a/an" grammar bug — operator/agency/agent
// all take "an"). Surfaced verbatim in the detail line.
const ROLE_NOUN: Record<Role, string> = {
  owner: "an operator",
  developer: "a developer / node",
  agency: "an agency",
  agent: "an agent",
  unregistered: "a participant",
};

/**
 * Turn the four live on-chain reads into an honest chain-proof verdict.
 *
 * `onChain` is true exactly when resolveRoleFromReads lands on a registered role (owner/developer/agency/agent) —
 * i.e. a live `get_owner`/`get_node`/`get_org`/`get_peer` returned a present, active record for this account. That
 * is the literal "confirmed against the chain" fact. When the account is unregistered (every read null) OR the RPC
 * was unreachable (the caller passes nulls on a failed fetch — indistinguishable from unregistered, and correctly
 * conservative: we DON'T claim a confirmation), `onChain` is false and the label says there's no on-chain
 * registration to confirm. The caller keeps the vetting-status (revoked/active) and Bitcoin-anchor claims SEPARATE
 * — this verdict is ONLY about the live registration read.
 */
export function resolveChainProof(reads: ChainReads): ChainProof {
  const role = resolveRoleFromReads(reads);
  const onChain = role !== "unregistered";
  if (onChain) {
    return {
      onChain: true,
      role,
      badge: "Confirmed on-chain",
      detail: `A live read of the VRX contract confirms this account is registered on-chain as ${ROLE_NOUN[role]}.`,
    };
  }
  return {
    onChain: false,
    role,
    badge: "No on-chain registration",
    detail: "A live read of the VRX contract found no on-chain registration for this account (or the chain could not be reached).",
  };
}

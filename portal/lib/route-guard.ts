"use client";

// Shared route guards — the ONE place the wallet→route access policy lives, so the demo lane and the
// real-wallet product lane are sealed from each other at a single choke point instead of N bespoke per-page
// checks that drift. Built for the wallet/login/role overhaul (docs/_FINDINGS_AND_CLEAN_SEPARATION_PLAN).
//
// TWO PRIMITIVES:
//  • useAuthorityBounce — the VRX authority (contract owner) is NEVER a participant. A real wallet that
//                                  resolves to the on-chain owner is bounced to /root from any participant/buyer
//  surface. Generalizes the buyer owner-bounce (ed52410f) to one reusable hook.
//   • useParticipantGuard(role)  — for /node //agency //agent: the owner-bounce PLUS, for a REAL wallet, enforce the
//                                  ON-CHAIN role and DENY a mismatch. A demo seat keeps today's trust-the-override
//                                  behavior (the sandbox has no chain to register seed actors on). Returns a verdict
//                                  the page consults alongside its own demo rendering — it never fights the demo.
//
// HARD CONSTRAINTS (carried from the brief):
//  • The authority is identified ONLY by on-chain get_owner — NEVER a hardcoded name, NEVER CONTRACT_ID
//     (owner==contract-self is a today-only coincidence). FAIL-SAFE: a failed/unknown owner read NEVER bounces.
//  • /buyer stays OPEN to any wallet (buyer is a STATE not a role) — it gets ONLY the owner-bounce, never a
//     participant role-enforcement. Do NOT role-guard /buyer.
//   • Never act on a transient/resolving role — an RPC blip must not eject a real participant.

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useWallet } from "./wallet";
import { useRole } from "./role";
import { getOwner } from "./vrx";
import type { Role } from "./role-resolve";
// the verdict logic now lives in a DOM-free pure core (lib/participant-guard-resolve) so it can be
// unit-tested exhaustively; this hook is a thin wrapper that reads the live signals + keeps the bounce side-effect.
import { resolveParticipantGuardVerdict, type GuardVerdict } from "./participant-guard-resolve";

/**
 * Is the CONNECTED account the on-chain authority (contract owner)? Resolved from get_owner only, fail-safe:
 * `owner` stays null (→ never the authority) until a read SUCCEEDS, so an RPC blip can't wrongly flag/bounce anyone.
 * Returns { isAuthority, owner } — owner is the resolved owner account id (or null while unknown/failed).
 */
export function useAuthority(): { isAuthority: boolean; owner: string | null } {
  const { accountId, ready, realConnected } = useWallet();
  const [owner, setOwner] = useState<string | null>(null);
  useEffect(() => {
    // null = unknown (read failed) → never bounce on a guess (fail-safe).
    getOwner().then(setOwner).catch(() => setOwner(null));
  }, []);
  // A DEMO SEAT is never the authority even if it "became" the owner seed — the one-browser walkthrough's VRX-root
  // seat is a demo identity, handled by the demo lane, not bounced. Only a REAL wallet whose account id equals the
  // on-chain owner is the authority. (realConnected gates this so a demo owner-seat is untouched; isDemoSeat would
  // be true for it → excluded.) accountId===owner is the deploy-agnostic, name-free authority test.
  const isAuthority = ready && realConnected && !!accountId && !!owner && accountId === owner;
  return { isAuthority, owner };
}

/**
 * The authority (contract owner) is NEVER a participant — bounce a REAL owner wallet off a participant/buyer surface
 * to its own console (/root). Safe to mount on /buyer, /node, /agency, /agent. Fail-safe (never bounces on an unknown
 * owner read). A demo owner-SEAT is NOT bounced (that's the demo lane). Returns `isAuthority` so the page can render a
 * brief "taking you to your console" state instead of a flash of the wrong surface.
 */
export function useAuthorityBounce(): boolean {
  const router = useRouter();
  const { isAuthority } = useAuthority();
  useEffect(() => {
    if (isAuthority) router.replace("/root");
  }, [isAuthority, router]);
  return isAuthority;
}

// GuardVerdict is defined in (and re-exported from) the pure core lib/participant-guard-resolve so the type +
// the decision logic share one home. Re-exported here so existing `@/lib/route-guard` importers are unchanged.
export type { GuardVerdict };

/**
 * Participant route guard for /node //agency //agent. Composes the owner-bounce with REAL-wallet on-chain role
 * enforcement, while leaving the DEMO seat on today's trust-the-override path.
 *
 *   DEMO SEAT (demo UX armed, no real wallet): always "allowed" once signed in — the sandbox has no chain to register
 *     seed actors on, so the demo-role override (role.tsx, isDemoSeat-gated) is the authority. (The page's own
 *     never-demote-in-demo logic still handles the async role flicker; this just never DENIES a demo seat.)
 *   REAL WALLET: the resolver's `role` IS the on-chain role (isDemoSeat is false, so no override can leak in). We
 *     enforce it — role===requiredRole → "allowed"; owner → "bouncing" (to /root); anything else → "denied". We
 *     NEVER decide while `loading` or `role` is still null (transient) → "resolving", so a blip can't eject anyone.
 *
 * @param requiredRole the on-chain role this route belongs to ("developer" | "agency" | "agent").
 */
export function useParticipantGuard(requiredRole: Exclude<Role, "owner" | "unregistered" | null>): GuardVerdict {
  const { accountId, ready, realConnected } = useWallet();
  const { role, loading } = useRole();
  // useAuthorityBounce does TWO things: it returns isAuthority AND fires the router.replace("/root") side-effect
  // for a real owner wallet (the ONLY impure part — kept in the hook, not the pure core). We pass its boolean into
  // the pure verdict so a "bouncing" verdict and the actual redirect stay in lockstep.
  const isAuthority = useAuthorityBounce();

  return resolveParticipantGuardVerdict({
    requiredRole,
    ready,
    accountId,
    realConnected,
    role,
    loading,
    isAuthority,
  });
}

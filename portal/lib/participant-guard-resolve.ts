// PURE PARTICIPANT-GUARD VERDICT — DOM-free, no React, no wallet, no router. Extracted from the
// useParticipantGuard hook (lib/route-guard.ts) so the verdict logic — the client half of the authority/
// participant trust boundary — can be unit-tested EXHAUSTIVELY without rendering React or mocking a wallet.
// Mirrors the role-resolve.ts extraction: the hook stays the single consumer; this module is the single
// source of the decision. route-guard.ts calls this and keeps the ONLY impure part (the router.replace("/root")
// bounce side-effect) in the hook.
//
// ⚠ `isAuthority` is threaded IN as an argument (NOT re-derived here) — exactly as role-resolve.ts takes `owner`
// rather than calling getOwner. That keeps this function pure (no on-chain read) and lets the test drive every
// authority/role/transient combination deterministically. The hook passes the live useAuthority verdict in.
//
// THE PRECEDENCE IS THE SECURITY CONTRACT (assert the ORDER, not just the outcomes):
//   1. not ready / no account        → "resolving"  (decide nothing)
//   2. isAuthority                    → "bouncing"   (the on-chain owner is NEVER a participant — wins before any
//                                                     role logic; the redirect is the hook's side-effect)
//   3. isDemoSeat(realConnected)      → "allowed"    (the demo lane owns identity; seed actors have no chain
//                                                     record — a demo seat is NEVER denied)
//   4. loading / role === null        → "resolving"  (never eject on a transient/RPC-blip role — fail-safe)
//   5. role === requiredRole          → "allowed"    (real wallet, on-chain role matches)
//   6. else                           → "denied"     (real wallet, WRONG on-chain role / unregistered)

import { isDemoSeat } from "./dev-signer-fence";
import type { Role } from "./role-resolve";

export type GuardVerdict = "resolving" | "allowed" | "denied" | "bouncing";

export function resolveParticipantGuardVerdict(args: {
  requiredRole: Exclude<Role, "owner" | "unregistered" | null>;
  ready: boolean;
  accountId: string | null;
  realConnected: boolean;
  role: Role | null;
  loading: boolean;
  isAuthority: boolean;
}): GuardVerdict {
  const { requiredRole, ready, accountId, realConnected, role, loading, isAuthority } = args;

  if (!ready || !accountId) return "resolving";
  if (isAuthority) return "bouncing";

  // DEMO SEAT: never deny — the demo lane owns identity here (seed actors have no chain record).
  if (isDemoSeat(realConnected)) return "allowed";

  // REAL WALLET: enforce the on-chain role. Don't decide on a transient/resolving role (fail-safe).
  if (loading || role === null) return "resolving";
  if (role === requiredRole) return "allowed";
  return "denied";
}

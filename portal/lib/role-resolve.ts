// PURE ROLE RESOLUTION — DOM-free, no React, no wallet, no client-only deps. Extracted from role.tsx so
// server/test/pure code (the passport validator's chain-proof, unit tests) can resolve a role from the four
// on-chain reads WITHOUT dragging the "use client" RoleProvider (and its wallet-selector CSS import, which tsx
// can't parse) into a non-React context. role.tsx re-exports these so existing `@/lib/role` importers are
// unchanged; this module is the single source of the resolver.
//
// ⚠ This is the ONE place the owner/node/org/peer records map to a Role. NEVER nationality/PII-derived — purely
// the on-chain registration state. Precedence: owner > developer(node) > agency(org) > agent(peer) > unregistered.

export type Role = "owner" | "developer" | "agency" | "agent" | "unregistered";

/** A registered record is "active" unless its serde-pinned `a` flag is explicitly false. */
export function activeRecord(rec: unknown): boolean {
  return !!rec && (rec as { a?: boolean }).a !== false;
}

/**
 * PURE role resolver from the four on-chain reads. Shared by the RoleProvider (the holder's own session) and the
 * public passport validator (a stranger's account), so both agree. A record counts only if present AND active.
 * `owner` is the contract owner's account id (a plain string compare), or null if that read failed — this helper
 * takes the SUCCESS path only; the RoleProvider keeps its own failed-read/sticky-cache nuance (F13) around it.
 */
export function resolveRoleFromReads(args: {
  accountId: string;
  owner: string | null;
  node: unknown;
  org: unknown;
  peer: unknown;
}): Role {
  if (args.owner && args.accountId === args.owner) return "owner";
  if (activeRecord(args.node)) return "developer";
  if (activeRecord(args.org)) return "agency";
  if (activeRecord(args.peer)) return "agent";
  return "unregistered";
}

// AI Sales Director — the ONE action registry (#9 UI/UX research follow-on; the design docs).
// SERVER-ONLY (pure data + pure helpers; no fs/transport).
//
// WHY this exists. the constraint on the UI/UX pass: the human UI and the AI's tool-flow must be the SAME
// declared thing, so both are provably in sync. We were ~70% there already — `permissions.ts` is a single
// persona×phase→access matrix and the executors are shared — but the ACTION KINDS were declared TWICE and had
// begun to drift:
//   • the AI emittable set lived in compose-buttons.ts (`EMITTABLE_KINDS`),
//   • the executor's accepted set lived in /api/desk-action (`KNOWN_KINDS`, 2 extra desk-only kinds),
//   • `needsUnit` was inferred inline in the composer, and `allowedRole` inline in the route.
// Adding a kind meant editing several places by hand, with nothing stopping them diverging. THIS file is the
// single source: every kind is declared once with the metadata both sides need, and both derive their lists +
// per-kind facts from here. The build-time coverage test (action-registry.test.ts) fails if they fall out of sync.
//
// This is a PURE EXTRACTION — the derived sets are byte-identical to the old literals (the test pins that), so
// behaviour is unchanged. The advisory enabled/greyed gate stays in compose-buttons.ts (`buttonEnabledState`),
// which this registry references by requiring every emittable kind to have an entry there.

import type { ActionButtonKind } from "./types";

/** Who may fire a kind (resolved from the conversation role in the executor, never claimed by the client):
 *  - "buyer"     — a buyer commit/affordance (reserve/issue/read_sp/pay/confirm): buyer-only.
 *  - "developer" — the VRX/desk honesty role (approve_signing_date): developer-only (buyer can't self-approve).
 *  - "both"      — a negotiation affordance either side may use (propose_signing_date). */
export type AllowedRole = "buyer" | "developer" | "both";

/** The per-kind facts that were previously hard-coded in two places. One entry per ActionButtonKind. */
export type ActionDef = {
  /** May the AI desk autonomously PROPOSE this chip mid-chat? (issue_reservation/approve_signing_date are
   *  desk/VRX-driven affordances the buyer-facing desk never offers as a chip → false.) Mirrors the old
   *  EMITTABLE_KINDS set. A hallucinated/non-emittable kind degrades to nothing, not a mystery chip. */
  emittableByAI: boolean;
  /** Does this kind commit to a CONCRETE unit? Commit kinds need a resolved unit (a chip with no real unit is
   *  the wrong-unit bug class); the building-level reads (view_terms/show_similar) don't. Mirrors the old inline
   *  `kind !== "view_terms" && kind !== "show_similar"` in composeButtons. */
  needsUnit: boolean;
  /** Which conversation role may fire it (the executor's Gate 1). Mirrors the old inline ternary in the route. */
  allowedRole: AllowedRole;
};

/** THE registry — one entry per ActionButtonKind (the Record type makes it exhaustive: a new kind in the union
 *  without an entry here is a compile error). Keep the facts here; the executors read them below. */
export const ACTION_REGISTRY: Record<ActionButtonKind, ActionDef> = {
  reserve:              { emittableByAI: true,  needsUnit: true,  allowedRole: "buyer" },
  issue_reservation:    { emittableByAI: false, needsUnit: true,  allowedRole: "buyer" },
  view_terms:           { emittableByAI: true,  needsUnit: false, allowedRole: "buyer" },
  read_sp:              { emittableByAI: true,  needsUnit: true,  allowedRole: "buyer" },
  pay_deposit:          { emittableByAI: true,  needsUnit: true,  allowedRole: "buyer" },
  show_similar:         { emittableByAI: true,  needsUnit: false, allowedRole: "buyer" },
  confirm_reservation:  { emittableByAI: true,  needsUnit: true,  allowedRole: "buyer" },
  propose_signing_date: { emittableByAI: true,  needsUnit: true,  allowedRole: "both" },
  approve_signing_date: { emittableByAI: false, needsUnit: true,  allowedRole: "developer" },
};

/** Every declared kind (the executor's accepted set). Order follows the registry declaration — pinned equal to
 *  the executor's old KNOWN_KINDS literal by the coverage test. */
export const KNOWN_KINDS = Object.keys(ACTION_REGISTRY) as ActionButtonKind[];

/** The kinds the AI desk may emit as chips. Pinned equal to the composer's old EMITTABLE_KINDS literal. */
export const EMITTABLE_KINDS: readonly ActionButtonKind[] = KNOWN_KINDS.filter((k) => ACTION_REGISTRY[k].emittableByAI);

/** Is `s` a declared kind? (Replaces the two hand-kept `isKind`/`isEmittable` membership checks.) */
export const isKnownKind = (s: unknown): s is ActionButtonKind =>
  typeof s === "string" && Object.prototype.hasOwnProperty.call(ACTION_REGISTRY, s);

/** May the AI emit `s` as a chip? */
export const isEmittableKind = (s: unknown): s is ActionButtonKind =>
  isKnownKind(s) && ACTION_REGISTRY[s].emittableByAI;

/** Does this kind commit to a concrete unit? */
export const kindNeedsUnit = (kind: ActionButtonKind): boolean => ACTION_REGISTRY[kind].needsUnit;

/** Which role may fire this kind (the executor's Gate 1). */
export const allowedRoleForKind = (kind: ActionButtonKind): AllowedRole => ACTION_REGISTRY[kind].allowedRole;

// AI Sales Director — the OFF-CHAIN SOFT-HOLD store (slice 6, the design docs §5).
// SERVER-ONLY, file-backed. The attested record the `signGrantExclusive` SEAM produces when the AI desk opens
// a unit for a deal: "the desk is holding unit U (building B) for deal D until T." It is the DEMO-stage stand-in
// for the real on-chain grant_exclusive (D-) — the real firm-hold is WALLET-SIGNED by a human desk operator
// client-side (api/direct-deposits "never holds a key"), so an autonomous AI hold cannot be on-chain without a
// desk key on the server. So the AI records an OFF-CHAIN SEALED soft-hold here; a human later signs the real
// grant_exclusive to make it firm (the unchanged flow). The auto-release timers (slice 7) free a stalled soft-hold.
//
// ── A attested record (not a new primitive) ────────────────────────────────────────────────────────
// Each soft-hold is the Nth consumer of lib/seal.ts: plaintext (desk/building/unit/deal/window) + a per-record
// secret salt + a sealHash that re-hashes to ✓Vetted. Same spine as offers/receipts/payments — no
// parallel seal. The seal is the desk's attestation: "the desk reserved unit U for deal D until T". UNLIKE the
// sidecar (D- deliberately NOT sealed because it is mutable working state), a soft-hold IS a frozen
// commitment the moment it's made — exactly the thing that SHOULD be sealed (the sidecar only POINTS at it).
//
// ── Grain: at most one ACTIVE hold per deal ─────────────────────────────────────────────────────────────
// A deal holds at most one unit at a time (opening a second supersedes the first — the desk moved the buyer to
// a different unit). Keyed primarily by dealId; the unitId is carried so a release/availability check matches.
// A released hold is kept as a tombstone (`released` set) for audit, like a voided receipt.
//
// ── Privacy ────────────────────────────────────────────────────────────────────────────────────────
// SERVER-ONLY. Neutral account/building/unit ids + a timestamp window — no PII, no price, no terms. The public
// projection strips the salt. This mirrors exclusives-store's opacity (the on-chain mirror it shadows).
//
// ── Machine note ────────────────────────────────────────────────────────────────────────────────────────
// Any SEED .data/ai-unit-holds.json must be written with the Write tool (clean UTF-8/LF) — NEVER a PowerShell
// Set-Content/here-string (BOM + CRLF breaks JSON.parse).

import { promises as fs } from "fs";
import path from "path";
import { randomBytes } from "crypto";
import { digest, newSalt } from "../seal";

const DATA_DIR = path.join(process.cwd(), ".data");
const STORE = path.join(DATA_DIR, "ai-unit-holds.json");

/** The seal domain tag for AI soft-holds (PUBLIC namespace; the SECRET is the per-record salt). */
const HOLD_DOMAIN = "vrx-ai-soft-hold";

/** One off-chain soft-hold the AI desk placed for a deal. */
export type SoftHold = {
  /** Opaque record id. */
  id: string;
  /** The deal/conversation id the hold belongs to (the primary key — one active hold per deal). */
  dealId: string;
  /** The desk developer account the hold is "signed" as (the party the real grant_exclusive would be by). */
  desk: string;
  buildingId: string;
  unitId: string;
  /** The OWNERSHIP BUCKET this hold was placed under (freehold | company | private — D-). Carried so the
   *  foreign-freehold quota can be DERIVED LIVE from active holds (sum the sqm of active "freehold" holds per
   *  building) on top of the developer's off-platform baseline — no separate counter to drift. Absent on legacy
   *  holds / non-quota buildings → treated as not-quota-consuming (the derived-committed sum ignores it). */
  buyerType?: "freehold" | "company" | "private";
  /** The unit's authoritative m² at hold time (lib/freehold.unitSqm). The amount this hold consumes from the
   *  quota side when buyerType === "freehold". Absent → contributes 0 to the derived figure. */
  sqm?: number;
  /** ms epoch the soft-hold was placed. */
  heldAt: number;
  /** ms epoch the hold auto-releases if the deal stalls (the slice-7 timer anchor). */
  releaseAt: number;
  /** RELEASED tombstone (auto-release fired, or the deal closed/moved) — kept for audit, no longer live.
   *  A release does NOT re-seal (the original attestation stays verifiable); it flips this + records who/why. */
  released?: { by: string; reason: string; at: number };
  /** spine: per-record secret salt — NEVER served, NEVER on-chain. */
  salt: string;
  /** SHA-256 over domain|salt|stableStringify(the sealed payload) — the tamper-evident shared truth. */
  sealHash: string;
  /** ms epoch created / last mutated. */
  at: number;
  updatedAt: number;
};

/** The subset of a hold that is SEALED. EXCLUDES salt + sealHash (the seal itself), the mutable
 *  `released` tombstone (a release happens AFTER the attestation and must not invalidate it), and the volatile
 *  `updatedAt`. This is the desk's attestation: "desk D reserved unit U (building B) for deal L until T". */
export type HoldSealInput = {
  dealId: string;
  desk: string;
  buildingId: string;
  unitId: string;
  heldAt: number;
  releaseAt: number;
  /** The ownership bucket + m² the hold attests (D-). OPTIONAL in the seal on purpose: a legacy hold sealed
   *  WITHOUT them omits the keys (JSON.stringify drops undefined) so its digest is byte-identical to before and
   *  still verifies — no re-seal/migration. A hold placed WITH them seals them, so the attestation now reads
   *  "...as a {buyerType} reserve of {sqm} m²". */
  buyerType?: "freehold" | "company" | "private";
  sqm?: number;
};

/** Build the canonical seal payload (stable across reads — same fields every time). buyerType/sqm are included
 *  only when present; stableStringify drops the undefined keys so legacy holds hash identically (back-compat). */
function sealPayload(h: SoftHold): HoldSealInput {
  return {
    dealId: h.dealId,
    desk: h.desk,
    buildingId: h.buildingId,
    unitId: h.unitId,
    heldAt: h.heldAt,
    releaseAt: h.releaseAt,
    buyerType: h.buyerType,
    sqm: h.sqm,
  };
}

/** Hash a hold's canonical payload with the hold domain + the record's salt → hex digest. */
export function holdDigest(h: SoftHold): string {
  return digest(sealPayload(h) as unknown as Record<string, unknown>, HOLD_DOMAIN, h.salt);
}

/** The ✓ Vetted check: the stored plaintext + salt re-hash to the stored sealHash. false = tampered/lost-salt. */
export function verifyHold(h: SoftHold): boolean {
  if (!h.salt || !h.sealHash) return false;
  return holdDigest(h) === h.sealHash;
}

// ── Store IO (mirrors vrx-receipts.ts: serialized via a promise chain so concurrent writes can't clobber) ──
let chain: Promise<unknown> = Promise.resolve();
function mutate<T>(fn: (list: SoftHold[]) => Promise<{ next: SoftHold[]; ret: T }>): Promise<T> {
  const run = chain.then(async () => {
    const list = await readAll();
    const { next, ret } = await fn(list);
    await writeAll(next);
    return ret;
  });
  chain = run.catch(() => {});
  return run as Promise<T>;
}

async function readAll(): Promise<SoftHold[]> {
  try {
    const raw = await fs.readFile(STORE, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SoftHold[]) : [];
  } catch {
    return [];
  }
}

async function writeAll(list: SoftHold[]): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(STORE, JSON.stringify(list, null, 2), "utf8");
}

const lc = (s: string) => s.trim().toLowerCase();

/** Input to place a soft-hold. The caller (the signing seam) supplies the desk + resolved window. */
export type PlaceHoldInput = {
  dealId: string;
  desk: string;
  buildingId: string;
  unitId: string;
  /** ms epoch the hold auto-releases (the L1 anchor the signing seam computes). */
  releaseAt: number;
  /** Optional explicit held-at (defaults to now) — lets a test or a replay pin the moment. */
  heldAt?: number;
  /** The ownership bucket this reserve is under (D-). "freehold" is what consumes the foreign quota; the
   *  derived-committed sum (foreignCommittedSqmLive) counts only active "freehold" holds. Absent → not counted. */
  buyerType?: "freehold" | "company" | "private";
  /** The unit's authoritative m² at hold time — the amount a "freehold" hold consumes from the foreign band. */
  sqm?: number;
  /** The ATOMIC foreign-quota guard (D-). When present (a foreign-freehold reserve on a quota building), the
   *  cap is re-checked INSIDE the write lock against the live foreign holds in the same snapshot — closing the
 * concurrent-reserve race the open-unit gate read alone can't (lesson). Absent → no quota check here. */
  quotaGuard?: QuotaGuard;
};

/** Thrown by placeHold when the unit is already soft-held by a DIFFERENT live deal (the atomic exclusivity
 *  guard). open_unit's Gate 3b catches this and surfaces reason:"already_held" — but the AUTHORITATIVE check
 * is HERE, inside the write serialization, so two concurrent reserves can never both win (the Control
 *  Center's two-buyer race caught exactly that — Gate 3b's read raced the write). The id lets a caller tell a
 *  genuine collision from any other failure. */
export class UnitHeldByOtherDealError extends Error {
  readonly code = "unit_held_by_other_deal";
  constructor(public readonly buildingId: string, public readonly unitId: string) {
    super(`soft-hold: ${unitId} in ${buildingId} is already held by another live deal`);
    this.name = "UnitHeldByOtherDealError";
  }
}

/** Thrown by placeHold when a FOREIGN-FREEHOLD hold would push the building past its 49% foreign band (D-).
 *  Like UnitHeldByOtherDealError, this is enforced ATOMICALLY inside the write serialization — the live committed
 *  m² is summed from the SAME in-lock snapshot the write uses, so two concurrent foreign reserves that each
 *  individually fit but TOGETHER exceed the band cannot both win (the check-then-write race the open-unit Gate 3c
 * read alone would allow — the exact lesson applied to quota). availableSqm/neededSqm are carried so the
 *  caller can surface an honest "route to Company / find a fitting unit" message. */
export class ForeignQuotaExceededError extends Error {
  readonly code = "foreign_quota_exceeded";
  constructor(
    public readonly buildingId: string,
    public readonly unitId: string,
    public readonly neededSqm: number,
    public readonly availableSqm: number
  ) {
    super(`soft-hold: ${unitId} in ${buildingId} exceeds the foreign freehold band (need ${neededSqm}m², ${availableSqm}m² left)`);
    this.name = "ForeignQuotaExceededError";
  }
}

/** The atomic quota guard a caller passes so placeHold can enforce the foreign-freehold cap INSIDE the write lock
 * (D-). The caller (open-unit Gate 3c) resolves the static figures (the building's cap + developer baseline)
 *  and this unit's m²; placeHold sums the LIVE foreign holds from its in-lock snapshot and rejects if the unit no
 *  longer fits. Only supplied for a FOREIGN-FREEHOLD reserve on a quota building (else absent → no quota check). */
export type QuotaGuard = {
  /** The foreign band cap (m²) = 49% × sellableSqm. */
  capSqm: number;
  /** The developer baseline committed (building.foreignCommittedSqm) — off-platform sold + off-market-allocated. */
  baselineSqm: number;
  /** This unit's m² — what the hold would consume from the band. */
  neededSqm: number;
};

/**
 * Place (or move) a deal's soft-hold. At most ONE active hold per deal: placing a new one RELEASES any prior
 * active hold for the same deal first (the desk moved the buyer to a different unit), then seals the new one.
 * Idempotent for the SAME (deal, unit, window): a re-place of an identical active hold returns it untouched (the
 * seal is deterministic given the fields, so a double-tap doesn't churn). Returns the stored hold.
 *
 * EXCLUSIVITY: a unit may be soft-held by AT MOST ONE live deal. This is enforced ATOMICALLY here —
 * inside the mutate callback, which runs serialized under the write chain — so a concurrent second reserve on
 * the same unit reads the just-written first hold and is rejected with UnitHeldByOtherDealError, rather than
 * silently superseding it (the double-sell the check-then-write race allowed). The caller's own Gate
 * 3b read is now just a fast-path/UX check; THIS is the real lock.
 */
export async function placeHold(inp: PlaceHoldInput): Promise<SoftHold> {
  const dealId = inp.dealId.trim();
  const desk = inp.desk.trim();
  const buildingId = inp.buildingId.trim();
  const unitId = inp.unitId.trim();
  if (!dealId || !desk || !buildingId || !unitId) throw new Error("soft-hold: dealId/desk/buildingId/unitId required");
  if (!Number.isFinite(inp.releaseAt) || inp.releaseAt <= 0) throw new Error("soft-hold: releaseAt must be a positive epoch");

  const now = Date.now();
  const heldAt = Number.isFinite(inp.heldAt) && (inp.heldAt as number) > 0 ? (inp.heldAt as number) : now;

  return mutate(async (list) => {
    const b = lc(buildingId), u = lc(unitId);

    // If an identical ACTIVE hold already exists for this deal+unit+window, return it untouched (idempotent) —
    // BUT backfill the quota fields if the existing hold lacks them and this call supplies them (D- adversarial
    // Finding 2): a hold first placed without buyerType/sqm must gain them on a re-hold that knows them, else a
    // foreign-freehold hold would silently never count toward the live band. Only a re-seal'ing change; if the
    // fields are already set / not supplied, the fast-path returns untouched as before.
    const live = list.find((h) => h.dealId === dealId && !h.released);
    if (live && live.unitId === unitId && live.buildingId === buildingId && live.releaseAt === inp.releaseAt) {
      const gainsType = inp.buyerType && !live.buyerType;
      const gainsSqm = Number.isFinite(inp.sqm) && (inp.sqm as number) > 0 && !(Number.isFinite(live.sqm) && (live.sqm as number) > 0);
      if (!gainsType && !gainsSqm) return { next: list, ret: live };
      const patched: Omit<SoftHold, "sealHash"> = {
        ...live,
        ...(gainsType ? { buyerType: inp.buyerType } : {}),
        ...(gainsSqm ? { sqm: inp.sqm } : {}),
        updatedAt: now,
      };
      const resealed: SoftHold = { ...patched, sealHash: holdDigest(patched as SoftHold) };
      const next = list.map((h) => (h === live ? resealed : h));
      return { next, ret: resealed };
    }

    // ── THE ATOMIC EXCLUSIVITY LOCK ────────────────────────────────────────────────────────────────
    // Reject if a DIFFERENT live, non-expired deal already holds this unit. This read is inside the serialized
    // mutate, so it observes every prior write — closing the check-then-write race that let two concurrent
    // buyers both "win" the same unit. A re-hold by THIS deal is fine (it supersedes its own below); only
    // ANOTHER deal's active hold blocks. (A superseded/released/expired hold does not block.) "Still live" is
    // judged at THIS hold's placing moment (heldAt — = now in production; respects a test's pinned clock), the
    // same frame unitSoftHeld(asOf) uses — not wall-clock, so the lock is deterministic and testable.
    const heldByOther = list.some(
      (h) => !h.released && h.releaseAt > heldAt && lc(h.buildingId) === b && lc(h.unitId) === u && h.dealId !== dealId
    );
    if (heldByOther) throw new UnitHeldByOtherDealError(buildingId, unitId);

    // ── THE ATOMIC FOREIGN-QUOTA LOCK (D- adversarial Finding 1 — the lesson applied to quota) ────
    // When a quota guard is supplied (a FOREIGN-FREEHOLD reserve on a quota building), sum the LIVE foreign-
    // freehold holds from THIS in-lock snapshot (excluding this deal's own, which is being superseded below) and
    // reject if the unit no longer fits cap − baseline − liveCommitted. Because the sum is read from the same
    // serialized snapshot as the write, two concurrent foreign reserves that each individually fit but TOGETHER
    // exceed the band can no longer both win (the open-unit Gate 3c read happens BEFORE this lock; this is the
    // authoritative check). A non-quota / company / private reserve passes no guard → no check.
    if (inp.quotaGuard) {
      const liveCommitted = list
        .filter((h) => !h.released && h.releaseAt > heldAt && lc(h.buildingId) === b && h.buyerType === "freehold" && h.dealId !== dealId && Number.isFinite(h.sqm) && (h.sqm as number) > 0)
        .reduce((s, h) => s + (h.sqm as number), 0);
      const availableSqm = Math.max(0, inp.quotaGuard.capSqm - Math.max(0, inp.quotaGuard.baselineSqm) - liveCommitted);
      if (inp.quotaGuard.neededSqm > availableSqm) {
        throw new ForeignQuotaExceededError(buildingId, unitId, inp.quotaGuard.neededSqm, availableSqm);
      }
    }

    // Release any prior active hold for this deal (the desk moved to a different unit, or re-opened).
    const next = list.map((h) =>
      h.dealId === dealId && !h.released
        ? { ...h, released: { by: desk, reason: "superseded", at: now }, updatedAt: now }
        : h
    );

    const base: Omit<SoftHold, "sealHash"> = {
      id: `hold-${now}-${randomBytes(3).toString("hex")}`,
      dealId,
      desk,
      buildingId,
      unitId,
      // Carry the chosen bucket + size so the quota can be derived live from active freehold holds (D-).
      // Omitted (undefined) for a non-quota building / a caller that doesn't supply them → not quota-counted.
      ...(inp.buyerType ? { buyerType: inp.buyerType } : {}),
      ...(Number.isFinite(inp.sqm) && (inp.sqm as number) > 0 ? { sqm: inp.sqm } : {}),
      heldAt,
      releaseAt: inp.releaseAt,
      salt: newSalt(),
      at: now,
      updatedAt: now,
    };
    const record: SoftHold = { ...base, sealHash: holdDigest(base as SoftHold) };
    next.push(record);
    return { next, ret: record };
  });
}

/** Release a deal's active soft-hold (auto-release fired, or the deal closed/moved). Keeps the record as a
 *  tombstone. Does NOT re-seal (the original attestation stays verifiable). Returns the released record, or null
 *  if the deal has no active hold. `reason` is a short plain tag (e.g. "expired-l1", "deal-closed"). */
export async function releaseHold(dealId: string, by: string, reason: string): Promise<SoftHold | null> {
  const id = dealId.trim();
  return mutate(async (list) => {
    const idx = list.findIndex((h) => h.dealId === id && !h.released);
    if (idx < 0) return { next: list, ret: null };
    const released: SoftHold = { ...list[idx], released: { by: by.trim(), reason: reason.trim() || "released", at: Date.now() }, updatedAt: Date.now() };
    const next = [...list];
    next[idx] = released;
    return { next, ret: released };
  });
}

/** The ACTIVE (un-released) soft-hold for a deal, if any. There is at most one; newest wins defensively. */
export async function activeHoldForDeal(dealId: string): Promise<SoftHold | null> {
  const id = dealId.trim();
  const active = (await readAll()).filter((h) => h.dealId === id && !h.released).sort((a, b) => b.heldAt - a.heldAt);
  return active[0] ?? null;
}

/** Is this unit currently soft-held by ANY live deal? (used so open_unit doesn't double-hold a unit another
 *  deal already took). Compares building+unit across all active, non-expired-by-releaseAt holds. `asOf` lets a
 *  test/evaluator pin the moment; defaults to now. */
export async function unitSoftHeld(buildingId: string, unitId: string, asOf = Date.now()): Promise<boolean> {
  const b = lc(buildingId);
  const u = lc(unitId);
  return (await readAll()).some(
    (h) => !h.released && h.releaseAt > asOf && lc(h.buildingId) === b && lc(h.unitId) === u
  );
}

/** Every ACTIVE hold whose releaseAt is on/before `asOf` — the slice-7 auto-release evaluator's candidate set
 *  (holds that have reached their deadline). Newest-held first. Pure read; the evaluator decides what to do. */
export async function expiredActiveHolds(asOf = Date.now()): Promise<SoftHold[]> {
  return (await readAll())
    .filter((h) => !h.released && h.releaseAt <= asOf)
    .sort((a, b) => b.heldAt - a.heldAt);
}

/**
 * The LIVE foreign-freehold m² committed by THIS system's active holds for a building (D-). Sums the sqm of
 * every active (un-released, not-yet-expired) hold whose buyerType is "freehold" — the bucket that consumes the
 * 49% foreign band. This is the "derived from holds" half of the additive consumption model: the quota gate adds
 * it to the developer's off-platform BASELINE (building.foreignCommittedSqm) to get the true committed figure.
 * Because it's derived from the live hold set (not a stored counter), it can't drift or double-count: a released
 * or expired hold stops counting automatically. `asOf` lets a test/evaluator pin the moment; defaults to now.
 */
export async function foreignCommittedSqmLive(buildingId: string, asOf = Date.now()): Promise<number> {
  const b = lc(buildingId);
  return (await readAll())
    .filter(
      (h) =>
        !h.released &&
        h.releaseAt > asOf &&
        lc(h.buildingId) === b &&
        h.buyerType === "freehold" &&
        Number.isFinite(h.sqm) &&
        (h.sqm as number) > 0
    )
    .reduce((sum, h) => sum + (h.sqm as number), 0);
}

/** The PUBLIC projection of a hold — strips the salt so it's never served. The sealHash stays. */
export function publicHold(h: SoftHold): Omit<SoftHold, "salt"> {
  const { salt: _salt, ...rest } = h;
  void _salt;
  return rest;
}

/** TEST-ONLY reset (the store is cwd-scoped via DATA_DIR; tests chdir to a temp dir). */
export async function __resetForTests(): Promise<void> {
  await writeAll([]);
}

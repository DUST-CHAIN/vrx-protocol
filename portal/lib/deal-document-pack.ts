// ── DEAL-DOCUMENT-PACK ASSEMBLER (passport item 2 — the progressive-reveal deal pack) ────────────────────
// The VRX Passport CARD is public-safe (a scannable vetted-identity header). This module assembles the OTHER half:
// a per-deal document pack with a PUBLIC header (card-safe metadata) and a PRIVATE, sign-to-reveal body carrying the
// real deal content — amounts & price terms, deal terms & conditions, and custody / on-chain references. The private
// body is sealed via the existing encrypted-evidence-pack primitive (lib/evidence-pack.sealEvidencePack, X25519
// sealed-box); the holder reveals it by signing a fixed NEP-413 challenge (lib/evidence-key-from-signature) to derive
// their key and decrypting entirely in the browser (lib/evidence-open-browser). NO new crypto — this is ASSEMBLY.
//
// ── THE PUBLIC / PRIVATE SPLIT (the privacy moat) ─────────────────────────────────────────────────────────
// PUBLIC header  → safe to render with the card / list without a signature: deal UID (requestId, the neutral deal
//   id — [[vrx-deal-uid-is-requestId]]), building + unit refs, the developer handle, the lifecycle stage label, and
//   the deal's content fingerprint (contentHash). NO amounts, NO terms, NO PII. A stranger sees "a deal exists" and
//   its fingerprint — nothing about the money.
// PRIVATE body   → revealed ONLY after the holder signs: the price, deposit, full payment schedule, the ownership /
//   custody structure (buyerType → freehold/company/private), and the custody / on-chain references (requestId,
//   lifecycle timestamps). Sealed to the holder's key; the server stores ciphertext it cannot read.
//
// ── WHY BUYER-ONLY SEALING DOES NOT RISK CROSS-PARTY DIVERGENCE (question) ───────────────────────────
// The pack is CONTENT-ADDRESSED: contentHash = sha256(canonical(privateBody)), deterministic + UNSALTED (lib/
// evidence-pack.evidenceContentHash). The SAME deal document always produces the SAME hash, regardless of which
// recipient key it is sealed to. The developer already holds the SAME source ReservationDocument (one source of
// truth) on their /node surfaces, so a buyer copy and a (future) developer copy seal BYTE-IDENTICAL plaintext → an
// IDENTICAL contentHash. They cannot disagree. The court-match guarantee is that shared fingerprint — either party
// re-derives it from their opened copy and compares. So we seal buyer-only TODAY but keep the assembler recipient-
// AGNOSTIC (sealDealDocumentPack takes a recipient list): adding a developer copy later is purely additive, same
// payload, same hash, a second sealed box. The contentHash is surfaced on the pack as the explicit cross-party anchor.
//
// ── KYC — DEFERRED, a [planned] SLOT (D-) ─────────────────────────────────────────────────────────────────
// KYC identity verification has its OWN pipeline (the watermarked thumbnail + the [planned] crypto vault). This
// pack does NOT re-inline raw KYC; it carries a `kycStatus` SLOT with a [planned] marker so the body is complete-
// shaped for the future KYC leg without claiming a capability that isn't built. Honest by construction.
//
// PURE: no fs, no network, no React — just shaping + the content-hash helper. The seal/store/route live in the
// caller (lib/deal-document-pack-store + the route); the reveal lives in the client component.

import type { ReservationDocument, ReservationScheduleRow } from "./ai-desk/reservation-document";
import type { BuyerType } from "./freehold";
import { evidenceContentHash } from "./evidence-pack";

// ── Ownership / custody structure labels (buyer-facing, plain copy — [[vrx-copy-plain-not-salesy]]) ──────────────
// Mirrors the S&P ownership line (T/F/TC). We state the structure, not the mechanism. A legacy/non-quota deal
// carries no buyerType → the body shows "Not specified" rather than a blank (honest: the field exists, unset).
const BUYER_TYPE_LABEL: Record<BuyerType, string> = {
  freehold: "Foreign freehold title",
  company: "Thai-company structure",
  private: "Private name (local title)",
};
export function ownershipLabel(t: BuyerType | undefined): string {
  return t ? BUYER_TYPE_LABEL[t] : "Not specified";
}

/** The lifecycle stage a deal is at, derived from the reservation document's timestamps (newest state wins). A
 *  plain label for the PUBLIC header — it reveals the stage of a deal, never its money. Mirrors the post-deposit
 *  ladder (lib/post-deposit-lifecycle) at the coarse level the pack needs. */
export type DealStage =
  | "reserved" // materialized, not yet confirmed
  | "confirmed" // buyer confirmed; deposit window open
  | "deposit_paid" // a deposit is in custody (depositDueAt met / lifecycle moved on)
  | "ratified" // VRX-approved signing date agreed
  | "contract_signed" // paper S&P signed
  | "completed" // balance paid / handover done
  | "closed"; // called off / superseded

const STAGE_LABEL: Record<DealStage, string> = {
  reserved: "Reserved",
  confirmed: "Confirmed",
  deposit_paid: "Deposit in custody",
  ratified: "Ratified (signing date agreed)",
  contract_signed: "Contract signed",
  completed: "Completed",
  closed: "Closed",
};
export function stageLabel(s: DealStage): string {
  return STAGE_LABEL[s];
}

/** Derive the coarse lifecycle stage from a reservation document (timestamps). Closed/superseded wins; then the
 *  post-deposit states top-down; then the pre-deposit states. Kept deliberately coarse — the pack header shows WHERE
 *  the deal is, not every sub-step. */
export function dealStageFrom(doc: ReservationDocument): DealStage {
  if (doc.closedAt) return "closed";
  if (doc.completedAt) return "completed";
  if (doc.contractSignedAt) return "contract_signed";
  if (doc.vrxApprovedAt) return "ratified";
  // A deposit is "in custody" once the confirmation window was met with money in motion. We can't see the payment
  // ledger here (pure module), so we use the reservation's own signal: a confirmed deal past its deposit window with
  // installment payments recorded, OR simply confirmed (the money state is carried on the private body's schedule,
  // not asserted on the public stage — the public header never claims a figure).
  if ((doc.installmentPayments?.length ?? 0) > 0) return "deposit_paid";
  if (doc.confirmedAt) return "confirmed";
  return "reserved";
}

// ── The public header (card-safe — NO amounts, NO PII) ────────────────────────────────────────────────────────
export type DealPackPublicHeader = {
  /** The neutral deal UID (requestId) — the key a party finds their pack by. No PII. */
  dealRef: string;
  /** The building this deal is in (verbatim catalog id — a neutral ref, not a marketed name). */
  building: string;
  /** The unit (Unit.id). */
  unit: string;
  /** The desk developer handle that issued the reservation (provenance). */
  developer: string;
  /** The coarse lifecycle stage + its plain label. */
  stage: DealStage;
  stageLabel: string;
  /** ms epoch the reservation was first issued (a date is not sensitive; an amount is). */
  issuedAt: number;
  /** The current revision number (1 = first issue). */
  revision: number;
};

// ── The private body (sign-to-reveal — the real deal content) ─────────────────────────────────────────────────
export type DealPackPrivateBody = {
  /** AMOUNTS & price terms. */
  priceUsd: number;
  depositUsd: number;
  depositRefundable: boolean;
  schedule: ReservationScheduleRow[];
  /** DEAL terms & conditions (the structured, display-ready facts the S&P is built from — plain, not legalese). */
  terms: {
    /** The ownership / custody structure label (freehold/company/private → human label). */
    ownership: string;
    /** The raw buyerType bucket (opaque flag) for any downstream consumer; absent on a legacy/non-quota deal. */
    buyerType?: BuyerType;
    /** The proposed signing/ratification date (ms epoch). */
    proposedSigningAt: number;
    /** Whether VRX has approved the signing date (the vetting stamp). */
    vrxApproved: boolean;
  };
  /** CUSTODY / on-chain references — the neutral ids + timestamps that tie this deal to its sealed sources. NO
   *  amounts here; these are the provenance refs a party or a court follows. */
  custody: {
    dealRef: string; // requestId (the sealed S&P source)
    conversationId: string;
    epoch: number;
    confirmedAt?: number;
    contractSignedAt?: number;
    completedAt?: number;
  };
  /** KYC — DEFERRED. A [planned] slot (D-): the pack is shaped for the future KYC leg but does NOT inline raw
 * KYC. `status` is always "planned" today; the thumbnail/crypto pipeline is the watermarked thumbnail + the
   *  [planned] vault, surfaced elsewhere, never re-inlined here. */
  kyc: {
    status: "planned";
    note: string;
  };
};

/** The assembled pack: a public header + the private body + the content fingerprint of the body. The caller seals
 *  `privateBody` (via sealDealDocumentPack); the `contentHash` is the cross-party match anchor surfaced publicly. */
export type DealDocumentPack = {
  publicHeader: DealPackPublicHeader;
  privateBody: DealPackPrivateBody;
  /** sha256 of the canonical private body — the deterministic fingerprint both sides re-derive to prove a match.
   *  Identical for the same deal content regardless of who the body is sealed to (see header note). */
  contentHash: string;
};

const KYC_PLANNED_NOTE =
  "Identity verification is handled by VRX's KYC pipeline and is not included in this deal pack. (Planned: a sealed KYC reference will attach here.)";

/**
 * Assemble a deal-document-pack from a reservation document. PURE. Splits the deal into a card-safe PUBLIC header and
 * a sign-to-reveal PRIVATE body, and computes the body's content fingerprint (the cross-party match anchor).
 *
 * The private body carries the real amounts/terms/custody; the public header carries only neutral refs + the stage +
 * the fingerprint. KYC is a [planned] slot, never raw KYC.
 */
export function assembleDealDocumentPack(doc: ReservationDocument): DealDocumentPack {
  const stage = dealStageFrom(doc);
  const depositRefundable = doc.schedule.some(
    (r) => /refundable/i.test(r.label) && r.amountUsd === doc.depositUsd
  );

  const privateBody: DealPackPrivateBody = {
    priceUsd: doc.priceUsd,
    depositUsd: doc.depositUsd,
    depositRefundable,
    schedule: doc.schedule,
    terms: {
      ownership: ownershipLabel(doc.buyerType),
      ...(doc.buyerType ? { buyerType: doc.buyerType } : {}),
      proposedSigningAt: doc.proposedSigningAt,
      vrxApproved: !!doc.vrxApprovedAt,
    },
    custody: {
      dealRef: doc.requestId,
      conversationId: doc.conversationId,
      epoch: doc.epoch,
      ...(doc.confirmedAt ? { confirmedAt: doc.confirmedAt } : {}),
      ...(doc.contractSignedAt ? { contractSignedAt: doc.contractSignedAt } : {}),
      ...(doc.completedAt ? { completedAt: doc.completedAt } : {}),
    },
    kyc: { status: "planned", note: KYC_PLANNED_NOTE },
  };

  const publicHeader: DealPackPublicHeader = {
    dealRef: doc.requestId,
    building: doc.building,
    unit: doc.unit,
    developer: doc.developer,
    stage,
    stageLabel: stageLabel(stage),
    issuedAt: doc.at,
    revision: doc.revision,
  };

  return {
    publicHeader,
    privateBody,
    contentHash: evidenceContentHash(privateBody),
  };
}

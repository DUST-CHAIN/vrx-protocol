// ── DEAL-DOCUMENT-PACK STORE / SEAL LAYER — SERVER-ONLY ─────────────────────────────────────────────────
// Bridges the pure assembler (lib/deal-document-pack) to the proven encrypted-evidence-pack primitive (lib/evidence-
// pack) + the delivery-key registry (lib/evidence-delivery-key). It assembles a passport-holder's deal packs from
// their reservation documents, seals each PRIVATE body to their registered X25519 delivery key, and returns the
// PUBLIC headers (+ whether a sealed body is available to reveal). The holder reveals a body entirely client-side via
// the EXISTING caller-scoped route /api/evidence/packs/[packId] (the deal pack IS a standard evidence pack, kind
// "sp_document") — so there is NO new reveal/decrypt route or crypto here. This is assembly + a seal call.
//
// ── SEAL-ON-READ (not on the hot path) ────────────────────────────────────────────────────────────────────────
// The seal is triggered LAZILY when the holder's passport lists their deal packs — not from the live pay path. The
// reservation documents already exist (one source of truth); sealing their assembled body is idempotent (lib/
// evidence-pack is content-addressed: re-sealing the SAME body for the SAME recipient returns the existing pack, so
// a reload doesn't pile up packs). This keeps item 2 entirely ADDITIVE + inert until the holder opens the passport,
// and never touches the money move.
//
// ── RECIPIENT-AGNOSTIC (the no-divergence upgrade seam, question) ─────────────────────────────────
// sealDealPackBody takes a recipient + their delivery key. Today the passport seals buyer-only (the holder == the
// buyer). Sealing a SECOND copy to the deal's developer later is a one-line addition here (resolve the developer's
// delivery key, call sealDealPackBody again with the SAME body): the content is byte-identical, so the contentHash
// matches — the two copies CANNOT diverge (lib/deal-document-pack header note). No store change needed for that.
//
// ── PRIVACY ──────────────────────────────────────────────────────────────────────────────────────────────
// The PUBLIC header (card-safe: refs + stage + fingerprint, no amounts/PII) is returned freely to the caller-scoped
// holder. The PRIVATE body is only ever stored ENCRYPTED (the server holds ciphertext it cannot read) and is revealed
// client-side with the holder's own signature-derived key. A holder with no delivery key registered yet gets the
// headers + a "reveal unavailable until you set up your key" flag (the UI prompts the sign-to-derive) — never a leak.

import {
  assembleDealDocumentPack,
  type DealDocumentPack,
  type DealPackPublicHeader,
} from "./deal-document-pack";
import type { ReservationDocument } from "./ai-desk/reservation-document";
import {
  reservationDocumentsForBuyer,
  closedReservationDocumentsForBuyer,
} from "./ai-desk/reservation-document";
import { sealEvidencePack, type EvidencePack } from "./evidence-pack";
import { resolveDeliveryKey } from "./evidence-delivery-key";

/** The deal-pack kind within the evidence-pack store — a deal's documents are an S&P-class record. */
const DEAL_PACK_KIND = "sp_document" as const;

/**
 * Seal ONE assembled deal pack's PRIVATE body to a recipient's delivery key. Idempotent (content-addressed): sealing
 * the same body for the same recipient returns the existing pack. Returns null if the recipient has no delivery key
 * (the caller surfaces "set up your key to reveal"). Recipient-agnostic so a developer copy is a one-line add later.
 *
 * The evidence pack's `packId` == the body's contentHash == the assembler's `pack.contentHash`, so the public header's
 * fingerprint and the sealed pack line up exactly — the reveal fetches the sealed box by that id.
 */
export async function sealDealPackBody(
  pack: DealDocumentPack,
  recipient: string,
  recipientDeliveryPubB64: string
): Promise<EvidencePack | null> {
  const key = (recipientDeliveryPubB64 || "").trim();
  if (!key) return null;
  return sealEvidencePack({
    kind: DEAL_PACK_KIND,
    ref: pack.publicHeader.dealRef,
    recipient: recipient.trim(),
    recipientDeliveryPubB64: key,
    payload: pack.privateBody,
  });
}

/** One row the passport renders: the card-safe public header + whether a sealed body exists to reveal (packId). */
export type DealPackListing = {
  header: DealPackPublicHeader;
  /** The evidence-pack id to reveal (== the body's contentHash). Present once the body is sealed (holder has a key). */
  packId: string | null;
  /** True when the deal has been called off / superseded (closed) — the pack is kept for audit, shown muted. */
  closed: boolean;
};

export type DealPackListResult = {
  /** The holder's deal packs (live first, then closed), newest-first within each group. */
  listings: DealPackListing[];
  /** Whether the holder has a delivery key on file. False → the bodies aren't sealed yet; the UI prompts sign-to-set-up. */
  hasDeliveryKey: boolean;
};

/**
 * Build the caller-scoped deal-pack listing for a passport holder (who == the PROVEN caller, enforced at the route).
 * Assembles packs from the holder's reservation documents (live + closed), seals each private body to the holder's
 * delivery key when they have one (idempotent), and returns the public headers + the reveal pack ids.
 *
 * SEAL-ON-READ: if the holder has a delivery key, every body is (idempotently) sealed here so the reveal route can
 * serve it. If they don't, the headers still return (with packId null) and `hasDeliveryKey=false`, so the UI shows the
 * deals and offers "sign to set up your key + reveal" — never a leak, never a dead surface.
 */
export async function dealPacksForHolder(account: string): Promise<DealPackListResult> {
  const who = (account || "").trim();
  if (!who) return { listings: [], hasDeliveryKey: false };

  const [live, closed] = await Promise.all([
    reservationDocumentsForBuyer(who),
    closedReservationDocumentsForBuyer(who),
  ]);

  const deliveryPub = await resolveDeliveryKey(who);
  const hasDeliveryKey = !!deliveryPub;

  const build = async (docs: ReservationDocument[], isClosed: boolean): Promise<DealPackListing[]> => {
    const rows: DealPackListing[] = [];
    for (const doc of docs) {
      const pack = assembleDealDocumentPack(doc);
      let packId: string | null = null;
      if (deliveryPub) {
        // Seal-on-read (idempotent). Best-effort: a seal hiccup must never blank the listing — the header still shows.
        try {
          const sealed = await sealDealPackBody(pack, who, deliveryPub);
          packId = sealed?.packId ?? pack.contentHash;
        } catch {
          packId = null;
        }
      }
      rows.push({ header: pack.publicHeader, packId, closed: isClosed });
    }
    return rows;
  };

  const [liveRows, closedRows] = await Promise.all([build(live, false), build(closed, true)]);
  // Live first, then closed; each group newest-first by issue date.
  const byNewest = (a: DealPackListing, b: DealPackListing) => b.header.issuedAt - a.header.issuedAt;
  return {
    listings: [...liveRows.sort(byNewest), ...closedRows.sort(byNewest)],
    hasDeliveryKey,
  };
}

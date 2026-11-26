// GET /api/evidence/packs/[packId] — the SEALED box for ONE of the AUTHENTICATED party's own evidence packs, for
// IN-BROWSER decrypt (lib/evidence-open-browser). Returns the ciphertext blob (+ contentHash) so the party can open
// their copy CLIENT-SIDE with their OWN X25519 private key — the server never sees that key and cannot open the pack.
//
// AUTH — CALLER-SCOPED, FAIL CLOSED (VRX-0001 class), SAME posture as the list route GET /api/evidence/packs. A pack
// is addressed to exactly one recipient; the lookup (sealedPackForRecipient) is scoped to the PROVEN caller, so a
// stranger naming another party's packId gets 404 (no cross-party enumeration — the not-found and not-yours cases are
// indistinguishable by design). The caller's identity comes from the session via requireCaller, never a ?account=.
//
// WHY SERVING THE CIPHERTEXT IS SAFE: the sealed box holds NO plaintext and NO private key — it's AES-GCM ciphertext
// under a key only the recipient's private key can derive (X25519 ECDH). The server has only the recipient's PUBLIC
// key (seal-only). So a breach of this endpoint leaks ciphertext the attacker still cannot open. (hash-only
// metadata is public-safe; the contentHash here is the party's PRIVATE verify digest, returned only to the owner.)

import { NextResponse } from "next/server";
import { requireCaller } from "@/lib/caller";
import { sealedPackForRecipient } from "@/lib/evidence-pack";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ packId: string }> }) {
  const { packId } = await params;
  // Derive the party from the PROVEN session, never a client param (same posture as the list route).
  const claimed = new URL(req.url).searchParams.get("account")?.trim() || "";
  const who = requireCaller(req, { param: claimed });
  if (!who.ok) return NextResponse.json({ error: who.reason }, { status: who.status });

  const pack = await sealedPackForRecipient(who.account, packId);
  if (!pack) return NextResponse.json({ error: "pack_not_found" }, { status: 404 });
  // sealed = { recipientPub, ephPub, iv, tag, ct } — the exact fields lib/evidence-open-browser expects.
  return NextResponse.json({ packId: pack.packId, sealed: pack.sealed, contentHash: pack.contentHash });
}

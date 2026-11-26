// GET /api/passport/deal-packs — the AUTHENTICATED holder's own deal-document packs for their VRX Passport.
// Returns the card-safe PUBLIC headers (deal ref / building / unit / developer / stage / fingerprint — NO amounts,
// NO PII) + a reveal `packId` per deal (present once the private body is sealed to the holder's delivery key).
//
// AUTH — CALLER-SCOPED, FAIL CLOSED (same posture as /api/evidence/packs, VRX-0001 class). Deal packs are party-
// private: the private body is sealed to exactly one recipient (the holder). The listing MUST be scoped to the
// PROVEN caller, never a client-supplied ?account= — a stranger must not enumerate another holder's deals by naming
// their handle. The caller's identity comes from the session via requireCaller; dealPacksForHolder filters to that
// proven account and (idempotently, seal-on-read) seals each body to the holder's key so the reveal route can serve it.
//
// REVEAL happens elsewhere, client-side: the holder opens a body via the EXISTING caller-scoped route
// /api/evidence/packs/[packId] (the deal pack IS a standard evidence pack) + lib/evidence-open-browser, with their
// OWN signature-derived key. This route never sees a private key and never returns ciphertext — only public headers.
//
// PRIVACY: headers carry no amount/PII; the fingerprint (contentHash) is the party's PRIVATE verify digest +
// the cross-party match anchor (opaque to anyone without the plaintext). Additive + fail-safe.

import { NextResponse } from "next/server";
import { requireCaller } from "@/lib/caller";
import { dealPacksForHolder } from "@/lib/deal-document-pack-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  // Derive the holder from the PROVEN session, never the client param (mirrors /api/evidence/packs, /api/buyer/purchases).
  const claimed = new URL(req.url).searchParams.get("account")?.trim() || "";
  const who = requireCaller(req, { param: claimed });
  if (!who.ok) return NextResponse.json({ error: who.reason }, { status: who.status });

  const result = await dealPacksForHolder(who.account);
  return NextResponse.json(result);
}

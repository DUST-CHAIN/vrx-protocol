// /api/passport/prove — the VRX Passport LIVE-PRESENCE proof (slice 3 — Tier-2 trust).
//
//   GET  → issue a fresh single-use challenge (nonce + recipient) for the holder to sign.
//   POST → verify a NEP-413 proof (lib/nep413) AND confirm the signed account === the account being validated.
//          Returns { ok, account } on success. Nothing on-chain, nothing stored — a stateless proof-of-presence.
//
// WHY: the validator (/v/[account]) re-renders a card from PUBLIC data — a stranger could screenshot a genuine
// card and pass it off. This endpoint lets the HOLDER prove they control the account RIGHT NOW: they sign a
// fresh challenge with their wallet (NEP-413, zero cost), and we verify the signature is from a full-access key
// of exactly the account on the card. A copied screenshot can't produce the signature. This is the "free path"
// of the design's two trust tiers (the dust-tx path is a later, optional add).
//
// PUBLIC + fail-closed: no session needed (anyone verifying may not be logged in). Reuses the SAME verifier +
// nonce store as the sign-in handshake (lib/nep413 + lib/session), so it inherits replay protection and the
// strict full-access-key check. god-mode never reaches here (no real wallet to sign). No PII, no on-chain write.

import { NextResponse } from "next/server";
import { verifyNep413Proof, SESSION_RECIPIENT, type Nep413Proof } from "@/lib/nep413";
import { issueNonce, consumeNonce } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/passport/prove — hand the holder a challenge to sign (same shape as the sign-in challenge). */
export async function GET() {
  const nonce = issueNonce();
  return NextResponse.json({ nonce, recipient: SESSION_RECIPIENT });
}

/** POST /api/passport/prove — verify the signed challenge proves live control of `account`. Body = the signed
 *  message + the nonce/recipient/message the holder signed, plus the `account` the card claims. */
export async function POST(req: Request) {
  let body: Partial<Nep413Proof> & { account?: string };
  try {
    body = (await req.json()) as Partial<Nep413Proof> & { account?: string };
  } catch {
    return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 });
  }

  const { accountId, publicKey, signature, nonce, recipient, message, callbackUrl } = body;
  // `account` = the identity on the card being verified; the proof must be FROM this account.
  const claimed = (body.account || "").trim().toLowerCase();
  if (!accountId || !publicKey || !signature || !nonce || !recipient || !message || !claimed) {
    return NextResponse.json({ ok: false, error: "missing_fields" }, { status: 400 });
  }
  if (recipient !== SESSION_RECIPIENT) {
    return NextResponse.json({ ok: false, error: "bad_recipient" }, { status: 400 });
  }
  // The signer must BE the account on the card — a valid signature from a DIFFERENT account proves presence of
  // someone else, not of this identity. Check before consuming the nonce / spending an RPC.
  if (accountId.trim().toLowerCase() !== claimed) {
    return NextResponse.json({ ok: false, error: "account_mismatch" }, { status: 400 });
  }
  // Single-use nonce: reject replays and stale/forged challenges BEFORE spending an RPC call.
  if (!consumeNonce(nonce)) {
    return NextResponse.json({ ok: false, error: "stale_or_unknown_nonce" }, { status: 400 });
  }

  const result = await verifyNep413Proof({ accountId, publicKey, signature, nonce, recipient, message, callbackUrl });
  if (!result.ok) {
    const status = result.reason === "rpc_error" ? 503 : 401;
    return NextResponse.json({ ok: false, error: result.reason }, { status });
  }
  // Verified: a full-access key of `account` signed a fresh challenge just now → live presence confirmed.
  return NextResponse.json({ ok: true, account: result.account });
}

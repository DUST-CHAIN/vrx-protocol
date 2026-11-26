// ed25519 → X25519 WALLET-DERIVE (the flagged follow-on from evidence-pack.ts / evidence-delivery-key.ts).
// Derive a party's X25519 DELIVERY key straight from their NEAR ed25519 WALLET key, so there's nothing to register
// or save — the delivery key IS the wallet key, converted. This removes the key-backup risk entirely: the party
// already controls the wallet key; the X25519 key is a deterministic function of it.
//
// ── THE TWO HALVES (asymmetric by design — the whole point of public-key crypto) ──────────────────────────────
//   • PUBLIC derive (THIS module, SERVER-SAFE, LIVE NOW): from a party's NEAR ed25519 PUBLIC key ("ed25519:…")
//     → their X25519 PUBLIC delivery key. VRX can SEAL to a party straight from their on-chain public key, with NO
//     registration step. This is what resolveDeliveryKey falls back to (registry first, else derive).
//   • PRIVATE derive (CLIENT-ONLY, the documented SEAM below — NOT wired live): from the party's ed25519 PRIVATE
//     (wallet) key → their X25519 PRIVATE key, used to OPEN packs (lib/evidence-open-browser). This needs the
//     wallet SECRET, which a real non-custodial wallet never exports — so it requires a wallet-control-proof UX
//     and is gated/inert until that lands. For keys WE hold (demo/seed) it's derivable directly; for a real wallet
//     it awaits a signer integration. Kept as an explicit, tested seam so the open-side lands without rework.
//
// ── CONSTRUCTION (RFC 7748 / libsodium crypto_sign_ed25519_pk_to_curve25519, via @noble/curves) ───────────────
// @noble/curves/ed25519 exposes `edwardsToMontgomeryPub` (ed25519 pub → X25519 pub) and `edwardsToMontgomeryPriv`
// (ed25519 secret → X25519 secret) — the same birational Edwards↔Montgomery map libsodium uses. near-api-js is the
// source of the raw ed25519 pubkey bytes (PublicKey.from("ed25519:…").data = 32 bytes). We wrap the raw 32-byte
// X25519 pub into SPKI/DER (base64) so it drops straight into the EXISTING seal path (lib/evidence-pack parses an
// SPKI/DER base64 public key) — no change to the sealer.
//
// ── PRIVACY ─────────────────────────────────────────────────────────────────────────────────────────────
// A public key in → a public key out; both are safe at rest (seal-only). No PII, no secret. The private derive
// (seam) runs ONLY client-side with the party's own secret and is never sent anywhere.

import { utils as nearUtils } from "near-api-js";
import { edwardsToMontgomeryPub } from "@noble/curves/ed25519";

/** The fixed 12-byte SPKI/DER prefix for an X25519 public key (algorithm id 1.3.101.110), then 32 raw key bytes.
 *  Confirmed against Node's own `generateKeyPairSync("x25519").publicKey.export({type:"spki"})` = 44 bytes total. */
const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");

/** Wrap a raw 32-byte X25519 public key into base64 SPKI/DER — the EXACT format lib/evidence-pack.parseDelivery-
 *  PublicKey expects, so a derived key seals identically to a registered/minted one. */
export function x25519RawPubToSpkiB64(raw: Uint8Array): string {
  if (raw.length !== 32) throw new Error(`x25519 public key must be 32 bytes, got ${raw.length}`);
  return Buffer.concat([X25519_SPKI_PREFIX, Buffer.from(raw)]).toString("base64");
}

/**
 * Derive a party's X25519 PUBLIC delivery key (base64 SPKI/DER) from their NEAR ed25519 PUBLIC key ("ed25519:<b58>").
 * SERVER-SAFE: public → public, no secret. Returns null (never throws) on a malformed / non-ed25519 key so a caller
 * on the resolveDeliveryKey fallback path degrades to "no key" rather than erroring — the hash-only anchor still stands.
 */
export function deliveryPubFromNearEd25519(nearPublicKey: string): string | null {
  const s = (nearPublicKey || "").trim();
  if (!s) return null;
  try {
    const pk = nearUtils.PublicKey.from(s);
    // keyType 0 = ED25519 (near-api-js KeyType enum). Only ed25519 keys convert; a non-ed25519 key → no derive.
    if (pk.keyType !== 0 || pk.data.length !== 32) return null;
    const x25519Pub = edwardsToMontgomeryPub(pk.data); // raw 32-byte X25519 public key
    return x25519RawPubToSpkiB64(x25519Pub);
  } catch {
    return null; // malformed key string / unsupported curve → caller treats as "no delivery key"
  }
}

// ── THE PRIVATE-DERIVE SEAM (client-only, NOT wired live — documented contract for the open side) ──────────────
// When the open-side UX lands (wallet-control proof → access to the ed25519 secret, or a signer that performs the
// derive), the party's X25519 PRIVATE key is `edwardsToMontgomeryPriv(ed25519Secret)` → PKCS8/DER base64, which
// lib/evidence-open-browser consumes unchanged. We DON'T import edwardsToMontgomeryPriv here (keeps this module
// public-only + server-safe); the client seam will import it directly. This comment is the contract so the open
// side is a drop-in when the wallet-secret UX exists:
//
//   import { edwardsToMontgomeryPriv } from "@noble/curves/ed25519";
//   const x25519PrivRaw = edwardsToMontgomeryPriv(ed25519SecretRaw);      // 32 bytes
//   const privB64 = pkcs8WrapX25519(x25519PrivRaw);                        // PKCS8/DER base64 (prefix + raw)
//   // → feed privB64 to openPackInBrowser(...) exactly as the minted private key is fed today.
//
// The PKCS8 prefix for X25519 is "302e020100300506032b656e04220420" (16 bytes) + 32 raw bytes = 48 bytes total.

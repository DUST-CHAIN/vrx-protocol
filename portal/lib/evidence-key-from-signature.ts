// SIGNATURE-DERIVED EVIDENCE KEYPAIR (the #6 private-derive half, the real-wallet open path).
//
// ── THE PROBLEM THIS SOLVES ───────────────────────────────────────────────────────────────────────────────────
// The follow-on flagged a "derive the X25519 key straight from the NEAR wallet key" convenience. The direct
// construction (edwardsToMontgomeryPriv(ed25519_secret), in lib/evidence-wallet-derive's documented seam) needs the
// wallet's RAW ed25519 SECRET — which a real non-custodial wallet (Meteor / wallet-selector, lib/wallet.tsx) NEVER
// exports. So the direct derive only ever works for keys WE hold (demo / localnet god-mode), giving a real wallet
// user NO way to OPEN their sealed packs. That's the gap.
//
// ── THE CONSTRUCTION (works with a real non-custodial wallet) ─────────────────────────────────────────────────
// Instead of the wallet's secret, we use a DETERMINISTIC SIGNATURE as the seed. ed25519 signatures are deterministic
// (RFC 8032: same key + same message ⇒ byte-identical signature, every time, on every device). So:
//   1. the party signs ONE fixed, domain-separated NEP-413 message with their wallet (wallet.signMessage) — the SAME
//      operation the login handshake uses, the wallet never exposes its secret;
//   2. the resulting 64-byte signature is HKDF-SHA256'd (domain-separated) into a 32-byte X25519 PRIVATE key;
//   3. its X25519 PUBLIC key is the seal target the party REGISTERS once (lib/evidence-delivery-key.registerDelivery-
//      Key) — the registry is already the canonical, registry-FIRST seal target (resolveDeliveryKey), so the LIVE
//      seal path needs ZERO change: a signature-derived key slots in exactly like a minted one.
// The party re-derives the SAME keypair on any device by signing the same message again — nothing to back up, no
// secret ever leaves the wallet. This is the honest fulfilment of "you hold your own independently-openable copy".
//
// ── RELATION TO lib/evidence-wallet-derive (the PUBLIC half) ──────────────────────────────────────────────────
// evidence-wallet-derive.deliveryPubFromNearEd25519 (edwardsToMontgomeryPub(pubkey)) stays valid as a CONVENIENCE
// FALLBACK for keys we HOLD (demo/seed): for those the matching private side IS edwardsToMontgomeryPriv(secret). But
// its private side is UNREACHABLE for a real wallet, so it is NOT the real-wallet path. The registry-first resolution
// order means both coexist cleanly: a party who REGISTERS a signature-derived key is sealed to THAT (registry wins);
// a party who only has an on-chain pubkey and never registered falls back to the pub-derive (held-key convenience).
//
// ── KEY FORMATS (drop-in for the existing seal/open code) ─────────────────────────────────────────────────────
//   • PUBLIC  → base64 SPKI/DER X25519 (lib/evidence-wallet-derive.x25519RawPubToSpkiB64) — what registerDeliveryKey
//     + the sealer (lib/evidence-pack.parseDeliveryPublicKey) consume unchanged.
//   • PRIVATE → base64 PKCS8/DER X25519 — exactly what lib/evidence-open-browser.openPackInBrowser consumes unchanged.
//
// ── PRIVACY ──────────────────────────────────────────────────────────────────────────────────────────────
// The derive runs ONLY client-side with the party's own signature; the PRIVATE key is never sent anywhere (it only
// feeds in-browser decrypt). Only the PUBLIC key is registered (safe at rest — seal-only). No PII, no wallet secret.
//
// ── ISOMORPHIC ────────────────────────────────────────────────────────────────────────────────────────────────
// Pure @noble crypto (no WebCrypto, no Node fs) so it runs in the browser (the real use) AND under node/tsx for the
// interop test. The only platform-specific bit is base64, handled by a tiny helper that uses Buffer when present.

import { x25519 } from "@noble/curves/ed25519";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha256";
import { x25519RawPubToSpkiB64 } from "./evidence-wallet-derive";

// ── Fixed NEP-413 derivation challenge ────────────────────────────────────────────────────────────────────────
// For the derived key to be REPRODUCIBLE (same key on every device), every field the wallet signs over must be
// CONSTANT — including the nonce. This is deliberately DISTINCT from the login handshake (lib/wallet.establishSession),
// which uses a server-RANDOM nonce for freshness: a login proof must NOT double as an evidence-key seed. The 32-byte
// nonce is a fixed domain tag; the message + recipient identify the purpose. Changing ANY of these three rotates
// every party's derived key, so they are a frozen protocol constant (bump only with an explicit versioned migration).
export const EVIDENCE_KEY_MESSAGE = "Derive my VRX evidence key (sign to unlock your own sealed copies)";
export const EVIDENCE_KEY_RECIPIENT = "vrx-evidence-key/v1";
/** The fixed 32-byte derivation nonce (ASCII of a versioned tag, zero-padded to 32). Constant ⇒ reproducible. */
export const EVIDENCE_KEY_NONCE_B64 = toB64(fixedNonce());

function fixedNonce(): Uint8Array {
  const tag = "vrx-evidence-key-derive/v1______"; // 32 ASCII bytes exactly (padded with underscores)
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = tag.charCodeAt(i);
  return out;
}

const HKDF_SALT = "vrx-evidence-key-derive/salt/v1";
const HKDF_INFO = "vrx-evidence-key-derive/x25519-priv/v1";

/** The 16-byte PKCS8/DER prefix for an X25519 private key (algorithm id 1.3.101.110), then 32 raw key bytes = 48
 *  bytes total — the format lib/evidence-open-browser.openPackInBrowser imports via subtle.importKey("pkcs8", …).
 *  Confirmed against Node's generateKeyPairSync("x25519").privateKey.export({type:"pkcs8"}). */
const X25519_PKCS8_PREFIX = hexToBytes("302e020100300506032b656e04220420");

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}
function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
/** base64 of bytes — Buffer in node, btoa in the browser. */
function toB64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
/** bytes of base64 — Buffer in node, atob in the browser. */
function fromB64(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64.trim(), "base64"));
  const bin = atob(b64.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Wrap a raw 32-byte X25519 private key into base64 PKCS8/DER — the exact format openPackInBrowser consumes. */
export function x25519RawPrivToPkcs8B64(raw: Uint8Array): string {
  if (raw.length !== 32) throw new Error(`x25519 private key must be 32 bytes, got ${raw.length}`);
  return toB64(concat(X25519_PKCS8_PREFIX, raw));
}

export type DerivedEvidenceKeypair = {
  /** base64 PKCS8/DER X25519 private key — feeds lib/evidence-open-browser.openPackInBrowser (CLIENT-ONLY, never sent). */
  privateKeyB64: string;
  /** base64 SPKI/DER X25519 public key — register via lib/evidence-delivery-key so packs seal to it. */
  publicKeyB64: string;
};

/**
 * Derive a party's X25519 evidence keypair from a DETERMINISTIC ed25519 signature (base64, as the wallet emits it —
 * exactly `wallet.signMessage(...).signature`). The signature must be over EVIDENCE_KEY_MESSAGE / EVIDENCE_KEY_NONCE /
 * EVIDENCE_KEY_RECIPIENT (the fixed challenge above) for the result to be reproducible; this function does NOT verify
 * that binding (it only seeds from the bytes) — the caller obtains the signature by signing exactly that challenge.
 *
 * Pure + deterministic: same signature ⇒ same keypair, in the browser or under node. Throws on an unparseable /
 * wrong-length signature (ed25519 signatures are 64 bytes), so a garbage input fails loud rather than minting a weak key.
 */
export function deriveEvidenceKeypairFromSignature(signatureB64: string): DerivedEvidenceKeypair {
  const sig = fromB64(signatureB64);
  if (sig.length !== 64) throw new Error(`expected a 64-byte ed25519 signature, got ${sig.length} bytes`);
  // HKDF-SHA256 the signature into 32 bytes of X25519 private-key material (domain-separated salt+info). x25519's
  // scalar is clamped internally by @noble on use, so any 32-byte string is a valid private key.
  const priv = hkdf(sha256, sig, utf8(HKDF_SALT), utf8(HKDF_INFO), 32);
  const pub = x25519.getPublicKey(priv); // raw 32-byte X25519 public key
  return {
    privateKeyB64: x25519RawPrivToPkcs8B64(priv),
    publicKeyB64: x25519RawPubToSpkiB64(pub), // reuse the sealer's exact SPKI wrap (symmetry with the public half)
  };
}

function utf8(s: string): Uint8Array {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(s, "utf8"));
  return new TextEncoder().encode(s);
}

/** The fixed challenge the client must pass to wallet.signMessage to produce a derivable signature. Exposed so the
 *  UI (and tests) construct the SAME challenge the derive expects — a single source of truth for the three constants. */
export function evidenceKeyChallenge(): { message: string; recipient: string; nonceB64: string; nonce: Uint8Array } {
  return {
    message: EVIDENCE_KEY_MESSAGE,
    recipient: EVIDENCE_KEY_RECIPIENT,
    nonceB64: EVIDENCE_KEY_NONCE_B64,
    nonce: fixedNonce(),
  };
}

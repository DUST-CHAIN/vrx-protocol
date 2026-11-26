// IN-BROWSER EVIDENCE-PACK DECRYPT (the "open-in-browser for a pack" follow-on). CLIENT-ONLY (WebCrypto).
// The party opens a sealed evidence pack with THEIR OWN X25519 private key, entirely in the browser — the server
// NEVER sees the private key (it only ever SEALED to the public key; it cannot open). This is the honest fulfilment
// of the durability promise: "you hold your own independently-openable copy." ([[vrx-money-privacy-durability-fork]])
//
// ── MIRRORS THE SERVER SEAL EXACTLY (lib/evidence-pack.ts sealTo / openWith) ──────────────────────────────────
// The server seal is: X25519 ECDH(eph.priv, recipient.pub) → HKDF-SHA256(salt = ephPubDer || recipientPubDer,
// info = "vrx-evidence-pack-seal/v1", 32 bytes) → AES-256-GCM(wrapKey, iv, plaintext) → { ephPub, iv, tag, ct }.
// To OPEN we redo the SAME ECDH with the recipient PRIVATE key + the stored ephemeral PUBLIC key, derive the SAME
// wrap key, and AES-GCM-decrypt. Node splits ciphertext (`ct`) and auth tag (`tag`); WebCrypto's AES-GCM expects
// them CONCATENATED (ct || tag), so we join them here. Any mismatch (wrong key / tampered blob) throws on decrypt.
//
// ── KEY FORMATS ──────────────────────────────────────────────────────────────────────────────────────────────
// Public keys are base64 SPKI/DER (as the server exports them); the private key the party pastes is base64
// PKCS8/DER (exactly what the mint path returned / what generateDeliveryKeypair produces). WebCrypto imports both
// natively for the "X25519" algorithm.
//
// ── VERIFY ───────────────────────────────────────────────────────────────────────────────────────────────────
// After decrypt we re-hash the plaintext (SHA-256, hex) and compare to the pack's stored contentHash — the SAME
// tamper check the server does — so the party can confirm their opened copy is intact. The hash is UNSALTED (both
// sides must reach the same digest), matching lib/evidence-pack.evidenceContentHash.

/** The sealed-box shape as the server stores + the pack API returns it (base64/hex fields). */
export type SealedBoxWire = {
  recipientPub: string; // base64 SPKI/DER
  ephPub: string; // base64 SPKI/DER
  iv: string; // hex
  tag: string; // hex
  ct: string; // base64
};

const HKDF_INFO = "vrx-evidence-pack-seal/v1"; // MUST match lib/evidence-pack.deriveWrapKey

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function hexToBytes(hex: string): Uint8Array {
  const h = hex.trim();
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}
function bytesToHex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}
function concat(...arrs: Uint8Array[]): Uint8Array {
  const total = arrs.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrs) { out.set(a, off); off += a.length; }
  return out;
}

/**
 * Open a sealed evidence pack in the browser with the recipient's base64 PKCS8/DER X25519 private key.
 * Returns the decrypted payload (parsed JSON, or raw text if not JSON) + a `verified` flag (plaintext hashes back to
 * the stored contentHash). Throws on a key that can't import, a wrong key, or a tampered box (AES-GCM auth failure) —
 * the caller maps that to "that key didn't open this pack."
 *
 * SERVER NEVER INVOLVED: the private key is used only inside WebCrypto here; nothing is sent anywhere.
 */
export async function openPackInBrowser(
  sealed: SealedBoxWire,
  contentHash: string,
  recipientPrivB64: string
): Promise<{ payload: unknown; verified: boolean }> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto unavailable in this browser");

  // NB: the `as BufferSource` casts below satisfy TS 5.7's over-strict `Uint8Array<ArrayBufferLike>`→`BufferSource`
  // narrowing (the bytes are valid WebCrypto input at runtime); `{ name: "X25519" }` is a real WebCrypto algorithm
  // (Chrome/modern browsers) that the current lib-dom types don't yet enumerate — the cast is purely to appease types.
  const x25519 = { name: "X25519" } as unknown as AlgorithmIdentifier;

  // Import the recipient PRIVATE key (PKCS8) and the ephemeral PUBLIC key (SPKI), both X25519.
  const privKey = await subtle.importKey("pkcs8", b64ToBytes(recipientPrivB64) as BufferSource, x25519, false, ["deriveBits"]);
  const ephPub = await subtle.importKey("spki", b64ToBytes(sealed.ephPub) as BufferSource, x25519, false, []);

  // ECDH shared secret (32 bytes) — identical to Node diffieHellman(recipientPriv, ephPub).
  const shared = new Uint8Array(await subtle.deriveBits({ name: "X25519", public: ephPub } as unknown as AlgorithmIdentifier, privKey, 256));

  // HKDF-SHA256 with salt = ephPubDer || recipientPubDer, info = HKDF_INFO → 32-byte AES key. We must feed HKDF the
  // RAW shared secret as key material, with the SAME salt+info the server used.
  const salt = concat(b64ToBytes(sealed.ephPub), b64ToBytes(sealed.recipientPub));
  const hkdfKey = await subtle.importKey("raw", shared as BufferSource, "HKDF", false, ["deriveBits"]);
  const wrapBits = await subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: new TextEncoder().encode(HKDF_INFO) as BufferSource },
    hkdfKey,
    256
  );
  const aesKey = await subtle.importKey("raw", wrapBits, { name: "AES-GCM" }, false, ["decrypt"]);

  // WebCrypto expects ciphertext||tag; Node stored them separately.
  const ctPlusTag = concat(b64ToBytes(sealed.ct), hexToBytes(sealed.tag));
  const iv = hexToBytes(sealed.iv);
  const plainBuf = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv } as AesGcmParams, aesKey, ctPlusTag as BufferSource)); // throws on wrong key / tamper

  // Tamper check: re-hash the plaintext and compare to the stored contentHash (unsalted SHA-256 hex, as the server).
  const digest = new Uint8Array(await subtle.digest("SHA-256", plainBuf));
  const verified = bytesToHex(digest) === contentHash.trim().toLowerCase();

  const text = new TextDecoder().decode(plainBuf);
  let payload: unknown;
  try { payload = JSON.parse(text); } catch { payload = text; }
  return { payload, verified };
}

// AI attestation — the PURE parser for NEAR AI's TEE attestation report (: "advertise the TEE BIG
// time"). The AI desk + help widget run on NEAR AI Cloud → Qwen/Qwen3.8-27B, which runs inside a hardware secure
// enclave (Intel TDX + NVIDIA confidential-computing GPU, via the dstack stack). NEAR AI publishes a live,
// verifiable attestation report for the model at GET /v1/attestation/report?model=… — the cryptographic proof
// that the model really is running in a genuine TEE. This file turns that raw report into a small, HONEST,
// display-safe summary the trust panel can show (a "🔒 Confidential AI · verified enclave" exhibit).
//
// Split exactly like the rest of the trust surface (lib/ots-seal-eta, lib/ai-help-server): a PURE function here
// (no network, no clock, no secret) + a thin cached route (/api/ai-attestation) that fetches + fingerprints. The
// route caches like /api/ots-uptime + /api/vrx-liveness so we never hammer the endpoint. The report is PUBLIC
// (no auth) so this path holds no secret — nothing to leak.
//
// HONESTY GUARDS (hard — [[vrx-tee-attestation-display-idea]]). We state ONLY what the report proves:
//   • model_attestations present + model_name matches → OUR model runs in a TEE (this is the core, provable claim).
//   • the Intel TDX quote + NVIDIA GPU evidence exist → hardware enclave (Intel TDX CPU + confidential-compute GPU).
//   • the enclave's signing address → the key that signs responses from inside the enclave.
// We do NOT claim "every byte sealed end-to-end" (that'd need verifying the OHTTP transport-sealing, which we
// only note as present, not as a proven guarantee). We also do NOT re-verify the TDX quote against Intel's PCS
// here — we surface it + its fingerprint + where to verify, and say so plainly. Overclaiming a security property
// is worse than a modest true one.

import { createHash } from "crypto";

/** The raw report shape we read (only the fields we use — the real report has more). All optional: a provider
 *  change or a partial report must degrade to "unverified", never throw. */
export type RawAttestation = {
  model_attestations?: RawModelAttestation[];
  gateway_attestation?: { signing_address?: string; signing_algo?: string; intel_quote?: string } | null;
  ohttp_attestation?: unknown;
  ohttp_key_config?: unknown;
};

export type RawModelAttestation = {
  model_name?: string;
  signing_address?: string;
  signing_algo?: string;
  intel_quote?: string; // hex Intel TDX quote
  nvidia_payload?: string; // NVIDIA GPU confidential-compute evidence (SPDM)
  info?: {
    app_name?: string; // e.g. "dstack-nvidia-0.5.12" — the TEE stack
    mr_aggregated?: string; // aggregated measurement register (what's running)
    compose_hash?: string;
    os_image_hash?: string;
  } | null;
};

/** The honest, display-safe summary the trust panel renders. Everything here is either directly observed in the
 *  report or a deterministic fingerprint of it — no claim beyond what's attested. */
export type AttestationSummary = {
  /** true iff the report proves OUR model runs in a TEE (model_attestations present + model_name matches). */
  verified: boolean;
  /** the attested model name as the report states it (for display + the match check). */
  modelName: string | null;
  /** did the attested model_name match the model we actually call? (the "it's really OUR model" check). */
  modelMatches: boolean;
  /** short sha-256 fingerprint (first 16 hex) of the Intel TDX quote — a stable, quotable "quote id". */
  quoteFingerprint: string | null;
  /** full sha-256 of the Intel TDX quote (hex) — for the expandable proof / independent compare. */
  quoteSha256: string | null;
  /** the enclave signing address (the key that signs responses from inside the TEE), if present. */
  signingAddress: string | null;
  /** the signing algorithm the enclave uses (e.g. "ecdsa"). */
  signingAlgo: string | null;
  /** the TEE stack name from the report (e.g. "dstack-nvidia-0.5.12"), if present. */
  teeStack: string | null;
  /** aggregated measurement register (first 16 hex shown) — "what's running inside", if present. */
  measurement: string | null;
  /** is an Intel TDX CPU quote present? (hardware CPU enclave evidence) */
  hasIntelTdx: boolean;
  /** is NVIDIA GPU confidential-compute evidence present? (the model runs on a confidential GPU) */
  hasNvidiaGpu: boolean;
  /** is OHTTP transport attestation present? (we NOTE it — we do NOT claim end-to-end sealing is proven) */
  hasOhttp: boolean;
};

/** sha-256 of a hex string's BYTES. Returns null for empty/odd/non-hex input so a malformed quote degrades to
 *  "no fingerprint" rather than throwing. */
function sha256OfHex(hex: string | undefined | null): string | null {
  if (!hex || typeof hex !== "string") return null;
  const clean = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return null;
  try {
    return createHash("sha256").update(Buffer.from(clean, "hex")).digest("hex");
  } catch {
    return null;
  }
}

/** first 16 hex of a value (the short, quotable form), or null. */
function shortHex(v: string | null | undefined): string | null {
  if (!v || typeof v !== "string") return null;
  const clean = v.startsWith("0x") ? v.slice(2) : v;
  return clean.slice(0, 16) || null;
}

/**
 * Turn a raw NEAR AI attestation report into the honest display summary, given the model we actually call
 * (`expectedModel`, e.g. "Qwen/Qwen3.8-27B") so we can state "it's really OUR model" truthfully. PURE: no
 * network, no clock, no secret. A missing/partial report yields verified:false with whatever fields survived —
 * it never throws. `verified` requires BOTH a model attestation AND the model-name match (so a report for a
 * different model, or an empty one, is honestly "unverified").
 */
export function summarizeAttestation(raw: RawAttestation | null | undefined, expectedModel: string): AttestationSummary {
  const empty: AttestationSummary = {
    verified: false,
    modelName: null,
    modelMatches: false,
    quoteFingerprint: null,
    quoteSha256: null,
    signingAddress: null,
    signingAlgo: null,
    teeStack: null,
    measurement: null,
    hasIntelTdx: false,
    hasNvidiaGpu: false,
    hasOhttp: false,
  };
  if (!raw || typeof raw !== "object") return empty;

  const atts = Array.isArray(raw.model_attestations) ? raw.model_attestations : [];
  // Prefer the attestation whose model_name matches ours; fall back to the first if none matches (so we can
  // still show the report exists, just marked not-matching → verified:false).
  const match = atts.find((a) => normModel(a?.model_name) === normModel(expectedModel));
  const m = match ?? atts[0];

  const hasOhttp = raw.ohttp_attestation != null;
  if (!m) {
    // No model attestation at all. Still note whether transport attestation was present.
    return { ...empty, hasOhttp };
  }

  const modelName = typeof m.model_name === "string" ? m.model_name : null;
  const modelMatches = normModel(modelName) === normModel(expectedModel) && modelName != null;
  const quoteSha256 = sha256OfHex(m.intel_quote);
  const hasIntelTdx = typeof m.intel_quote === "string" && m.intel_quote.length > 0;
  const hasNvidiaGpu = typeof m.nvidia_payload === "string" && m.nvidia_payload.length > 0;

  return {
    // "verified" is the strict, honest bar: a real model attestation, it's our model, AND the Intel TDX quote
    // actually PARSED into a fingerprint (quoteSha256 != null). Requiring a parseable quote — not just a
    // non-empty intel_quote STRING — closes the overclaim hole an adversarial pass found: a hostile/
    // broken upstream could send `intel_quote: "not-a-quote"`, which is a non-empty string (hasIntelTdx true)
    // but no real quote; without this guard the pill would read "enclave attested" on unparseable garbage. We
    // prove only what we can actually fingerprint. Transport sealing is deliberately NOT part of this flag (we
    // don't prove it) — it's surfaced separately as hasOhttp.
    verified: Boolean(m) && modelMatches && hasIntelTdx && quoteSha256 !== null,
    modelName,
    modelMatches,
    quoteFingerprint: quoteSha256 ? quoteSha256.slice(0, 16) : null,
    quoteSha256,
    signingAddress: typeof m.signing_address === "string" ? m.signing_address : null,
    signingAlgo: typeof m.signing_algo === "string" ? m.signing_algo : null,
    teeStack: typeof m.info?.app_name === "string" ? m.info.app_name : null,
    measurement: shortHex(m.info?.mr_aggregated),
    hasIntelTdx,
    hasNvidiaGpu,
    hasOhttp,
  };
}

/** Normalize a model name for comparison: lowercased, trimmed. NEAR AI echoes the exact id we send, but guard
 *  against trivial case/space drift so the match check is robust. */
function normModel(s: string | null | undefined): string {
  return (s ?? "").trim().toLowerCase();
}

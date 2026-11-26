// GET /api/ai-attestation
//   → the honest, display-safe summary of NEAR AI's live TEE attestation for the model the VRX AI desk + help
//     widget actually run on (Qwen/Qwen3.8-27B by default). This is the SIBLING of /api/ots-uptime +
//     /api/vrx-liveness: those prove the Bitcoin-anchor + VRX self-checks are live; THIS one proves the AI layer
//     runs inside a verified hardware enclave — "when our AI handles your private deal, even the AI host can't
//  read it, and here's the live cryptographic proof" (: "advertise the TEE BIG time").
//
// The NEAR AI attestation report is PUBLIC (no auth) — so this route holds NO secret and can leak nothing. It
// fetches the raw report, fingerprints the Intel TDX quote server-side (sha-256), and returns only the honest
// summary (lib/ai-attestation). Cached in-process ~10 min: attestation changes only when the enclave is
// redeployed, so we must not hammer the endpoint from every browser.
//
// Degrades honestly: if the fetch fails / times out, we return verified:false (not a 500) and the pill shows a
// gentle "checking…". The honesty guards live in lib/ai-attestation — we claim only what the report proves.

import { NextResponse } from "next/server";
import { summarizeAttestation, type AttestationSummary, type RawAttestation } from "@/lib/ai-attestation";

export const dynamic = "force-dynamic"; // never HTTP-cache a liveness-style answer; we cache in-process

// The model the desk/help actually call — same resolution order as lib/ai-help-server (AI_PROVIDER_MODEL wins,
// legacy DEEPSEEK_MODEL is the fallback, default Qwen). We attest THIS model so the "it's really our model"
// check is truthful even if a deploy retunes the model via one env var.
const MODEL = process.env.AI_PROVIDER_MODEL || process.env.DEEPSEEK_MODEL || "Qwen/Qwen3.8-27B";
// The attestation endpoint base — derived from the provider base URL (same env seam), so a provider swap keeps
// attestation pointing at the same cloud.
const BASE = (process.env.AI_PROVIDER_BASE_URL || process.env.DEEPSEEK_BASE_URL || "https://cloud-api.near.ai/v1").replace(/\/+$/, "");

const FETCH_TIMEOUT_MS = 8_000; // the report is ~100 KB; generous but bounded
const CACHE_TTL_MS = 10 * 60_000; // attestation only changes on an enclave redeploy — refresh every ~10 min

type Cached = { summary: AttestationSummary; model: string; ts: number };
let cached: Cached | null = null;

// What a failed/absent fetch returns — the honest "we couldn't confirm right now" summary (NOT an error). Built
// from the pure summarizer over null so the shape always matches.
function unverified(): AttestationSummary {
  return summarizeAttestation(null, MODEL);
}

export async function GET() {
  const now = Date.now();
  if (cached && now - cached.ts < CACHE_TTL_MS) {
    return NextResponse.json({ model: cached.model, ...cached.summary });
  }

  let summary = unverified();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const url = `${BASE}/attestation/report?model=${encodeURIComponent(MODEL)}`;
    const r = await fetch(url, { cache: "no-store", signal: ctrl.signal });
    if (r.ok) {
      const raw = (await r.json()) as RawAttestation;
      summary = summarizeAttestation(raw, MODEL);
    }
  } catch {
    // network error / timeout / malformed JSON → stay unverified; degrade, never 500
  } finally {
    clearTimeout(t);
  }

  cached = { summary, model: MODEL, ts: now };
  return NextResponse.json({ model: MODEL, ...summary });
}

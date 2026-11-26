// GET /api/ots-uptime
//   → how many of the OpenTimestamps Bitcoin-calendar servers are reachable RIGHT NOW, as the honest signal
//  behind the "⧗ Bitcoin-anchored · N/4 live" bars. It is the TWIN of /api/chain-head: that
//     one proves the NEAR chain is moving; this one proves the Bitcoin-anchor layer (where VRX seals evidence)
//     is up and that confirmation of a stamped record is "fast, easy and basically always available."
//
// Why we ping the calendars DIRECTLY (not scrape uptime.opentimestamps.net): that public page is an updown.io
// HTML dashboard (~78 KB, no clean JSON, CORS-walled) — far too heavy to read from every browser. Instead we
// do server-side what the heartbeat does for NEAR: a cheap liveness HEAD/GET against each calendar's root and
// count how many answer. These are the four canonical OTS calendars the javascript-opentimestamps client uses.
//
// Honest + cheap: a short timeout per calendar, all four probed in parallel, result cached in-process for
// ~60 s (the calendars don't flap second-to-second; this keeps us polite to their servers and free for us).
// If a probe fails it just doesn't count — the UI shows "N/4" and degrades to "syncing" at 0/4, never errors.

import { NextResponse } from "next/server";

export const dynamic = "force-dynamic"; // never cache a liveness answer at the HTTP layer; we cache in-process

// The four canonical OpenTimestamps Bitcoin-calendar servers (same set the OTS client aggregates). Reachability
// of their root page is a sound, cheap liveness proxy — a down calendar won't serve it either.
const CALENDARS = [
  "https://alice.btc.calendar.opentimestamps.org/",
  "https://bob.btc.calendar.opentimestamps.org/",
  "https://finney.calendar.eternitywall.com/",
  "https://btc.calendar.catallaxy.com/",
] as const;

const PROBE_TIMEOUT_MS = 5_000; // a slow calendar still counts if it answers within this; past it we skip it
const CACHE_TTL_MS = 60_000; // calendars don't flap per-second — be polite + free; refresh ~once a minute

type OtsUptime = { total: number; up: number; ts: number };

let cached: OtsUptime | null = null;

// One cheap liveness probe: did this calendar answer at all within the timeout? We don't parse the body — a
// 200/300/even 4xx means the server is UP and reachable (the calendar is alive); only a timeout/network error
// (which aborts) counts as down. AbortController gives us the hard per-calendar ceiling.
async function probe(url: string): Promise<boolean> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    await fetch(url, { method: "GET", cache: "no-store", signal: ctrl.signal });
    return true; // it answered — the calendar is reachable
  } catch {
    return false; // timed out / network error — count as down
  } finally {
    clearTimeout(t);
  }
}

export async function GET() {
  const now = Date.now();
  if (cached && now - cached.ts < CACHE_TTL_MS) {
    return NextResponse.json(cached);
  }

  // Probe all four in parallel — the whole call is bounded by the single slowest probe (≤ PROBE_TIMEOUT_MS),
  // not their sum.
  const results = await Promise.all(CALENDARS.map((u) => probe(u)));
  const up = results.filter(Boolean).length;
  cached = { total: CALENDARS.length, up, ts: now };
  return NextResponse.json(cached);
}

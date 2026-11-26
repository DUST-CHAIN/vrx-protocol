// GET /api/vrx-liveness
//   → how many of VRX's OWN independent liveness checks are passing RIGHT NOW, as the honest signal behind
//  the "◆ VRX live · N/M checks" bars. It is the SIBLING of /api/ots-uptime: that one counts
//     reachable Bitcoin-calendar servers (the Bitcoin-anchor layer); THIS one counts the independent checks
//     that VRX itself runs — chain-reading, the event indexer's freshness, the availability snapshot's
//     freshness, RPC health, and the background poller. Together the two bars read as "density of independent
//     checks passing" — trust comes not from one computer's uptime but from MANY layers confirming each other.
//
// Why it matters (Niko's concern): the honest answer to "how do we trust the computers stay up?" is
// NOT "trust our box". It's that your record is anchored to NEAR + Bitcoin (neither ours), and on top of that
// VRX runs several independent self-checks you can watch go green. If VRX's box died, your sealed record still
// exists on-chain — provable without us. These bars make that density VISIBLE and ambient.
//
// Every check reuses a signal the app ALREADY computes (no new polling of the chain beyond the one head read
// chain-head already does). Cheap + cached in-process ~15s so every open browser polling this stays free and
// polite. Degrades honestly: a failed read just doesn't count — the UI shows "N/M" and never errors.

import { NextResponse } from "next/server";
import { providers } from "near-api-js";
import { serverProvidersKeyless } from "@/lib/config";
import { getCursor } from "@/lib/events";
import { loadSnapshot } from "@/lib/status-store";
import { isPollerRunning } from "@/lib/indexer-poller";
import { escalationActive } from "@/lib/fastnear-escalation";
import { otsQueueSummary } from "@/lib/ots-anchor";
import { sealEta, type SealEta } from "@/lib/ots-seal-eta";

export const dynamic = "force-dynamic"; // never cache a liveness answer at the HTTP layer; we cache in-process

const CACHE_TTL_MS = 15_000; // these signals move slowly; one refresh every ~15s keeps every browser free

// Freshness thresholds — how recent a signal must be to count as "passing". Generous on purpose: these are
// "is the layer alive and roughly current", not SLAs. A stale-but-present signal still degrades honestly.
const INDEXER_FRESH_MS = 10 * 60_000; // event mirror synced within 10 min = fresh (the poller tails continuously)
const SNAPSHOT_FRESH_MS = 15 * 60_000; // an availability snapshot filled within 15 min = fresh (idle cadence is 10m)

// The keyless (free-tier) provider pool — same set chain-head uses. A liveness check must NEVER burn a reserve
// key, so we read the head off the free providers and, separately, report RPC health off the escalation flag.
const PROVIDERS = serverProvidersKeyless(providers);

export type LivenessCheck = {
  key: string; // stable id
  label: string; // short human label for the bar tooltip / overlay row
  ok: boolean; // is this check passing right now?
  detail: string; // one honest line of what we observed
};

type Liveness = { total: number; up: number; checks: LivenessCheck[]; sealEta: SealEta; ts: number };

let cached: Liveness | null = null;

/** Can we read the NEAR chain head off the free pool right now? (The chain-reading check — reuses chain-head's logic.) */
async function readHead(): Promise<{ ok: boolean; height: number | null }> {
  for (let i = 0; i < PROVIDERS.length; i++) {
    try {
      const block = await PROVIDERS[i].block({ finality: "optimistic" });
      return { ok: true, height: block.header.height };
    } catch {
      /* try next provider */
    }
  }
  return { ok: false, height: null };
}

export async function GET() {
  const now = Date.now();
  if (cached && now - cached.ts < CACHE_TTL_MS) {
    return NextResponse.json(cached);
  }

  // Run the independent checks. Each is wrapped so one failing read can't take down the aggregator — a thrown
  // check just counts as "not passing" (ok:false), never a 500. The whole thing degrades, it doesn't break.
  const checks: LivenessCheck[] = [];

  // 1) CHAIN-READING — VRX can read the live NEAR chain head right now (the same read the heartbeat beats on).
  try {
    const head = await readHead();
    checks.push({
      key: "chain",
      label: "Chain read",
      ok: head.ok,
      detail: head.ok ? `reading NEAR head #${head.height}` : "no free RPC provider answered (throttled or down)",
    });
  } catch {
    checks.push({ key: "chain", label: "Chain read", ok: false, detail: "chain-head read errored" });
  }

  // The indexer subsystem (event mirror + availability poller) is OPT-IN via VRX_INDEXER=1 (the box sets it;
  // a bare dev session doesn't). When it's deliberately OFF, its checks don't APPLY — so we omit them from the
  // set entirely rather than showing false-red "failing" bars for a subsystem an operator chose not to run. A
  // check should only ever be red for a genuine FAULT, never for a configuration choice (honest-signal rule).
  const indexerEnabled = process.env.VRX_INDEXER === "1";

  if (indexerEnabled) {
    // 2) INDEXER FRESHNESS — the on-chain EVENT mirror synced recently (the token/attestation replay stays current).
    try {
      const cur = await getCursor();
      const age = now - cur.syncedAt;
      const ok = cur.syncedAt > 0 && age < INDEXER_FRESH_MS;
      checks.push({
        key: "indexer",
        label: "Event indexer",
        ok,
        detail: cur.syncedAt > 0 ? `last sync ${Math.round(age / 1000)}s ago · ${cur.count} events` : "not synced yet",
      });
    } catch {
      checks.push({ key: "indexer", label: "Event indexer", ok: false, detail: "indexer cursor unreadable" });
    }

    // 3) AVAILABILITY SNAPSHOT — at least one building's live-availability snapshot was filled recently.
    try {
      const snap = await loadSnapshot();
      const filledAts = Object.values(snap).map((b) => b.filledAt || 0).filter((t) => t > 0);
      const newest = filledAts.length ? Math.max(...filledAts) : 0;
      const age = now - newest;
      const ok = newest > 0 && age < SNAPSHOT_FRESH_MS;
      checks.push({
        key: "snapshot",
        label: "Availability",
        ok,
        detail: newest > 0 ? `freshest snapshot ${Math.round(age / 1000)}s ago · ${filledAts.length} building(s)` : "no snapshot yet",
      });
    } catch {
      checks.push({ key: "snapshot", label: "Availability", ok: false, detail: "snapshot store unreadable" });
    }
  }

  // 4) RPC HEALTH — we're serving reads on the FREE keyless tier (not in an escalation / reserve-key-burn window).
  //  escalationActive === true means a 429 burst forced us onto a paid reserve key; that's "degraded but
  //    serving", so we report it honestly as NOT-green rather than pretending everything's nominal.
  try {
    const escalated = escalationActive();
    checks.push({
      key: "rpc",
      label: "RPC health",
      ok: !escalated,
      detail: escalated ? "rate-limited: fell back to a reserve key (degraded)" : "serving on the free keyless tier",
    });
  } catch {
    checks.push({ key: "rpc", label: "RPC health", ok: false, detail: "rpc health unreadable" });
  }

  // 5) POLLER — the background availability poller loop is running (keeps #3 warm; a dead loop means stale data
  //    soon). Only applies when the indexer subsystem is enabled (it's what starts the poller); otherwise omit it.
  if (indexerEnabled) {
    try {
      const running = isPollerRunning();
      checks.push({
        key: "poller",
        label: "Poller",
        ok: running,
        detail: running ? "background availability poller is running" : "poller not running",
      });
    } catch {
      checks.push({ key: "poller", label: "Poller", ok: false, detail: "poller state unreadable" });
    }
  }

  // The honest next-Bitcoin-seal window (lib/ots-seal-eta) from the REAL OTS queue state — never a fake countdown.
  // Best-effort: if the store is unreadable we fall back to the idle statement rather than failing the aggregator.
  let eta: SealEta;
  try {
    eta = sealEta(await otsQueueSummary(), now);
  } catch {
    eta = { headline: "A Bitcoin seal is requested each time you create a record.", detail: "", hasPending: false };
  }

  const up = checks.filter((c) => c.ok).length;
  cached = { total: checks.length, up, checks, sealEta: eta, ts: now };
  return NextResponse.json(cached);
}

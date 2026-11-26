"use client";

// VrxLivenessBars — the SIBLING of OtsUptimeBars. Where the OTS bars count reachable Bitcoin-
// calendar servers (the Bitcoin-anchor layer, not ours), THESE bars count VRX's OWN independent liveness
// checks: chain-reading, the event indexer's freshness, the availability snapshot's freshness, RPC health,
// and the background poller. One little bar per check, lit green when it's passing.
//
// The point is DENSITY OF INDEPENDENT CHECKS (the phrase): trust in a privacy system isn't "trust our one
// computer's uptime" — it's that many independent layers are confirming each other, LIVE, and you can watch
// them go green. Your sealed record lives on NEAR + Bitcoin regardless; these bars show the operator's own
// machinery is healthy on top of that. Stacked just above the Bitcoin-anchor bars so the two read together.
//
// It polls /api/vrx-liveness (a cheap in-process-cached aggregator of signals the app already computes — no
// extra chain load beyond the one head read the heartbeat already does). CLICKING opens the same full-screen
// Trust overlay the OTS bars open. Degrades honestly: a failed read → "checking" (grey), never an error.

import { useCallback, useEffect, useRef, useState } from "react";
import { T } from "@/lib/theme";
import { OPEN_TRUST_OVERLAY_EVENT } from "@/components/OtsUptimeBars";

const POLL_MS = 20_000; // signals move slowly + the route caches 15s; this stays polite + free

type Phase = "init" | "live" | "syncing";

export default function VrxLivenessBars() {
  const [phase, setPhase] = useState<Phase>("init");
  const [up, setUp] = useState(0);
  const [total, setTotal] = useState(5);

  const poll = useCallback(async () => {
    try {
      const r = await fetch("/api/vrx-liveness", { cache: "no-store" });
      const j = await r.json();
      if (typeof j.up === "number" && typeof j.total === "number") {
        setUp(j.up);
        setTotal(j.total);
        // Live when at least one check passed; 0/N (or a failed read) degrades to "syncing".
        setPhase(j.up > 0 ? "live" : "syncing");
      } else {
        setPhase("syncing");
      }
    } catch {
      setPhase("syncing");
    }
  }, []);

  const pollRef = useRef(poll);
  pollRef.current = poll;
  useEffect(() => {
    void pollRef.current();
    const t = setInterval(() => void pollRef.current(), POLL_MS);
    return () => clearInterval(t);
  }, []);

  const open = useCallback(() => {
    window.dispatchEvent(new CustomEvent(OPEN_TRUST_OVERLAY_EVENT));
  }, []);

  // All green reads as fully "live"; any check down while we have data reads as a partial (amber on the down
  // bars, below), but the pill color stays the confident accent as long as the chain read (the headline) is up.
  const headline = phase === "live" ? T.accent : T.dim;
  const label = phase === "syncing" || phase === "init" ? "checking" : `${up}/${total} checks`;
  const title =
    phase === "live"
      ? `VRX liveness: ${up} of ${total} of VRX's own independent checks are passing right now (chain-reading, event indexer, availability, RPC health, poller). Trust comes from the DENSITY of independent checks — not one computer's uptime. Your record lives on NEAR + Bitcoin regardless. Click for the full trust & verification panel.`
      : "Checking VRX's own liveness signals — your in-system record is valid regardless. Click to see how VRX's proof + privacy work.";

  return (
    <button
      type="button"
      onClick={open}
      title={title}
      aria-label={`VRX liveness status: ${label}. Open the trust & verification panel.`}
      style={{
        position: "fixed",
        // Nested SIDE-BY-SIDE with the Bitcoin-anchor bars: both sit on the SAME bottom row,
        // this pill just RIGHT of centre and the OTS pill just left, so the two trust signals read as one
        // horizontal pair instead of a vertical stack. Robust to each pill's own width (anchored at centre + a gap).
        bottom: "max(10px, env(safe-area-inset-bottom))",
        left: "50%",
        transform: "translateX(5px)",
        zIndex: 40, // same band as the OTS bars; below the help puck
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        fontSize: 11,
        fontWeight: 600,
        color: headline,
        background: T.bg2,
        border: `1px solid ${T.borderSoft}`,
        borderRadius: 999,
        padding: "4px 12px",
        cursor: "pointer",
        whiteSpace: "nowrap",
        letterSpacing: 0.2,
        userSelect: "none",
        boxShadow: "0 2px 10px rgba(0,0,0,0.35)",
      }}
    >
      {/* The VRX glyph + one bar per check: green (with the heartbeat pulse) when passing, amber-pulse when a
          check is DOWN while we're live ("degraded, retrying"), neutral grey while still checking. */}
      <span aria-hidden style={{ fontSize: 12, lineHeight: 1, color: headline }}>
        ◆
      </span>
      <span aria-hidden style={{ display: "inline-flex", alignItems: "flex-end", gap: 2, height: 12 }}>
        {Array.from({ length: total }).map((_, i) => {
          const lit = i < up && phase === "live";
          const down = phase === "live" && i >= up;
          return (
            <span
              key={i}
              className={lit ? "vrx-heartbeat" : down ? "vrx-amber-pulse" : undefined}
              style={{
                display: "inline-block",
                width: 3,
                height: 6 + ((i % 3) + 1) * 2,
                borderRadius: 1,
                background: lit ? T.vetted : down ? T.hold : T.border,
              }}
            />
          );
        })}
      </span>
      <span style={{ opacity: 0.9 }}>VRX live</span>
      <span style={{ opacity: 0.55, fontWeight: 500 }}>· {label}</span>
    </button>
  );
}

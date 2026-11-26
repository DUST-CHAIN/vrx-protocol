"use client";

// OtsUptimeBars — an always-on, honest signal at the bottom of every screen that the Bitcoin-
// anchor layer VRX seals evidence into is UP. It is the TWIN of the LiveHeartbeat (which proves the NEAR chain
// is moving): four little bars, one per OpenTimestamps Bitcoin-calendar server, lit green when reachable. OTS
// calendars are up ~always (it's rare even one is down), so this reads as a quietly reassuring "your stamped
// evidence can be confirmed, fast + basically always" — ambient trust, not a claim you have to take on faith.
//
// It polls /api/ots-uptime (a cheap server-side probe of the four calendars, cached ~60s) and shows "N/4 live".
// CLICKING it opens the full-screen Trust overlay (dispatched as a window event the TrustOverlay listens for) —
// the bars are the entry point; the overlay is the payload (your own verified data + the whole VRX trust story).
//
// Cost: one light fetch per poll (60s), shared app-wide. Degrades honestly: 0/4 or a failed read → "syncing"
// (grey), never an error. Respects prefers-reduced-motion via the existing .vrx-heartbeat CSS on the live dot.

import { useCallback, useEffect, useRef, useState } from "react";
import { T } from "@/lib/theme";

const POLL_MS = 60_000; // calendars don't flap; the route itself caches 60s, so this stays polite + free

export const OPEN_TRUST_OVERLAY_EVENT = "vrx:open-trust-overlay";

type Phase = "init" | "live" | "syncing";

export default function OtsUptimeBars() {
  const [phase, setPhase] = useState<Phase>("init");
  const [up, setUp] = useState(0);
  const [total, setTotal] = useState(4);

  const poll = useCallback(async () => {
    try {
      const r = await fetch("/api/ots-uptime", { cache: "no-store" });
      const j = await r.json();
      if (typeof j.up === "number" && typeof j.total === "number") {
        setUp(j.up);
        setTotal(j.total);
        // Live when at least one calendar answered; 0/N (or a failed read) degrades to "syncing".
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

  const liveColor = phase === "live" ? T.vetted : T.dim;
  const label = phase === "syncing" || phase === "init" ? "checking" : `${up}/${total} live`;
  const title =
    phase === "live"
      ? `Bitcoin-anchor layer: ${up} of ${total} OpenTimestamps calendar servers reachable right now. Your sealed evidence can be confirmed against Bitcoin — fast and basically always available. Click to see your own verified records and how VRX protects them.`
      : "Checking the Bitcoin-anchor layer — your in-system record is valid regardless; this is just the live reachability check. Click to learn how VRX's proof + privacy work.";

  return (
    <button
      type="button"
      onClick={open}
      title={title}
      aria-label={`Bitcoin-anchor trust status: ${label}. Open the trust & verification panel.`}
      style={{
        position: "fixed",
        bottom: "max(10px, env(safe-area-inset-bottom))",
        // Nested SIDE-BY-SIDE with the VRX-liveness pill: this pill sits just LEFT of centre, the
        // liveness pill just right, both on the same bottom row — one horizontal pair, not a vertical stack.
        left: "50%",
        transform: "translateX(calc(-100% - 5px))",
        zIndex: 40, // below the help puck (which is higher) but above page content
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        fontSize: 11,
        fontWeight: 600,
        color: liveColor,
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
      {/* The anchor glyph + four bars, one per calendar: a bar is green when that calendar answered, grey when
          not. The leftmost "live" bars also carry the gentle heartbeat pulse so the signal reads as alive. */}
      <span aria-hidden style={{ fontSize: 13, lineHeight: 1, color: liveColor }}>
        ⧗
      </span>
      <span aria-hidden style={{ display: "inline-flex", alignItems: "flex-end", gap: 2, height: 12 }}>
        {Array.from({ length: total }).map((_, i) => {
          const lit = i < up && phase === "live";
          // A reachable calendar's bar is green (with the heartbeat pulse); a DOWN bar — only while we're actually
          // LIVE and that calendar didn't answer — pulses warning-amber ("retrying"), not flat grey.
          // During "checking"/"syncing" (no data yet) the bars stay neutral grey, not amber (nothing's wrong yet).
          const down = phase === "live" && i >= up;
          return (
            <span
              key={i}
              className={lit ? "vrx-heartbeat" : down ? "vrx-amber-pulse" : undefined}
              style={{
                display: "inline-block",
                width: 3,
                // Stagger the heights a touch so it reads as "bars", not a block.
                height: 6 + ((i % 3) + 1) * 2,
                borderRadius: 1,
                background: lit ? T.vetted : down ? T.hold : T.border,
              }}
            />
          );
        })}
      </span>
      <span style={{ opacity: 0.9 }}>Bitcoin-anchored</span>
      <span style={{ opacity: 0.55, fontWeight: 500 }}>· {label}</span>
    </button>
  );
}

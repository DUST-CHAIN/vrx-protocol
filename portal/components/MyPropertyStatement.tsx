"use client";

// MyPropertyStatement (the design docs) — the "My property" owner view. Where the
// flat "My payments" list interleaves a multi-unit owner's payments chronologically, this surface groups BY
// UNIT: one card per unit the buyer holds, showing the payment PLAN they already agreed, now FROZEN with each
// line marked paid / upcoming — plus the roll-up (paid-of-total, remaining, next due) and, once settled, a
// proud "✓ Owned — paid in full" framing with the building on the map.
//
// PURE REUSE — it composes what already exists, builds no new primitive:
//   • the statement figures + schedule come straight from the server's /api/payments?buyer= `statements[]`
//     (computeLedgerStatus — the SAME variance engine the developer deal view uses; we never re-derive here);
//   • the schedule is rendered in the pre-booking PaymentCalculator's statement idiom (colour-dot lines) so the
//     buyer RECOGNISES the plan they agreed, now ticked off;
//   • the map reuses LocationMap over the gated /api/buyer/building-geo route (the owner holds a unit here, so
//     the anti-browsing gate is already open to them).
//
// PRIVACY: the buyer sees ONLY their OWN money — never commission or VRX's cut. All figures via the
// currency helper; the building/unit refs are the public display slugs already shown throughout /buyer.

import { useEffect, useState } from "react";
import LocationMap from "@/components/LocationMap";
import { useMoneyFull } from "@/lib/currency";
import type { BuildingGeo } from "@/lib/catalog-client";
import { card } from "@/lib/ui";
import { T } from "@/lib/theme";

// Mirror of the server's BuyerStatement shape (app/api/payments/route.ts). Kept local so this client file
// doesn't import the route module.
type StatementLine = {
  label: string;
  dueUsd: number;
  dueAt?: number;
  kind: string;
  paid: boolean;
};
type BuyerStatement = {
  requestId: string;
  building: string;
  unit: string;
  unitLabel: string;
  priceUsd: number;
  paidToDateUsd: number;
  scheduledTotalUsd: number;
  remainingUsd: number;
  pctPaid: number;
  owned: boolean;
  variance: string;
  lines: StatementLine[];
  nextDue?: { label: string; dueUsd: number; dueAt?: number };
  lateByDays?: number;
};

// Colour each schedule line's dot by its origin — the SAME palette the pre-booking planner uses, so the frozen
// statement reads as the plan the buyer already saw. An upcoming line is dimmed; a paid line is ticked green.
const KIND_COLOR: Record<string, string> = {
  deposit: T.accent,
  on_contract: "#8a6bff",
  instalment: T.vetted,
  on_key: T.hold,
  furniture: T.hold,
  booking_fee: T.faint,
  schedule: T.accent,
};

function fmtDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/**
 * The owner surface. `account` is the proven buyer (the host page already derives it). Loads the per-unit
 * statements from the buyer-scoped payments read and renders one proud card per unit. Renders nothing when the
 * buyer holds no unit with a sealed plan + money in motion (a fresh walk-in sees the normal browse funnel).
 */
export default function MyPropertyStatement({ account }: { account: string }) {
  const money = useMoneyFull();
  const [statements, setStatements] = useState<BuyerStatement[] | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let live = true;
    fetch(`/api/payments?buyer=${encodeURIComponent(account)}`)
      .then((r) => r.json())
      .then((j) => {
        if (!live) return;
        setStatements((j.statements ?? []) as BuyerStatement[]);
      })
      .catch(() => {
        if (live) setStatements([]);
      });
    return () => {
      live = false;
    };
  }, [account, reloadKey]);

  if (!statements || statements.length === 0) return null;

  return (
    <section style={{ marginTop: 20 }}>
      <h2 style={{ fontSize: 18, margin: "0 0 4px" }}>My property</h2>
      <p style={{ fontSize: 13.5, opacity: 0.7, lineHeight: 1.5, margin: "0 0 14px", maxWidth: 640 }}>
        Each unit you hold, with the payment plan you agreed — what you&apos;ve paid, what&apos;s left, and
        what&apos;s next. A unit shows as <strong style={{ color: T.vetted }}>Owned</strong> once it&apos;s paid in
        full.
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        {statements.map((s) => (
          <UnitCard key={s.requestId} s={s} account={account} money={money} onPaid={() => setReloadKey((k) => k + 1)} />
        ))}
      </div>
    </section>
  );
}

function UnitCard({ s, account, money, onPaid }: { s: BuyerStatement; account: string; money: (usd: number) => string; onPaid: () => void }) {
  const [geo, setGeo] = useState<BuildingGeo | undefined>(undefined);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

  // Pay the NEXT due installment in $VRX. The SERVER derives which line + the amount (never the client) — we only
  // say "pay the next one on this unit". On success we ask the parent to refetch so the statement + stage advance.
  async function payNext() {
    if (paying) return;
    setPaying(true);
    setPayError(null);
    try {
      const r = await fetch("/api/pay-installment", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ account, building: s.building, unit: s.unit }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        setPayError(typeof j?.error === "string" ? j.error : "Could not pay — please try again.");
        return;
      }
      onPaid(); // refetch the statements → the line ticks paid, next due advances, stage lifts
    } catch {
      setPayError("Could not reach the payment service — please try again.");
    } finally {
      setPaying(false);
    }
  }

  // The owner already holds a unit in this building, so the anti-browsing geo gate is open to them — fetch the
  // building's location for the "your home on the map" framing. Absent-safe: no geo → LocationMap renders nothing.
  useEffect(() => {
    if (!s.building) return;
    let live = true;
    fetch(`/api/buyer/building-geo?account=${encodeURIComponent(account)}&building=${encodeURIComponent(s.building)}`)
      .then((r) => (r.ok ? r.json() : { geo: null }))
      .then((j) => {
        if (live && j?.geo) setGeo(j.geo as BuildingGeo);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [s.building, account]);

  const pct = Math.round(s.pctPaid);

  return (
    <div style={{ ...card, marginTop: 0, padding: "16px 16px 14px" }}>
      {/* Header — unit + owned/in-progress badge */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 16.5, fontWeight: 700, color: T.text }}>{s.unitLabel}</span>
        {s.owned ? (
          <span style={{ fontSize: 12.5, fontWeight: 700, color: T.vetted, border: `1px solid ${T.vetted}`, borderRadius: 999, padding: "2px 10px", background: "rgba(56,211,159,0.08)" }}>
            ✓ Owned — paid in full
          </span>
        ) : (
          <span style={{ fontSize: 12.5, fontWeight: 600, color: T.hold }}>Reserved — payment in progress</span>
        )}
      </div>

      {/* Roll-up — paid of total, remaining, next due */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 20px", marginTop: 8, fontSize: 13 }}>
        <span style={{ color: T.dim }}>
          Paid <strong style={{ color: T.text, fontFamily: T.mono }}>{money(s.paidToDateUsd)}</strong> of{" "}
          <span style={{ color: T.dim, fontFamily: T.mono }}>{money(s.scheduledTotalUsd)}</span>
        </span>
        {!s.owned && s.remainingUsd > 0 && (
          <span style={{ color: T.dim }}>
            Remaining <strong style={{ color: T.text, fontFamily: T.mono }}>{money(s.remainingUsd)}</strong>
          </span>
        )}
        {s.nextDue && !s.owned && (
          <span style={{ color: (s.lateByDays ?? 0) > 0 ? T.danger : T.hold }}>
            Next: {s.nextDue.label} · {money(s.nextDue.dueUsd)}
            {s.nextDue.dueAt !== undefined ? ` · due ${fmtDate(s.nextDue.dueAt)}` : ""}
            {(s.lateByDays ?? 0) > 0 ? ` · overdue ${s.lateByDays}d` : ""}
          </span>
        )}
      </div>

      {/* Progress bar — paid of the whole plan at a glance */}
      <div style={{ marginTop: 10, height: 8, borderRadius: 999, overflow: "hidden", background: T.bg2, border: `1px solid ${T.borderSoft}` }}>
        <div style={{ width: `${pct}%`, height: "100%", background: s.owned ? T.vetted : T.accent, transition: "width 0.25s ease" }} />
      </div>
      <div style={{ fontSize: 11, color: T.faint, marginTop: 4 }}>{pct}% paid</div>

      {/* Pay the next due line in $VRX — the real completion action (#3b). Server derives the amount; this
          just says "pay the next one". Shown only while there's a forward line (hidden once owned). */}
      {s.nextDue && !s.owned && (
        <div style={{ marginTop: 12 }}>
          <button
            type="button"
            onClick={payNext}
            disabled={paying}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              fontSize: 13,
              fontWeight: 650,
              color: paying ? T.dim : "#0b0f17",
              background: paying ? T.bg2 : T.vetted,
              border: `1px solid ${T.vetted}`,
              borderRadius: 8,
              padding: "8px 14px",
              cursor: paying ? "default" : "pointer",
              transition: "opacity 0.15s ease",
            }}
          >
            {paying ? "Paying…" : `Pay ${s.nextDue.label} · ${money(s.nextDue.dueUsd)}`}
          </button>
          <div style={{ fontSize: 11, color: T.faint, marginTop: 5 }}>
            Paid from your $VRX balance, straight to the developer — sealed to your record.
          </div>
          {payError && <div style={{ fontSize: 12, color: T.danger, marginTop: 6 }}>{payError}</div>}
        </div>
      )}

      {/* The frozen plan — each agreed line marked paid / upcoming (recognisably the pre-booking statement). */}
      <div style={{ marginTop: 14, borderTop: `1px solid ${T.borderSoft}`, paddingTop: 12 }}>
        <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.6, textTransform: "uppercase", color: T.faint, marginBottom: 8 }}>
          Your payment plan
        </div>
        {s.lines.length === 0 ? (
          <div style={{ fontSize: 12.5, color: T.dim }}>No scheduled lines on this plan.</div>
        ) : (
          s.lines.map((l, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "5px 0", opacity: l.paid ? 1 : 0.62 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, color: l.paid ? T.text : T.dim }}>
                {l.paid ? (
                  <span style={{ color: T.vetted, fontWeight: 700, width: 14, textAlign: "center" }}>✓</span>
                ) : (
                  <span style={{ width: 8, height: 8, borderRadius: 2.5, background: KIND_COLOR[l.kind] ?? T.accent, display: "inline-block", marginLeft: 3, marginRight: 3 }} />
                )}
                {l.label}
                {l.dueAt !== undefined && !l.paid && <span style={{ fontSize: 11.5, color: T.faint }}>· due {fmtDate(l.dueAt)}</span>}
              </span>
              <span style={{ fontFamily: T.mono, fontSize: 13, fontWeight: l.paid ? 600 : 500, color: l.paid ? T.vetted : T.dim }}>{money(l.dueUsd)}</span>
            </div>
          ))
        )}
      </div>

      {/* Your home on the map — the proud right-brain half (reuse LocationMap; absent-safe). */}
      {geo && (
        <div style={{ marginTop: 14, borderTop: `1px solid ${T.borderSoft}`, paddingTop: 12 }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.6, textTransform: "uppercase", color: T.faint, marginBottom: 8 }}>
            Where it is
          </div>
          <LocationMap geo={geo} height={200} />
        </div>
      )}
    </div>
  );
}

"use client";

// ── MyPurchasesButton ([[vrx-buyer-purchases-tray]]) ──────────────────────────────────────────────────
//  (phone-test): "couldn't find my purchases/payments." The PurchasesTray + payment panels only render
// at the BOTTOM of the browse view and vanish entirely when the buyer has nothing yet — so a buyer with a
// completed deal had no obvious, persistent "where are my things" home. This is that home: a small button that
// lives in the account status strip (visible on EVERY buyer view — browse / building / profile), carries a live
// count badge, and jumps the buyer straight to their "My purchases" tray.
//
// HONEST EMPTY CASE: the button is ALWAYS present (that's the point — a persistent entry point), but the tray
// renders nothing until a reservation exists. So when the count is 0, clicking must NOT scroll to a tray that
// isn't there (a dead jump reads as "broken"). Instead it shows a one-line inline hint — "No purchases yet;
// reserve a unit and it'll appear here." When count > 0 it calls onJump (parent switches to browse + scrolls the
// tray into view). Pure presentation; reads the same /api/buyer/purchases feed the tray does (no mint).

import { useState } from "react";
import { T } from "@/lib/theme";
import { useBuyerPurchaseCount } from "@/lib/useBuyerPurchaseCount";

export default function MyPurchasesButton({
  account,
  onJump,
}: {
  account: string;
  // Called when the buyer has at least one purchase — the parent switches to the browse view and scrolls the
  // PurchasesTray into view. Not called in the empty case (nothing to scroll to).
  onJump: () => void;
}) {
  const { live, closed } = useBuyerPurchaseCount(account);
  const total = live + closed;
  const [hintOpen, setHintOpen] = useState(false);

  const onClick = () => {
    if (total > 0) {
      setHintOpen(false);
      onJump();
    } else {
      // Nothing to jump to — give honest feedback in place rather than scrolling to an absent tray.
      setHintOpen((o) => !o);
    }
  };

  return (
    <div style={{ position: "relative" }}>
      <button
        onClick={onClick}
        aria-label={total > 0 ? `My purchases (${live} active)` : "My purchases — none yet"}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 7,
          background: T.panel,
          border: `1px solid ${total > 0 ? "rgba(56,211,159,0.35)" : T.border}`,
          color: total > 0 ? T.vetted : T.dim,
          borderRadius: 999,
          padding: "5px 12px",
          fontSize: 13,
          fontWeight: 600,
          cursor: "pointer",
          whiteSpace: "nowrap",
        }}
      >
        <span aria-hidden>🧾</span>
        My purchases
        {/* The badge counts LIVE reservations (the actionable ones); past deals live inside the tray's archive. */}
        {live > 0 && (
          <span
            aria-hidden
            style={{
              minWidth: 18,
              height: 18,
              padding: "0 5px",
              borderRadius: 999,
              background: T.vetted,
              color: "#07130d",
              fontSize: 11,
              fontWeight: 700,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {live}
          </span>
        )}
      </button>

      {/* Empty-state hint — only when the buyer has no purchases AND tapped the button. Dismisses on next tap. */}
      {hintOpen && total === 0 && (
        <div
          role="status"
          style={{
            position: "absolute",
            top: "calc(100% + 8px)",
            right: 0,
            zIndex: 40,
            width: "min(260px, 70vw)",
            padding: "9px 12px",
            borderRadius: 10,
            background: "#13203a",
            color: "#dce6ff",
            border: "1px solid rgba(120,160,240,0.45)",
            boxShadow: "0 12px 40px rgba(0,0,0,0.5)",
            fontSize: 12.5,
            lineHeight: 1.5,
          }}
        >
          No purchases yet. Reserve a unit with the desk and it’ll appear here — your reservation, draft agreement
          and payment status, all in one place.
        </div>
      )}
    </div>
  );
}

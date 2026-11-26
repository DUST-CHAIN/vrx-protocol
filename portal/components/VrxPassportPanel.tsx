"use client";

// ── VrxPassportPanel — the HOLDER UI for the VRX Passport ([[vrx-passport-portable-identity]]) ───────────
// "Show my VRX Passport": renders the holder's OWN scannable vetted-identity card. It reads the live vetting
// picture from /api/identity/status (the SAME public read IdentityStatusBadge uses — no new chain read), resolves
// the holder's role(s) from the already-resolved session role, and renders the card via the pure
// lib/vrx-passport-card renderer INTO an iframe srcDoc (the card is self-contained offline HTML — it renders
// identically here, saved to disk, or re-rendered by the future public validator route). Offers "Download card".
//
// HONEST by construction: the card's own [on-chain]/[holder]/[planned] tags make clear what's chain-proven vs
// decoration. The card embeds a REAL scannable QR → the public validator route /v/[account] (shipped), where
// a stranger re-checks the live verdict and can ask the holder for an NEP-413 live-presence proof. This panel is
// the HOLDER side: show + download your own card (as HTML or PNG).
//
// Additive + non-load-bearing: if the status can't be read it degrades to a short notice, never blocks a flow.

import { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { T } from "@/lib/theme";
import { cardHtmlToPngBlob, downloadBlob } from "@/lib/card-to-png";
import { renderVrxPassportCard, passportRolesFromAppRole } from "@/lib/vrx-passport-card";
import DealDocumentPackPanel from "@/components/DealDocumentPackPanel";
import type { Role } from "@/lib/role";
import type { VettingStatusView } from "@/lib/identity-revocation";

type CurrentStatus = { account: string; state: "active" | "revoked"; since: number; reasonCode?: string; label: string };
type IdentityStatus = {
  account: string;
  current: CurrentStatus;
  issuance: Array<{ status: "pending" | "proven" | "failed"; label: string; stampedAt: number; provenAt: number | null }>;
  issuanceLabels: string[];
};

export default function VrxPassportPanel({
  account,
  role,
  displayName,
  validatorBase,
  defaultOpen = false,
}: {
  /** The holder's connected account (from useRole.accountId / useWallet). */
  account: string;
  /** The holder's resolved session role (from useRole.role). */
  role: Role | null;
  /** Optional display name [holder-supplied] — falls back to the account handle. */
  displayName?: string;
  /** Optional origin for the (planned) validator URL shown as a pointer, e.g. "https://vrx.poolo.org". */
  validatorBase?: string;
  /** Start expanded — the dedicated "My VRX passport" full-width view (launched from ⚙ Settings) opens the
   *  card straight away; the dashboard-slot mounts keep the default collapsed toggle. */
  defaultOpen?: boolean;
}) {
  const [data, setData] = useState<IdentityStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(defaultOpen);

  useEffect(() => {
    if (!open || !account) return;
    let live = true;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
    const qs = new URLSearchParams({ account });
    if (tz) qs.set("tz", tz);
    fetch(`/api/identity/status?${qs.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: IdentityStatus | null) => {
        if (live) {
          setData(j);
          setLoaded(true);
        }
      })
      .catch(() => live && setLoaded(true));
    return () => {
      live = false;
    };
  }, [open, account]);

  const roles = useMemo(() => passportRolesFromAppRole(role), [role]);

  // The best "vetted as of" label: prefer a PROVEN anchor, else the newest (mirrors IdentityStatusBadge).
  const vettedAsOfLabel = useMemo(() => {
    if (!data) return undefined;
    return (
      data.issuanceLabels.find((_, i) => data.issuance[i]?.status === "proven") ?? data.issuanceLabels[0] ?? undefined
    );
  }, [data]);

  const validatorUrl = useMemo(() => {
    const base = (validatorBase || (typeof window !== "undefined" ? window.location.origin : "")).replace(/\/+$/, "");
    return account ? `${base}/v/${encodeURIComponent(account)}` : undefined;
  }, [validatorBase, account]);

  // Generate a REAL scannable QR encoding the validator URL (a POINTER, never PII). Rendered to a data-URI so the
  // self-contained card embeds it with no external fetch. Best-effort — the renderer shows a placeholder if absent.
  const [qrSrc, setQrSrc] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!validatorUrl) {
      setQrSrc(undefined);
      return;
    }
    let live = true;
    QRCode.toDataURL(validatorUrl, { margin: 0, width: 160, errorCorrectionLevel: "M" })
      .then((u) => live && setQrSrc(u))
      .catch(() => live && setQrSrc(undefined));
    return () => {
      live = false;
    };
  }, [validatorUrl]);

  // The self-contained card HTML (only built once we have the live status). The /api/identity/status `current`
  // widens reasonCode to string; narrow it back to the VettingStatusView the pure renderer expects (it only reads
  // state + label, so the cast is safe and keeps the renderer's typed contract honest).
  const cardHtml = useMemo(() => {
    if (!data) return null;
    const status = data.current as VettingStatusView;
    return renderVrxPassportCard({
      account,
      displayName: displayName || account,
      roles,
      status,
      vettedAsOfLabel,
      reference: account,
      validatorUrl,
      qrSrc,
    });
  }, [data, account, displayName, roles, vettedAsOfLabel, validatorUrl, qrSrc]);

  const safeName = useMemo(() => account.replace(/[^a-z0-9._-]/gi, "_"), [account]);
  const [pngBusy, setPngBusy] = useState(false);
  const [pngError, setPngError] = useState(false);

  function downloadHtml() {
    if (!cardHtml) return;
    downloadBlob(new Blob([cardHtml], { type: "text/html" }), `vrx-passport-${safeName}.html`);
  }

  // PNG export — render the self-contained card to an image via native canvas (lib/card-to-png, no new dep). Best-
  // effort: if a browser can't snapshot (old/locked-down), surface a one-line hint and leave the HTML download.
  async function downloadPng() {
    if (!cardHtml || pngBusy) return;
    setPngBusy(true);
    setPngError(false);
    try {
      const blob = await cardHtmlToPngBlob(cardHtml, { scale: 2 });
      downloadBlob(blob, `vrx-passport-${safeName}.png`);
    } catch {
      setPngError(true);
    } finally {
      setPngBusy(false);
    }
  }

  if (!account) return null;

  return (
    <div style={{ margin: "14px 0" }}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 8,
          fontSize: 13,
          fontWeight: 600,
          color: T.text,
          background: "linear-gradient(135deg,rgba(61,125,255,0.14),rgba(56,211,159,0.12))",
          border: `1px solid ${T.border}`,
          borderRadius: 10,
          padding: "8px 14px",
          cursor: "pointer",
        }}
      >
        <span
          aria-hidden
          style={{
            width: 18,
            height: 18,
            borderRadius: 5,
            background: "linear-gradient(135deg,#3d7dff,#38d39f)",
            display: "inline-block",
          }}
        />
        {open ? "Hide my VRX Passport" : "Show my VRX Passport"}
      </button>

      {open && (
        <div style={{ marginTop: 12 }}>
          {!loaded && <div style={{ fontSize: 12, color: T.dim }}>Loading your passport…</div>}
          {loaded && !data && (
            <div style={{ fontSize: 12, color: T.dim }}>
              No vetting record found for this account yet — your passport appears once VRX vets you.
            </div>
          )}
          {cardHtml && (
            <>
              <iframe
                title="VRX Passport card"
                srcDoc={cardHtml}
                sandbox=""
                style={{
                  width: "100%",
                  maxWidth: 460,
                  height: 620,
                  border: `1px solid ${T.border}`,
                  borderRadius: 14,
                  background: "#0a0e17",
                }}
              />
              <div style={{ marginTop: 10, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={downloadPng}
                  disabled={pngBusy}
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: T.text,
                    background: T.panel,
                    border: `1px solid ${T.border}`,
                    borderRadius: 8,
                    padding: "7px 13px",
                    cursor: pngBusy ? "default" : "pointer",
                    opacity: pngBusy ? 0.6 : 1,
                  }}
                >
                  {pngBusy ? "Saving…" : "⬇ Save as image (PNG)"}
                </button>
                <button
                  type="button"
                  onClick={downloadHtml}
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: T.dim,
                    background: "transparent",
                    border: `1px solid ${T.border}`,
                    borderRadius: 8,
                    padding: "7px 13px",
                    cursor: "pointer",
                  }}
                >
                  ⬇ Download as HTML
                </button>
                <span style={{ fontSize: 11, color: T.dim }}>
                  Scan the QR to verify this passport live.
                </span>
              </div>
              {pngError && (
                <div style={{ marginTop: 6, fontSize: 11, color: "#e8b84b" }}>
                  Couldn&apos;t render a PNG in this browser — use “Download as HTML” and open it to print or screenshot.
                </div>
              )}
              {/* Item 2 — the PRIVATE half: the holder's deal documents with a •••• sign-to-reveal gate over
                  amounts/terms/custody. The card above is public-safe; this seals the money to the holder's own key.
                  Renders nothing if the holder has no deals. */}
              <DealDocumentPackPanel account={account} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

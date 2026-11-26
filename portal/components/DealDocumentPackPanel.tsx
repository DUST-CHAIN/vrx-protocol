"use client";

// ── DealDocumentPackPanel (passport item 2 — the progressive-reveal deal pack) ──────────────────────────
// Sits BELOW the public VRX Passport card (the card is public-safe; this is the private half). Lists the holder's
// deal documents with a card-safe PUBLIC header each (building · unit · stage · fingerprint) and a •••• SIGN-TO-
// REVEAL gate over the PRIVATE body (amounts · price terms · ownership/custody). Reveal is the proven evidence-pack
// path: sign a fixed NEP-413 challenge (useWallet.deriveEvidenceKey) → derive the X25519 key → fetch the sealed
// box (/api/evidence/packs/[packId], caller-scoped) → decrypt entirely in the browser (lib/evidence-open-browser).
// The server never sees the private key; it only ever sealed to the public key.
//
// HONEST by construction: the public header NEVER shows an amount — a stranger (or an over-the-shoulder glance) sees
// only "a deal exists at stage X, fingerprint abc…". The money appears ONLY after the holder signs. The content-hash
// is surfaced as the CROSS-PARTY MATCH ANCHOR (point): the same deal content hashes identically no matter
// who it's sealed to, so a holder and (later) the developer can prove their copies match — e.g. in a dispute.
//
// Additive + fail-safe: renders nothing if the holder has no deals. If a reveal can't run (no real wallet in demo
// mode), it says so plainly and leaves the headers — never a leak, never a dead surface.

import { useCallback, useEffect, useMemo, useState } from "react";
import { T } from "@/lib/theme";
import { useWallet } from "@/lib/wallet";
import { openPackInBrowser, type SealedBoxWire } from "@/lib/evidence-open-browser";
import type { DealPackPrivateBody } from "@/lib/deal-document-pack";

type PublicHeader = {
  dealRef: string;
  building: string;
  unit: string;
  developer: string;
  stage: string;
  stageLabel: string;
  issuedAt: number;
  revision: number;
};
type Listing = { header: PublicHeader; packId: string | null; closed: boolean };
type ListResult = { listings: Listing[]; hasDeliveryKey: boolean };

const fmtUsd = (n: number): string =>
  Number.isFinite(n) ? `$${Math.round(n).toLocaleString("en-US")}` : "—";
const fmtDate = (ms: number): string =>
  new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export default function DealDocumentPackPanel({ account }: { account: string }) {
  const { realConnected, deriveEvidenceKey } = useWallet();
  const [data, setData] = useState<ListResult | null>(null);
  const [loaded, setLoaded] = useState(false);

  // Reveal state — ONE deal open at a time. The derived key is held in memory only (re-derivable by signing again);
  // never shown to the holder as a must-save secret, never sent to the server.
  const [openRef, setOpenRef] = useState<string | null>(null);
  const [derivedPriv, setDerivedPriv] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [revealed, setRevealed] = useState<{ dealRef: string; body: DealPackPrivateBody; verified: boolean; contentHash: string } | null>(null);
  const [revealErr, setRevealErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/passport/deal-packs?account=${encodeURIComponent(account)}`);
      const j: ListResult = r.ok ? await r.json() : { listings: [], hasDeliveryKey: false };
      setData({ listings: Array.isArray(j.listings) ? j.listings : [], hasDeliveryKey: !!j.hasDeliveryKey });
    } catch {
      setData({ listings: [], hasDeliveryKey: false });
    } finally {
      setLoaded(true);
    }
  }, [account]);

  useEffect(() => {
    if (account) load();
  }, [account, load]);

  // Sign-to-reveal: derive the key from the wallet (sign the fixed challenge), then fetch + decrypt the sealed body.
  // The derive registers the holder's PUBLIC key server-side, so a seal-on-read on the NEXT list load produces a packId
  // even if the holder had no key when the panel first loaded — hence we re-load after a first-time derive.
  const reveal = useCallback(
    async (listing: Listing) => {
      setRevealing(true);
      setRevealErr(null);
      setRevealed(null);
      try {
        // 1. Ensure we have the holder's private key (derive once; reuse for subsequent reveals this session).
        let priv = derivedPriv;
        if (!priv) {
          const kp = await deriveEvidenceKey();
          if (!kp) {
            setRevealErr(
              realConnected
                ? "Couldn't derive your key from the wallet. Please try again."
                : "Connect your real wallet to reveal your deal documents — in demo mode there's no wallet signature to derive your private key."
            );
            return;
          }
          priv = kp.privateKeyB64;
          setDerivedPriv(priv);
        }

        // 2. If this deal has no sealed body yet (holder had no key at list time), re-load so seal-on-read seals it now.
        let packId = listing.packId;
        if (!packId) {
          await load();
          // After registering the key, re-fetch THIS listing's packId from a fresh scoped list.
          const r = await fetch(`/api/passport/deal-packs?account=${encodeURIComponent(account)}`);
          const j: ListResult = r.ok ? await r.json() : { listings: [], hasDeliveryKey: false };
          packId = j.listings.find((l) => l.header.dealRef === listing.header.dealRef)?.packId ?? null;
        }
        if (!packId) {
          setRevealErr("Your deal documents are being prepared — try reveal again in a moment.");
          return;
        }

        // 3. Fetch the sealed box (caller-scoped) + decrypt ENTIRELY in the browser. The key never leaves the client.
        const pr = await fetch(`/api/evidence/packs/${encodeURIComponent(packId)}?account=${encodeURIComponent(account)}`);
        if (!pr.ok) {
          setRevealErr(pr.status === 404 ? "Deal document not found." : "Couldn't fetch your sealed documents.");
          return;
        }
        const pj = (await pr.json()) as { packId: string; sealed: SealedBoxWire; contentHash: string };
        const out = await openPackInBrowser(pj.sealed, pj.contentHash, priv);
        setRevealed({ dealRef: listing.header.dealRef, body: out.payload as DealPackPrivateBody, verified: out.verified, contentHash: pj.contentHash });
      } catch {
        // openPackInBrowser throws on a wrong key / tampered box (AES-GCM auth fail). Signing again always re-derives
        // the SAME key, so a genuine wrong-key here means the pack wasn't sealed to this holder.
        setRevealErr("Couldn't open these documents with your key (they may not be sealed to this account).");
      } finally {
        setRevealing(false);
      }
    },
    [account, derivedPriv, deriveEvidenceKey, realConnected, load]
  );

  const toggle = useCallback((dealRef: string) => {
    setRevealed(null);
    setRevealErr(null);
    setOpenRef((cur) => (cur === dealRef ? null : dealRef));
  }, []);

  const listings = data?.listings ?? [];
  const nothing = loaded && listings.length === 0;

  // Renders nothing until the holder actually has deals — keep the passport clean for a brand-new account.
  if (!account || nothing) return null;
  if (!loaded) return null;

  return (
    <div
      style={{
        background: T.panel,
        border: `1px solid ${T.border}`,
        borderRadius: 12,
        padding: "12px 14px",
        marginTop: 12,
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <strong style={{ fontSize: 13 }}>📄 Your deal documents</strong>
        <span style={{ fontSize: 11, color: T.dim }}>· sign to reveal the private details</span>
      </div>
      <p style={{ margin: "6px 0 0", fontSize: 11.5, color: T.dim, lineHeight: 1.5 }}>
        Each deal&apos;s amounts and terms stay sealed to you. Only you can reveal them — by signing with your wallet.
        The fingerprint below is the same on every copy, so you and the developer can always prove your records match.
      </p>

      <ul style={{ listStyle: "none", margin: "10px 0 0", padding: 0, display: "grid", gap: 8 }}>
        {listings.map((l) => {
          const h = l.header;
          const isOpen = openRef === h.dealRef;
          const thisRevealed = revealed && revealed.dealRef === h.dealRef ? revealed : null;
          return (
            <li
              key={h.dealRef}
              style={{
                display: "grid",
                gap: 8,
                padding: "8px 10px",
                background: l.closed ? "rgba(255,255,255,0.03)" : "rgba(56,211,159,0.06)",
                border: `1px solid ${T.border}`,
                borderRadius: 10,
                opacity: l.closed ? 0.78 : 1,
              }}
            >
              {/* PUBLIC header — card-safe, no amounts. */}
              <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontWeight: 600, fontSize: 12.5 }}>
                  {h.building} · {h.unit}
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 600,
                    color: l.closed ? T.dim : T.vetted,
                    border: `1px solid ${l.closed ? T.border : T.vetted}`,
                    borderRadius: 999,
                    padding: "1px 8px",
                  }}
                >
                  {l.closed ? "Closed" : h.stageLabel}
                </span>
                <span style={{ fontSize: 11, color: T.dim }}>· {fmtDate(h.issuedAt)}</span>
                <button
                  onClick={() => toggle(h.dealRef)}
                  style={{
                    marginLeft: "auto",
                    fontSize: 11,
                    fontWeight: 600,
                    color: isOpen ? T.text : T.accent,
                    background: "transparent",
                    border: `1px solid ${isOpen ? T.border : T.accent}`,
                    borderRadius: 999,
                    padding: "2px 11px",
                    cursor: "pointer",
                  }}
                >
                  {isOpen ? "Hide" : "•••• Reveal"}
                </button>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 10.5, color: T.dim }}>
                <span>Developer: {h.developer}</span>
                <span style={{ marginLeft: "auto", fontFamily: T.mono, color: T.faint }}>ref {h.dealRef.slice(0, 10)}…</span>
              </div>

              {/* The reveal gate + the revealed private body. */}
              {isOpen && (
                <div style={{ display: "grid", gap: 8, paddingTop: 2, borderTop: `1px solid ${T.border}` }}>
                  {!thisRevealed && (
                    <>
                      <p style={{ margin: "6px 0 0", fontSize: 11, color: T.faint }}>
                        The amounts and terms for this deal are sealed. {realConnected
                          ? "Sign once with your wallet to reveal them — your key is derived on your device and never sent to VRX."
                          : "Connect your real wallet to reveal them — your key is derived from your signature, on your device."}
                      </p>
                      <button
                        onClick={() => reveal(l)}
                        disabled={revealing}
                        style={{
                          justifySelf: "start",
                          fontSize: 12,
                          fontWeight: 600,
                          color: "#fff",
                          background: T.accent,
                          border: "none",
                          borderRadius: 8,
                          padding: "6px 13px",
                          cursor: revealing ? "default" : "pointer",
                          opacity: revealing ? 0.6 : 1,
                        }}
                      >
                        {revealing ? "Signing…" : derivedPriv ? "🔓 Reveal with my key" : "🔑 Sign to reveal"}
                      </button>
                      {revealErr && <p style={{ margin: 0, fontSize: 10.5, color: T.danger }}>{revealErr}</p>}
                    </>
                  )}

                  {thisRevealed && <RevealedBody body={thisRevealed.body} verified={thisRevealed.verified} contentHash={thisRevealed.contentHash} />}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ── The revealed PRIVATE body — amounts, terms, custody. Rendered only after a successful client-side decrypt. ──
// The content fingerprint (contentHash) is shown HERE, inside the revealed body — NOT on the public header. It is the
// hash of the full private body (which carries the price, a low-entropy field), so publishing it openly would let the
// amount be brute-forced (lib/evidence-pack privacy note). It is safe here because the viewer already holds the
// plaintext; it is the CROSS-PARTY MATCH ANCHOR — two parties who have each revealed compare this to prove their
// copies are byte-identical (court-match concern).
function RevealedBody({ body, verified, contentHash }: { body: DealPackPrivateBody; verified: boolean; contentHash: string }) {
  const rows = useMemo(() => body.schedule ?? [], [body.schedule]);
  return (
    <div style={{ display: "grid", gap: 10, paddingTop: 4 }}>
      <div style={{ fontSize: 10.5, color: verified ? T.vetted : T.hold }}>
        {verified
          ? "✓ Revealed and verified intact (matches the sealed fingerprint)."
          : "⚠ Revealed, but the fingerprint did NOT match — the copy may be altered."}
      </div>

      {/* AMOUNTS */}
      <section>
        <div style={sectionLabel}>Amounts</div>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 12.5 }}>
          <span>
            <span style={{ color: T.dim }}>Price</span>{" "}
            <strong>{fmtUsd(body.priceUsd)}</strong>
          </span>
          <span>
            <span style={{ color: T.dim }}>Deposit</span>{" "}
            <strong>{fmtUsd(body.depositUsd)}</strong>
            {body.depositRefundable && <span style={{ fontSize: 10.5, color: T.vetted }}> · refundable</span>}
          </span>
        </div>
      </section>

      {/* PAYMENT SCHEDULE */}
      {rows.length > 0 && (
        <section>
          <div style={sectionLabel}>Payment schedule</div>
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 3 }}>
            {rows.map((r, i) => (
              <li key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, gap: 12 }}>
                <span style={{ color: T.dim }}>{r.label}</span>
                <span style={{ fontFamily: T.mono }}>{fmtUsd(r.amountUsd)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* TERMS */}
      <section>
        <div style={sectionLabel}>Terms</div>
        <div style={{ display: "grid", gap: 3, fontSize: 12 }}>
          <Row k="Ownership structure" v={body.terms.ownership} />
          <Row k="Proposed signing" v={fmtDate(body.terms.proposedSigningAt)} />
          <Row k="VRX approved" v={body.terms.vrxApproved ? "Yes" : "Not yet"} />
        </div>
      </section>

      {/* CUSTODY / ON-CHAIN REFS */}
      <section>
        <div style={sectionLabel}>Custody &amp; references</div>
        <div style={{ display: "grid", gap: 3, fontSize: 11.5 }}>
          <Row k="Deal reference" v={body.custody.dealRef} mono />
          {body.custody.confirmedAt !== undefined && <Row k="Confirmed" v={fmtDate(body.custody.confirmedAt)} />}
          {body.custody.contractSignedAt !== undefined && <Row k="Contract signed" v={fmtDate(body.custody.contractSignedAt)} />}
          {body.custody.completedAt !== undefined && <Row k="Completed" v={fmtDate(body.custody.completedAt)} />}
          <Row k="Content fingerprint" v={`${contentHash.slice(0, 16)}…`} mono />
        </div>
        <p style={{ margin: "4px 0 0", fontSize: 10, color: T.faint, lineHeight: 1.5 }}>
          This fingerprint is identical on every party&apos;s copy of this deal. You and the developer can compare it
          to prove both records are the same — e.g. in a dispute.
        </p>
      </section>

      {/* KYC — a [planned] slot (deferred, D-). Honest: shaped for the future leg, never raw KYC. */}
      <section>
        <div style={sectionLabel}>Identity (KYC)</div>
        <div style={{ fontSize: 11, color: T.faint, display: "flex", alignItems: "center", gap: 6 }}>
          <span
            style={{
              fontSize: 9.5,
              fontWeight: 700,
              color: T.hold,
              border: `1px solid ${T.hold}`,
              borderRadius: 4,
              padding: "0 5px",
              textTransform: "uppercase",
              letterSpacing: 0.4,
            }}
          >
            Planned
          </span>
          <span>{body.kyc.note}</span>
        </div>
      </section>
    </div>
  );
}

function Row({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
      <span style={{ color: T.dim }}>{k}</span>
      <span style={mono ? { fontFamily: T.mono, wordBreak: "break-all", textAlign: "right" } : { textAlign: "right" }}>{v}</span>
    </div>
  );
}

const sectionLabel: React.CSSProperties = {
  fontSize: 10,
  textTransform: "uppercase",
  letterSpacing: 0.6,
  color: T.dim,
  marginBottom: 4,
  fontWeight: 600,
};

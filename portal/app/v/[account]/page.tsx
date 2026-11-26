"use client";

// ── VRX Passport public VALIDATOR — /v/[account] (slice 2) ───────────────────────────────────────────────
// The SCAN TARGET. When anyone scans a VRX Passport QR (or opens /v/<account>), this PUBLIC page re-checks the
// chain and re-renders the SAME card + a ✓/✗ verdict: "this account is genuinely VRX-vetted, right now, not
// revoked" — for ANY role. This is Tier-1 trust from the design: no holder action, anyone verifies the CARD
// against the same chain/contract, WITHOUT VRX in the loop and WITHOUT exposing any KYC.
//
// PUBLIC by design (no wallet, no demo flag): it reads /api/identity/status (public, counterparty-visible — the
// vetting badge is meant to be seen by the other side of a deal) for the verdict, and the public /api/view role
// fan-out (get_owner/node/org/peer, server-cached) for the role pills. NO PII is ever read or shown — the account
// handle is public, the status is a neutral projection, roles are on-chain registration state. The QR a scanner
// just used encodes a POINTER (this URL), never documents.
//
// LIVE + REVOCABLE is the moat: scan a card AFTER a revocation → this page re-reads the chain and shows ✗. The
// proof is current, not a snapshot. Tier-2 (live wallet-sign proof that the holder IS the account) is the next
// slice; this page states honestly that it verifies the CARD, and that live-presence proof is coming.

import { use, useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { renderVrxPassportCard, passportRolesFromAppRole, type PassportRole } from "@/lib/vrx-passport-card";
import { resolveRoleFromReads, type Role } from "@/lib/role";
import { resolveChainProof, type ChainProof } from "@/lib/passport-chain-proof";
import { getOwner, getNode, getOrg, getPeer } from "@/lib/vrx";
import { useWallet } from "@/lib/wallet";
import type { VettingStatusView } from "@/lib/identity-revocation";

type CurrentStatus = { account: string; state: "active" | "revoked"; since: number; reasonCode?: string; label: string };
type IdentityStatus = {
  account: string;
  current: CurrentStatus;
  issuance: Array<{ status: "pending" | "proven" | "failed"; label: string; stampedAt: number; provenAt: number | null; provenBlock: number | null }>;
  issuanceLabels: string[];
};

export default function PassportValidator({ params }: { params: Promise<{ account: string }> }) {
  const { account: rawAccount } = use(params);
  const account = decodeURIComponent(rawAccount || "").trim();

  const [status, setStatus] = useState<IdentityStatus | null>(null);
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [roles, setRoles] = useState<PassportRole[]>([]);
  const [chainProof, setChainProof] = useState<ChainProof | null>(null);
  const [qrSrc, setQrSrc] = useState<string | undefined>(undefined);

  // Tier-2 live-presence proof state (slice 3): the holder signs a fresh challenge to prove they ARE this account.
  const { provePassportPresence, realConnected } = useWallet();
  const [proving, setProving] = useState(false);
  const [proof, setProof] = useState<"idle" | "ok" | "fail">("idle");

  async function proveLive() {
    if (!account) return;
    setProving(true);
    setProof("idle");
    try {
      const ok = await provePassportPresence(account);
      setProof(ok ? "ok" : "fail");
    } catch {
      setProof("fail");
    } finally {
      setProving(false);
    }
  }

  // 1) The VERDICT — vetting status (the actual trust claim).
  useEffect(() => {
    if (!account) {
      setStatusLoaded(true);
      return;
    }
    let live = true;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
    const qs = new URLSearchParams({ account });
    if (tz) qs.set("tz", tz);
    fetch(`/api/identity/status?${qs.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: IdentityStatus | null) => {
        if (live) {
          setStatus(j);
          setStatusLoaded(true);
        }
      })
      .catch(() => live && setStatusLoaded(true));
    return () => {
      live = false;
    };
  }, [account]);

  // 2) ROLE pills + the LITERAL on-chain confirmation (3a). A single live fan-out of the four contract
  //    views (get_owner/node/org/peer) feeds BOTH: the role pills (decoration) AND the chain-proof verdict —
  //    "a live contract read confirms this account is registered on-chain" is the thing we can honestly call
  //    "checked against the chain", distinct from the Bitcoin-anchor (issuance) + VRX-record (revocation) claims.
  useEffect(() => {
    if (!account) return;
    let live = true;
    (async () => {
      const [owner, node, org, peer] = await Promise.all([
        getOwner().catch(() => null),
        getNode(account).catch(() => null),
        getOrg(account).catch(() => null),
        getPeer(account).catch(() => null),
      ]);
      if (!live) return;
      const reads = { accountId: account, owner, node, org, peer };
      const appRole: Role = resolveRoleFromReads(reads);
      setRoles(passportRolesFromAppRole(appRole));
      setChainProof(resolveChainProof(reads)); // same reads, no second fan-out
    })();
    return () => {
      live = false;
    };
  }, [account]);

  // 3) The QR on the re-rendered card (encodes THIS validator URL — a pointer, never PII).
  const validatorUrl = useMemo(() => {
    const base = (typeof window !== "undefined" ? window.location.origin : "").replace(/\/+$/, "");
    return account ? `${base}/v/${encodeURIComponent(account)}` : undefined;
  }, [account]);
  useEffect(() => {
    if (!validatorUrl) return;
    let live = true;
    QRCode.toDataURL(validatorUrl, { margin: 0, width: 160, errorCorrectionLevel: "M" })
      .then((u) => live && setQrSrc(u))
      .catch(() => live && setQrSrc(undefined));
    return () => {
      live = false;
    };
  }, [validatorUrl]);

  const vettedAsOfLabel = useMemo(() => {
    if (!status) return undefined;
    return (
      status.issuanceLabels.find((_, i) => status.issuance[i]?.status === "proven") ??
      status.issuanceLabels[0] ??
      undefined
    );
  }, [status]);

  // The Bitcoin BLOCK LINK (3b): the specific block that anchored a PROVEN issuance, so "Bitcoin-anchored"
  // becomes a CLICKABLE, independently-verifiable proof (mempool.space). Only when a proven issuance carries a
  // height — honest-degrade to no link otherwise (a proof may be proven without a captured height; and in dev the
  // store has no real anchors at all → this stays absent, which is correct). A height reveals nothing about WHAT
  // was anchored. ⚠ BOX-VERIFICATION OWED: real attestations only accrue on the box over hours.
  const provenBlockUrl = useMemo(() => {
    if (!status) return undefined;
    const proven = status.issuance.find((v) => v.status === "proven" && typeof v.provenBlock === "number" && v.provenBlock > 0);
    return proven?.provenBlock ? `https://mempool.space/block/${proven.provenBlock}` : undefined;
  }, [status]);

  const cardHtml = useMemo(() => {
    if (!status) return null;
    const current = status.current as VettingStatusView;
    return renderVrxPassportCard({
      account,
      displayName: account, // the validator has no holder-supplied name; show the account (honest — no invented name)
      roles,
      status: current,
      vettedAsOfLabel,
      reference: `VRX-ID · ${account}`,
      validatorUrl,
      qrSrc,
    });
  }, [status, account, roles, vettedAsOfLabel, validatorUrl, qrSrc]);

  const revoked = status?.current.state === "revoked";
  const genuine = !!status && !revoked;

  return (
    <main style={{ maxWidth: 520, margin: "0 auto", padding: "32px 18px 150px", color: "#e8ecf4", fontFamily: "ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
        <span style={{ width: 24, height: 24, borderRadius: 7, background: "linear-gradient(135deg,#3d7dff,#38d39f)", flex: "0 0 auto" }} />
        <div>
          <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: 0.3 }}>VRX Passport — verify</div>
          <div style={{ fontSize: 11, color: "#9aa6be", textTransform: "uppercase", letterSpacing: 1 }}>Live check of VRX&apos;s vetting record</div>
        </div>
      </div>

      {!statusLoaded && (
        <div style={{ fontSize: 13, color: "#9aa6be", display: "flex", alignItems: "center", gap: 8 }}>
          <span className="vrx-spin" aria-hidden />
          Checking the chain…
        </div>
      )}

      {statusLoaded && !account && (
        <div style={banner("bad")}>No account to verify. A VRX Passport link looks like <code>/v/&lt;account&gt;</code>.</div>
      )}

      {statusLoaded && account && !status && (
        <div style={banner("warn")}>
          No VRX vetting record found for <code>{account}</code>. This account is not VRX-vetted — or the chain couldn&apos;t be
          reached right now. A genuine VRX identity resolves here with a ✓.
        </div>
      )}

      {status && (
        <>
          {/* The VERDICT banner — the headline trust claim on ONE row (verdict + the live-check note inline). */}
          <div style={{ ...banner(genuine ? "ok" : "bad"), display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontSize: 15, fontWeight: 700 }}>
              {genuine ? "✓ Genuine · valid" : "✗ Not valid"}
            </span>
            <span style={{ fontSize: 12.5, color: genuine ? "#8fcdb4" : "#d9b78a" }}>
              {/* HONEST split (adversarial review): the STATUS (active/revoked) is read live from VRX's vetting
                  record; the Bitcoin anchoring happens at ISSUANCE (the stamp), not on this live check. Don't let
                  "anchored to Bitcoin" imply the live verdict itself is on Bitcoin. [[passport-verify-read-source-honesty]] */}
              {genuine ? "Status checked live · identity anchored to Bitcoin at issuance." : status.current.label || "Vetting revoked."}
            </span>
          </div>

          {/* LITERAL on-chain confirmation (3a) — the one claim backed by a live contract READ (get_owner/
              node/org/peer), kept VISUALLY + semantically separate from the Bitcoin-anchor (issuance) and the
              VRX-record (revocation) claims so none is over-stated. Green ⛓ + "Confirmed on-chain" when the read
              returned a registration; a NEUTRAL grey ○ line (not alarming — a vetted buyer legitimately has no
              on-chain ROLE) when it did not (unregistered OR the chain was unreachable — we never claim a
              confirmation we didn't get). Renders only once the reads resolve. */}
          {chainProof && (
            <div style={{ marginTop: 12, padding: "11px 14px", borderRadius: 10, background: "#131a28", border: "1px solid #232d40", display: "flex", alignItems: "flex-start", gap: 9 }}>
              <span style={{ fontSize: 14, lineHeight: "17px", color: chainProof.onChain ? "#38d39f" : "#9aa6be", flex: "0 0 auto" }}>
                {chainProof.onChain ? "⛓" : "○"}
              </span>
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: chainProof.onChain ? "#38d39f" : "#9aa6be" }}>
                  {chainProof.badge}
                </div>
                <div style={{ fontSize: 11.5, color: "#9aa6be", lineHeight: 1.55, marginTop: 2 }}>{chainProof.detail}</div>
              </div>
            </div>
          )}

          {cardHtml && (
            <iframe
              title="VRX Passport card"
              srcDoc={cardHtml}
              sandbox=""
              style={{ width: "100%", height: 640, border: "1px solid #232d40", borderRadius: 14, background: "#0a0e17", marginTop: 14 }}
            />
          )}

          {/* TIER-2 live-presence proof (design §"Two trust tiers"): the holder signs a fresh challenge to prove
              they control THIS account right now — a copied screenshot can't. Free (NEP-413, no cost, nothing
              on-chain). Only meaningful for a genuine, valid identity. */}
          {genuine && (
            <div style={{ marginTop: 14, padding: "12px 14px", borderRadius: 10, background: "#131a28", border: "1px solid #232d40" }}>
              {proof === "ok" ? (
                <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: "#38d39f" }}>✓ Live presence confirmed</span>
                  <span style={{ fontSize: 11.5, color: "#8fcdb4" }}>The holder signed a fresh challenge just now.</span>
                </div>
              ) : (
                <>
                  <div style={{ fontSize: 11.5, color: "#9aa6be", lineHeight: 1.6, marginBottom: 8 }}>
                    Holding this passport? Prove it&apos;s live you — sign a free challenge with your wallet. A copied
                    screenshot can&apos;t.
                  </div>
                  <button
                    type="button"
                    onClick={proveLive}
                    disabled={proving}
                    style={{
                      display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12.5, fontWeight: 600,
                      color: "#e8ecf4", background: "linear-gradient(135deg,rgba(61,125,255,0.16),rgba(56,211,159,0.14))",
                      border: "1px solid #232d40", borderRadius: 9, padding: "8px 14px", cursor: proving ? "default" : "pointer",
                    }}
                  >
                    {proving && <span className="vrx-spin" aria-hidden />}
                    {proving ? "Waiting for your wallet…" : "Prove I hold this passport"}
                  </button>
                  {proof === "fail" && (
                    <div style={{ fontSize: 11.5, color: "#e8b84b", marginTop: 8 }}>
                      {realConnected
                        ? "Couldn't confirm — the signature must be from this exact account."
                        : "Connect the wallet for this account first, then try again."}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* What this proves — honest, no over-claim. */}
          <div style={{ marginTop: 14, padding: "12px 14px", borderRadius: 10, background: "#131a28", border: "1px solid #232d40", fontSize: 11.5, color: "#9aa6be", lineHeight: 1.6 }}>
            Verifies the identity against VRX&apos;s vetting record — no personal documents exposed.
            {/* The Bitcoin BLOCK LINK (3b) — rendered ONLY when a proven issuance has a real block height, so
                anyone can confirm the anchor directly on the public Bitcoin chain, without VRX in the loop. */}
            {provenBlockUrl && (
              <div style={{ marginTop: 8 }}>
                <a
                  href={provenBlockUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: "#38d39f", textDecoration: "none", fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 6 }}
                >
                  ₿ View the anchoring Bitcoin block ↗
                </a>
                <span style={{ display: "block", marginTop: 3, color: "#6f7b93", fontSize: 11 }}>
                  Confirm the seal yourself on the public chain — independent of VRX.
                </span>
              </div>
            )}
          </div>
        </>
      )}
    </main>
  );
}

function banner(kind: "ok" | "bad" | "warn"): React.CSSProperties {
  const palette =
    kind === "ok"
      ? { color: "#38d39f", bg: "rgba(56,211,159,.10)", border: "rgba(56,211,159,.35)" }
      : kind === "bad"
        ? { color: "#e8b84b", bg: "rgba(232,184,75,.10)", border: "rgba(232,184,75,.40)" }
        : { color: "#9aa6be", bg: "rgba(154,166,190,.08)", border: "rgba(154,166,190,.30)" };
  return {
    marginTop: 4,
    padding: "12px 14px",
    borderRadius: 10,
    background: palette.bg,
    border: `1px solid ${palette.border}`,
    color: palette.color,
  };
}

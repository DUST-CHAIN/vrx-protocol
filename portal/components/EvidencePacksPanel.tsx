"use client";

// ── EvidencePacksPanel (the reader surface for the encrypted-evidence-pack durability leg) ─────────────
// The party's "hold your OWN copy" surface ([[vrx-money-privacy-durability-fork]], the notary-not-bank leg). At each
// money/consent chokepoint (deposit custody today) VRX seals a FULL encrypted copy of the event to the party's X25519
// delivery key — the server holds ciphertext it CANNOT read. This panel lets the party:
//   (1) see whether they have a DELIVERY KEY on file (needed to receive packs), and mint one if not;
//   (2) list the encrypted packs addressed to them (metadata only — the server never shows plaintext).
// Opening a pack = a FUTURE client-side step (the party decrypts with their OWN private key — never through the
// server). This panel surfaces existence + custody of the party's durable evidence; it does not decrypt here.
//
// WHY it matters (the honest line shown to the party): "If VRX ever disappears, you still hold your own sealed,
// independently-verifiable copy of every deposit event." That's the durability promise made concrete.
//
// Fetches /api/evidence/packs + /api/evidence/delivery-key (both CALLER-SCOPED — the party only ever sees their own).
// Additive + degrades silently: if nothing is registered and no packs exist, it renders a compact "set up" prompt;
// if the fetch fails it renders nothing (never blocks the tray it sits in).

import { useCallback, useEffect, useState } from "react";
import { T } from "@/lib/theme";
import { openPackInBrowser, type SealedBoxWire } from "@/lib/evidence-open-browser";
import { renderEvidencePackHtml } from "@/lib/evidence-pack-html";
import { useWallet } from "@/lib/wallet";

type PackMeta = {
  packId: string;
  kind: string;
  ref: string;
  recipient: string;
  contentHash: string;
  createdAt: number;
};
type KeyStatus = { registered: boolean; current?: string; archivedCount?: number; updatedAt?: number };

const fmtDate = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const KIND_LABEL: Record<string, string> = {
  deposit_custody: "Deposit event",
  sp_document: "Sale & Purchase",
  handover: "Handover",
  signing: "Signing",
  change_governance: "Change of terms",
  other: "Evidence",
};

export default function EvidencePacksPanel({ account }: { account: string }) {
  const { realConnected, deriveEvidenceKey } = useWallet();
  const [packs, setPacks] = useState<PackMeta[] | null>(null);
  const [keyStatus, setKeyStatus] = useState<KeyStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [minting, setMinting] = useState(false);
  const [mintedPriv, setMintedPriv] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  //  (#6, wallet-derive): a real-wallet party derives their evidence key from a wallet SIGNATURE (nothing to
  // back up — re-derivable on any device by signing again). `deriving` guards the double-click; `derivedPriv` holds
  // the just-derived private key so we can auto-fill the open field without the party ever handling raw key text.
  const [deriving, setDeriving] = useState(false);
  const [derivedPriv, setDerivedPriv] = useState<string | null>(null);
  // Key-backup ceremony: the minted private key is shown ONCE and the server never stores it, so a party
  // who navigates away without saving loses access to packs sealed to that key. Guard the reveal with an explicit
  // "I've saved it" acknowledgement + a one-click download/copy, so the key can't silently vanish on a stray click.
  const [savedConfirmed, setSavedConfirmed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false); // clipboard blocked → tell the party to copy manually
  // In-browser decrypt ("open a pack"): the party pastes their OWN private key; we fetch the sealed box for
  // that one pack (caller-scoped) and decrypt ENTIRELY client-side (lib/evidence-open-browser) — the key never leaves
  // the browser. One row open at a time; the key field is shared (a party uses the same key for all their packs).
  const [openPackId, setOpenPackId] = useState<string | null>(null);
  const [privKeyInput, setPrivKeyInput] = useState("");
  const [decrypting, setDecrypting] = useState(false);
  const [decrypted, setDecrypted] = useState<{ packId: string; payload: unknown; verified: boolean } | null>(null);
  const [decryptErr, setDecryptErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [pr, kr] = await Promise.all([
        fetch(`/api/evidence/packs?account=${encodeURIComponent(account)}`),
        fetch(`/api/evidence/delivery-key?account=${encodeURIComponent(account)}`),
      ]);
      const pj = pr.ok ? await pr.json() : { packs: [] };
      const kj = kr.ok ? await kr.json() : { registered: false };
      setPacks(Array.isArray(pj.packs) ? pj.packs : []);
      setKeyStatus(kj);
    } catch {
      setPacks([]);
      setKeyStatus({ registered: false });
    } finally {
      setLoaded(true);
    }
  }, [account]);

  useEffect(() => {
    load();
  }, [load]);

  const mintKey = useCallback(async () => {
    setMinting(true);
    setErr(null);
    setSavedConfirmed(false); // a fresh reveal must be acknowledged again
    setCopied(false);
    setCopyFailed(false);
    try {
      const r = await fetch("/api/evidence/delivery-key", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ account, action: "mint" }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        setErr("Couldn't set up your evidence key. Please try again.");
      } else {
        setMintedPriv(j.privateKeyB64 || null); // shown ONCE for the party to save; never stored server-side
        await load();
      }
    } catch {
      setErr("Couldn't reach the evidence service. Please try again.");
    } finally {
      setMinting(false);
    }
  }, [account, load]);

  //  (#6): derive the evidence key from the connected wallet (sign a fixed challenge → derive → register the
  // public key). The returned PRIVATE key is kept in state ONLY to auto-fill the open field below — it's re-derivable
  // any time by signing again, so there's no "save this once" ceremony. Falls back to mint if there's no real wallet.
  const deriveFromWallet = useCallback(async () => {
    setDeriving(true);
    setErr(null);
    try {
      const kp = await deriveEvidenceKey();
      if (!kp) {
        setErr("Connect a wallet to derive your key from it — or use “Set up my evidence key” to create one instead.");
        return;
      }
      setDerivedPriv(kp.privateKeyB64); // held only to auto-fill the open field; never shown as a must-save secret
      setPrivKeyInput(kp.privateKeyB64); // so the party can Open a pack immediately after deriving
      await load();
    } catch {
      setErr("Couldn't derive your key from the wallet. Please try again.");
    } finally {
      setDeriving(false);
    }
  }, [deriveEvidenceKey, load]);

  // Download the private key as a small text file (the backup half of the ceremony). A client-only Blob + anchor
  // click — no server round-trip, so the key never leaves the browser. Named by account so a party juggling several
  // keys can tell them apart. (navigator.clipboard is permission-gated and can silently fail — download is reliable.)
  const downloadKey = useCallback(() => {
    if (!mintedPriv) return;
    const body =
      `VRX evidence delivery key — PRIVATE. Keep this secret and safe.\n` +
      `Account: ${account}\n` +
      `This is the ONLY copy. VRX does not store it. Losing it means you cannot open evidence packs sealed to it.\n\n` +
      `${mintedPriv}\n`;
    const blob = new Blob([body], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `vrx-evidence-key-${account.replace(/[^a-z0-9.-]/gi, "_")}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setSavedConfirmed(true); // downloading IS saving — unlock the dismiss
  }, [mintedPriv, account]);

  const copyKey = useCallback(async () => {
    if (!mintedPriv) return;
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(mintedPriv);
      setCopied(true);
    } catch {
      // clipboard blocked (permission / insecure context). Don't claim success — and TELL the party to copy manually
      // (the key is still visible in the code block above) or use the download, so the key is never silently lost.
      setCopied(false);
      setCopyFailed(true);
    }
  }, [mintedPriv]);

  // Open ONE pack in the browser: fetch its sealed box (caller-scoped route) + decrypt with the pasted private key,
  // all client-side. The private key is never sent anywhere — only the (already-party-owned) ciphertext is fetched.
  const decryptPack = useCallback(async (packId: string) => {
    const key = privKeyInput.trim();
    if (!key) { setDecryptErr("Paste your private key first."); return; }
    setDecrypting(true);
    setDecryptErr(null);
    setDecrypted(null);
    try {
      const r = await fetch(`/api/evidence/packs/${encodeURIComponent(packId)}?account=${encodeURIComponent(account)}`);
      if (!r.ok) { setDecryptErr(r.status === 404 ? "Pack not found." : "Couldn't fetch the sealed copy."); return; }
      const j = (await r.json()) as { packId: string; sealed: SealedBoxWire; contentHash: string };
      const out = await openPackInBrowser(j.sealed, j.contentHash, key);
      setDecrypted({ packId, payload: out.payload, verified: out.verified });
    } catch {
      // openPackInBrowser throws on a wrong key / tampered box (AES-GCM auth fail) or a bad key format.
      setDecryptErr("That key didn't open this pack (wrong key, or the copy is corrupted).");
    } finally {
      setDecrypting(false);
    }
  }, [privKeyInput, account]);

  const toggleOpen = useCallback((packId: string) => {
    setDecrypted(null);
    setDecryptErr(null);
    setOpenPackId((cur) => (cur === packId ? null : packId));
  }, []);

  // Build the self-contained, VRX-styled HTML document for the currently-opened pack ([[vrx-evidence-pack-html-
  // index-ui]]). Pure render from the decrypted payload + the pack's metadata — no server, no network. Returns null
  // if nothing is open yet or the pack meta can't be found.
  const buildPackHtml = useCallback((): { html: string; fileName: string } | null => {
    if (!decrypted) return null;
    const meta = (packs || []).find((p) => p.packId === decrypted.packId);
    if (!meta) return null;
    const html = renderEvidencePackHtml({
      packId: meta.packId,
      kind: meta.kind,
      ref: meta.ref,
      recipient: meta.recipient,
      contentHash: meta.contentHash,
      createdAt: meta.createdAt,
      verified: decrypted.verified,
      payload: decrypted.payload,
    });
    const fileName = `vrx-record-${meta.ref.replace(/[^a-z0-9.-]/gi, "_")}-${meta.packId.slice(0, 8)}.html`;
    return { html, fileName };
  }, [decrypted, packs]);

  // Save the opened record as an offline .html file the party keeps (double-click → renders locally).
  const downloadPackHtml = useCallback(() => {
    const built = buildPackHtml();
    if (!built) return;
    const blob = new Blob([built.html], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = built.fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }, [buildPackHtml]);

  if (!loaded) return null;
  const hasPacks = !!packs && packs.length > 0;
  const registered = !!keyStatus?.registered;

  // Nothing to show AND no key AND no packs → a quiet "set up your evidence copies" prompt (so the party can opt in
  // before their first custody event; after that, packs appear). We DO render this so the feature is discoverable.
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
        <strong style={{ fontSize: 13 }}>🔐 Your sealed evidence copies</strong>
        {registered && (
          <span style={{ fontSize: 11, color: T.vetted }} title="You have a delivery key on file — new deposit events are sealed to you automatically.">
            · delivery key active
          </span>
        )}
      </div>
      <p style={{ margin: "6px 0 0", fontSize: 11.5, color: T.dim, lineHeight: 1.5 }}>
        VRX seals an encrypted copy of each of your deposit events to your own key — one only you can open. If VRX ever
        disappears, you still hold an independently-verifiable record.
      </p>

      {/* Set-up: no delivery key yet. TWO ways to get one:
            • wallet-derive (preferred when a real wallet is connected) — nothing to back up; re-derivable by signing;
            • mint (the universal on-ramp) — the server generates one; the party saves it once (key-backup ceremony). */}
      {!registered && (
        <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {realConnected && (
            <button
              onClick={deriveFromWallet}
              disabled={deriving}
              title="Sign once with your wallet to derive your evidence key. Nothing to save — you can re-derive it on any device by signing again."
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: "#fff",
                background: T.accent,
                border: "none",
                borderRadius: 8,
                padding: "6px 12px",
                cursor: deriving ? "default" : "pointer",
                opacity: deriving ? 0.6 : 1,
              }}
            >
              {deriving ? "Signing…" : "🔑 Derive from my wallet"}
            </button>
          )}
          <button
            onClick={mintKey}
            disabled={minting}
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: realConnected ? T.text : "#fff",
              background: realConnected ? T.panel2 : T.accent,
              border: realConnected ? `1px solid ${T.border}` : "none",
              borderRadius: 8,
              padding: "6px 12px",
              cursor: minting ? "default" : "pointer",
              opacity: minting ? 0.6 : 1,
            }}
          >
            {minting ? "Setting up…" : realConnected ? "Or create one to save" : "Set up my evidence key"}
          </button>
          {realConnected && (
            <span style={{ fontSize: 10.5, color: T.faint }}>
              Deriving from your wallet means there&apos;s nothing to back up.
            </span>
          )}
        </div>
      )}

      {/* The minted private key — shown ONCE (key-backup ceremony). The party MUST save it (server never stores
          it): a download + copy, then an explicit "I've saved it" gate before the reveal can be dismissed, so the key
          can't silently vanish on a stray navigation. */}
      {mintedPriv && (
        <div
          style={{
            marginTop: 10,
            padding: "8px 10px",
            background: "rgba(232,184,75,0.08)",
            border: `1px solid ${T.hold}`,
            borderRadius: 8,
          }}
        >
          <strong style={{ fontSize: 11.5, color: T.hold }}>⚠ Save this private key now — it is shown only once.</strong>
          <p style={{ margin: "4px 0 6px", fontSize: 11, color: T.dim }}>
            This is YOUR key to open your sealed evidence copies. VRX does not keep it — if you lose it, you can&apos;t
            open packs sealed to it (you can always make a new key for future packs). Download it or copy it somewhere
            safe, then confirm.
          </p>
          <code
            style={{
              display: "block",
              fontFamily: T.mono,
              fontSize: 10.5,
              wordBreak: "break-all",
              color: T.text,
              background: "rgba(0,0,0,0.25)",
              padding: "6px 8px",
              borderRadius: 6,
            }}
          >
            {mintedPriv}
          </code>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8, alignItems: "center" }}>
            <button
              onClick={downloadKey}
              style={{ fontSize: 11.5, fontWeight: 600, color: "#fff", background: T.accent, border: "none", borderRadius: 7, padding: "5px 11px", cursor: "pointer" }}
            >
              ⬇ Download key file
            </button>
            <button
              onClick={copyKey}
              style={{ fontSize: 11.5, fontWeight: 600, color: T.text, background: T.panel2, border: `1px solid ${T.border}`, borderRadius: 7, padding: "5px 11px", cursor: "pointer" }}
            >
              {copied ? "✓ Copied" : "Copy"}
            </button>
            {copyFailed && (
              <span style={{ fontSize: 10.5, color: T.hold }}>
                Couldn&apos;t copy automatically — select the key above and copy it, or use Download.
              </span>
            )}
            {!savedConfirmed ? (
              <label style={{ fontSize: 11, color: T.dim, display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                <input type="checkbox" checked={savedConfirmed} onChange={(e) => setSavedConfirmed(e.target.checked)} />
                I&apos;ve saved it
              </label>
            ) : (
              <button
                onClick={() => { setMintedPriv(null); setSavedConfirmed(false); setCopied(false); }}
                style={{ fontSize: 11.5, fontWeight: 600, color: T.vetted, background: "transparent", border: `1px solid ${T.vetted}`, borderRadius: 7, padding: "5px 11px", cursor: "pointer" }}
              >
                Done — hide key
              </button>
            )}
          </div>
          {!savedConfirmed && (
            <p style={{ margin: "6px 0 0", fontSize: 10.5, color: T.faint }}>
              Downloading or ticking &ldquo;I&apos;ve saved it&rdquo; unlocks dismissing this. Until then it stays
              visible so you don&apos;t lose it.
            </p>
          )}
        </div>
      )}

      {err && <p style={{ margin: "8px 0 0", fontSize: 11, color: T.danger }}>{err}</p>}

      {/* The pack list (metadata only — never plaintext). */}
      {hasPacks && (
        <ul style={{ listStyle: "none", margin: "10px 0 0", padding: 0, display: "grid", gap: 6 }}>
          {packs!.map((pk) => (
            <li
              key={pk.packId}
              style={{
                display: "grid",
                gap: 6,
                fontSize: 11.5,
                padding: "6px 8px",
                background: "rgba(56,211,159,0.06)",
                border: `1px solid ${T.border}`,
                borderRadius: 8,
              }}
            >
              <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                <span style={{ fontWeight: 600 }}>{KIND_LABEL[pk.kind] ?? pk.kind}</span>
                <span style={{ color: T.dim }}>· {fmtDate(pk.createdAt)}</span>
                <span
                  title="The fingerprint of your decrypted copy — you re-derive it from your opened copy to prove it's intact."
                  style={{ marginLeft: "auto", fontFamily: T.mono, fontSize: 10, color: T.dim }}
                >
                  {pk.contentHash.slice(0, 12)}…
                </span>
                <button
                  onClick={() => toggleOpen(pk.packId)}
                  style={{ fontSize: 10.5, fontWeight: 600, color: openPackId === pk.packId ? T.text : T.accent, background: "transparent", border: `1px solid ${openPackId === pk.packId ? T.border : T.accent}`, borderRadius: 999, padding: "2px 9px", cursor: "pointer" }}
                >
                  {openPackId === pk.packId ? "Close" : "Open"}
                </button>
              </div>

              {/* Inline decrypt area — paste your private key, open entirely in the browser. */}
              {openPackId === pk.packId && (
                <div style={{ display: "grid", gap: 6, paddingTop: 2 }}>
                  <p style={{ margin: 0, fontSize: 10.5, color: T.faint }}>
                    {realConnected
                      ? "Derive your key from your wallet, or paste it. Your key is never sent to VRX."
                      : "Paste your private key to open this copy in your browser. Your key is never sent to VRX."}
                  </p>
                  {realConnected && (
                    <button
                      onClick={deriveFromWallet}
                      disabled={deriving}
                      title="Sign once with your wallet to derive your key, then it fills in below automatically."
                      style={{ justifySelf: "start", fontSize: 10.5, fontWeight: 600, color: T.accent, background: "transparent", border: `1px solid ${T.accent}`, borderRadius: 999, padding: "2px 10px", cursor: deriving ? "default" : "pointer", opacity: deriving ? 0.6 : 1 }}
                    >
                      {deriving ? "Signing…" : derivedPriv ? "🔑 Re-derive from wallet" : "🔑 Derive from my wallet"}
                    </button>
                  )}
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <input
                      type="password"
                      value={privKeyInput}
                      onChange={(e) => setPrivKeyInput(e.target.value)}
                      placeholder="your private key (base64)"
                      style={{ flex: 1, minWidth: 180, fontSize: 11, fontFamily: T.mono, padding: "5px 8px", borderRadius: 6, border: `1px solid ${T.border}`, background: "rgba(0,0,0,0.25)", color: T.text }}
                    />
                    <button
                      onClick={() => decryptPack(pk.packId)}
                      disabled={decrypting}
                      style={{ fontSize: 11, fontWeight: 600, color: "#fff", background: T.accent, border: "none", borderRadius: 6, padding: "5px 11px", cursor: decrypting ? "default" : "pointer", opacity: decrypting ? 0.6 : 1 }}
                    >
                      {decrypting ? "Opening…" : "Open copy"}
                    </button>
                  </div>
                  {decryptErr && <p style={{ margin: 0, fontSize: 10.5, color: T.danger }}>{decryptErr}</p>}
                  {decrypted && decrypted.packId === pk.packId && (() => {
                    // The opened record, rendered as the SELF-CONTAINED VRX-styled HTML the party can save and open
                    // offline ([[vrx-evidence-pack-html-index-ui]]) — not raw JSON. The iframe shows EXACTLY what the
                    // downloaded .html will look like (same document string via srcDoc). Sandboxed to null-origin: the
                    // doc is inert (no script) and party-owned, but we isolate it as defence-in-depth.
                    const built = buildPackHtml();
                    return (
                      <div style={{ display: "grid", gap: 6 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 10.5, color: decrypted.verified ? T.vetted : T.hold }}>
                            {decrypted.verified ? "✓ Opened + verified intact (matches the stored fingerprint)." : "⚠ Opened, but the fingerprint did NOT match — the copy may be altered."}
                          </span>
                          <button
                            onClick={downloadPackHtml}
                            disabled={!built}
                            title="Save this record as a self-contained HTML file you can open anywhere, offline."
                            style={{ marginLeft: "auto", fontSize: 10.5, fontWeight: 600, color: T.accent, background: "transparent", border: `1px solid ${T.accent}`, borderRadius: 999, padding: "2px 10px", cursor: built ? "pointer" : "default", opacity: built ? 1 : 0.5 }}
                          >
                            ⬇ Download as HTML
                          </button>
                        </div>
                        {built && (
                          <iframe
                            title="Your sealed record"
                            srcDoc={built.html}
                            sandbox=""
                            style={{ width: "100%", height: 340, border: `1px solid ${T.border}`, borderRadius: 8, background: T.bg }}
                          />
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {registered && !hasPacks && (
        <p style={{ margin: "8px 0 0", fontSize: 11, color: T.dim }}>
          No sealed copies yet — one is created automatically on your next deposit event.
        </p>
      )}
    </div>
  );
}

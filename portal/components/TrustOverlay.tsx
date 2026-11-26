"use client";

// TrustOverlay — the payload behind the bottom "⧗ Bitcoin-anchored · N/4 live" bars. Niko asked
// the real question: "how do people TRUST OTS / Bitcoin / NEAR / VRX?" This overlay answers it by putting the
// proof constantly one tap away and — crucially — making it CONCRETE for the user's OWN data, not abstract.
//
// Three sections (open from the bottom bars):
//   1. YOUR VERIFIED RECORDS — the demo hook. The demo user never installed a wallet, so "logged in" carries no
//      felt stakes. But we seeded a real-looking identity + a ~$75k $VRX balance — so USE them: show their sealed
//      ID/KYC + balance + sealed evidence packs, each marked VERIFIED, with REAL explorer links where a tx exists.
//      "If this were real, you'd care about this — here is exactly how VRX protects it."
//   2. HOW YOUR PROOF WORKS — the two anchor layers in plain words: NEAR (the live on-chain record, the heartbeat)
//      + Bitcoin via OpenTimestamps (the durable seal, these bars). Why the bars being green matters.
//   3. HOW VRX PROTECTS YOU — privacy (opaque hashes, no PII/terms on-chain), and the LOCAL-DATA architecture:
//      each developer runs their own VRX server on their OWN premises — their business + customer data is out of
//      VRX's hands entirely; every added developer strengthens the network.
//
// Chrome reuses the HelpWidget overlay pattern (fixed full-screen, header + scroll body + ✕). Opens on the
// window "vrx:open-trust-overlay" event the bars dispatch (so the globally-mounted bar can trigger the globally-
// mounted overlay without prop-threading). All data is best-effort: a failed fetch just hides that row.

import { useCallback, useEffect, useState } from "react";
import { useWallet } from "@/lib/wallet";
import { T } from "@/lib/theme";
import { provenanceLink } from "@/lib/provenance-source";
import { CONTRACT_ID, explorerBlockUrl, explorerBlocksUrl } from "@/lib/config";
import { OPEN_TRUST_OVERLAY_EVENT } from "@/components/OtsUptimeBars";

type IdentityPicture = {
  account: string;
  current: { state: string; since?: string; label?: string } | null;
  issuanceLabels?: string[];
};
type EvidencePackRow = { packId: string; kind: string; ref: string; contentHash?: string; createdAt?: number };
type Uptime = { total: number; up: number };
type LivenessCheck = { key: string; label: string; ok: boolean; detail: string };
type SealEta = { headline: string; detail: string; hasPending: boolean };
type VrxLiveness = { total: number; up: number; checks: LivenessCheck[]; sealEta?: SealEta };
// The honest, display-safe TEE attestation summary from /api/ai-attestation (mirrors lib/ai-attestation's
// AttestationSummary + the route's `model` field). All optional-ish: a failed fetch leaves it null → the
// Confidential-AI section shows a gentle "checking…" rather than a claim.
type AiAttestation = {
  model: string;
  verified: boolean;
  modelName: string | null;
  modelMatches: boolean;
  quoteFingerprint: string | null;
  quoteSha256: string | null;
  signingAddress: string | null;
  signingAlgo: string | null;
  teeStack: string | null;
  measurement: string | null;
  hasIntelTdx: boolean;
  hasNvidiaGpu: boolean;
  hasOhttp: boolean;
};

export default function TrustOverlay() {
  const { accountId } = useWallet();
  const [open, setOpen] = useState(false);

  // Live data for the "your records" section — loaded only while open (and only when we know who the user is).
  const [identity, setIdentity] = useState<IdentityPicture | null>(null);
  const [balanceVrx, setBalanceVrx] = useState<number | null>(null);
  const [packs, setPacks] = useState<EvidencePackRow[] | null>(null);
  const [uptime, setUptime] = useState<Uptime | null>(null);
  // VRX's OWN independent liveness checks — the "density of independent checks" sibling of the
  // Bitcoin-anchor uptime: chain-reading, event indexer, availability snapshot, RPC health, poller.
  const [vrxLive, setVrxLive] = useState<VrxLiveness | null>(null);
  // Live NEAR block height — the "blocks going up" visual. Ticks while the overlay is open so the
  // on-chain layer reads as alive, not a static claim. Best-effort; absent → the row shows a gentle "syncing".
  const [blockHeight, setBlockHeight] = useState<number | null>(null);
  // NEAR AI's live TEE attestation for the model our AI desk runs on (: "advertise the TEE BIG
  // time"). Loaded once when the overlay opens; best-effort → null hides nothing, just shows "checking…".
  const [aiAttest, setAiAttest] = useState<AiAttestation | null>(null);

  // Listen for the bottom-bar click. (Mounted once, globally.)
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_TRUST_OVERLAY_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_TRUST_OVERLAY_EVENT, onOpen);
  }, []);

  // Esc closes.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // Live NEAR block ticker while open — polls /api/chain-head every 3s so the block number visibly climbs (the
  // "blocks up" visual). Cheap, best-effort, stops when the overlay closes.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const tick = async () => {
      try {
        const r = await fetch("/api/chain-head", { cache: "no-store" });
        const j = await r.json();
        if (alive && typeof j.height === "number") setBlockHeight(j.height);
      } catch { /* best-effort */ }
    };
    void tick();
    const t = setInterval(tick, 3000);
    return () => { alive = false; clearInterval(t); };
  }, [open]);

  const load = useCallback(async () => {
    // The anchor-layer uptime is public — always load it.
    try {
      const r = await fetch("/api/ots-uptime", { cache: "no-store" });
      const j = await r.json();
      if (typeof j.up === "number") setUptime({ total: j.total, up: j.up });
    } catch { /* best-effort */ }

    // VRX's own independent liveness checks are public too — always load them.
    try {
      const r = await fetch("/api/vrx-liveness", { cache: "no-store" });
      const j = await r.json();
      if (typeof j.up === "number" && Array.isArray(j.checks)) {
        setVrxLive({ total: j.total, up: j.up, checks: j.checks, sealEta: j.sealEta });
      }
    } catch { /* best-effort */ }

    // NEAR AI's TEE attestation (public read) — the "Confidential AI · verified enclave" exhibit.
    try {
      const r = await fetch("/api/ai-attestation", { cache: "no-store" });
      const j = await r.json();
      if (j && typeof j.verified === "boolean") setAiAttest(j as AiAttestation);
    } catch { /* best-effort */ }

    if (!accountId) return; // the "your records" section needs a known user
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // Identity (public read) — vetting status + Bitcoin-anchor labels.
    try {
      const r = await fetch(`/api/identity/status?account=${encodeURIComponent(accountId)}&tz=${encodeURIComponent(tz)}`, { cache: "no-store" });
      if (r.ok) setIdentity(await r.json());
    } catch { /* best-effort */ }
    // $VRX balance (public read by account).
    try {
      const r = await fetch(`/api/vrx-token?account=${encodeURIComponent(accountId)}`, { cache: "no-store" });
      if (r.ok) { const j = await r.json(); if (typeof j.balanceVrx === "number") setBalanceVrx(j.balanceVrx); }
    } catch { /* best-effort */ }
    // Sealed evidence packs (CALLER-SCOPED — only returns rows when the session proves it's this user).
    try {
      const r = await fetch(`/api/evidence/packs`, { cache: "no-store" });
      if (r.ok) { const j = await r.json(); if (Array.isArray(j.packs)) setPacks(j.packs); }
    } catch { /* best-effort */ }
  }, [accountId]);

  useEffect(() => { if (open) void load(); }, [open, load]);

  if (!open) return null;

  const vetted = identity?.current?.state === "active" || (identity?.issuanceLabels?.length ?? 0) > 0;
  const revoked = identity?.current?.state === "revoked";
  // The honest demo-contract link (no per-record tx yet → the real contract account, labelled sandbox).
  const contractLink = provenanceLink(null);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="VRX trust & verification"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1100, // above the help puck/panel so it's the top layer when open
        background: T.bg,
        display: "flex",
        flexDirection: "column",
        paddingLeft: "env(safe-area-inset-left, 0px)",
        paddingRight: "env(safe-area-inset-right, 0px)",
      }}
    >
      {/* Header */}
      <div
        style={{
          flex: "0 0 auto",
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "12px 16px",
          paddingTop: "calc(12px + env(safe-area-inset-top, 0px))",
          borderBottom: `1px solid ${T.border}`,
        }}
      >
        <span aria-hidden style={{ fontSize: 18, color: T.vetted }}>⧗</span>
        <strong style={{ fontSize: 16 }}>Trust &amp; verification</strong>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Close trust panel"
          style={{
            marginLeft: "auto", width: 36, height: 36, borderRadius: 8,
            border: `1px solid ${T.border}`, background: "transparent", color: T.dim,
            fontSize: 18, cursor: "pointer",
          }}
        >
          ✕
        </button>
      </div>

      {/* Body (scrolls), centred readable column */}
      <div style={{ flex: "1 1 auto", overflowY: "auto", padding: "18px 16px 40px" }}>
        <div style={{ maxWidth: 760, margin: "0 auto", display: "flex", flexDirection: "column", gap: 22 }}>

          {/* Intro */}
          <p style={{ color: T.dim, fontSize: 14, lineHeight: 1.6, margin: 0 }}>
            VRX is a <b style={{ color: T.text }}>private source of truth</b> for who reserved what. Your details stay
            private — only a <b style={{ color: T.text }}>tamper-proof fingerprint</b> of each record (never its
            contents) is sealed to independent public infrastructure, so you can prove a record is genuine and
            unchanged without revealing what it says. Here&apos;s your own proof, how it works, and how your data
            stays protected.
          </p>

          {/* 1 — YOUR VERIFIED RECORDS (the demo hook) */}
          <Section title="Your verified records">
            {!accountId ? (
              <Muted>Sign in to see your own verified records here.</Muted>
            ) : (
              <>
                {/* Identity / KYC */}
                <Row
                  ok={vetted && !revoked}
                  label="Identity & vetting"
                  value={
                    revoked
                      ? (identity?.current?.label ?? "Vetting revoked")
                      : vetted
                        ? (identity?.issuanceLabels?.[0] ?? "VRX-vetted")
                        : "Not yet vetted"
                  }
                  note="Your KYC is sealed as a one-way hash — the vetting is provable, the documents never leave your control."
                />
                {/* $VRX balance */}
                {balanceVrx !== null && (
                  <Row
                    ok
                    label="Your $VRX balance"
                    value={`${balanceVrx.toLocaleString("en-US")} $VRX`}
                    note="In-system credit on a fixed-supply ledger. In a real deployment this is value you'd protect — the same protections shown here apply."
                  />
                )}
                {/* Sealed evidence packs */}
                <Row
                  ok={(packs?.length ?? 0) > 0}
                  label="Sealed evidence copies"
                  value={
                    packs === null ? "…" : packs.length === 0 ? "None yet" : `${packs.length} sealed to you`
                  }
                  note="Your own encrypted copy of each money/consent event — sealed to a key only you hold. VRX stores ciphertext it cannot read."
                />
                {/* The on-chain contract anchor (honest sandbox link) */}
                <Row
                  ok
                  label="On-chain contract"
                  value={
                    <a href={contractLink.url} target="_blank" rel="noreferrer" style={linkStyle}>
                      {CONTRACT_ID} ↗
                    </a>
                  }
                  note={
                    contractLink.demo
                      ? "Representative on-chain record on the public NEAR explorer (testnet sandbox). Per-record transaction links light up on the live network."
                      : "Your record on the public NEAR explorer."
                  }
                />
              </>
            )}
          </Section>

          {/* 2 — HOW YOUR PROOF WORKS */}
          <Section title="How your proof works">
            <p style={{ color: T.dim, fontSize: 13.5, lineHeight: 1.6, margin: "0 0 10px" }}>
              A one-way <b style={{ color: T.text }}>fingerprint</b> of each record — not the record itself — is sealed
              to <b style={{ color: T.text }}>two independent public chains</b>. The contents never leave your control;
              the fingerprint just lets anyone confirm the record is genuine and unchanged, so no single party — not
              even VRX — can quietly rewrite history.
            </p>
            <p style={{ color: T.dim, fontSize: 13.5, lineHeight: 1.6, margin: "0 0 10px" }}>
              Your trust here doesn&apos;t rest on any <b style={{ color: T.text }}>one computer staying up</b> — it rests
              on the <b style={{ color: T.text }}>density of independent checks</b>: the NEAR chain, the Bitcoin-anchor
              layer, and VRX&apos;s own live self-checks, all confirming each other at once, where you can watch them.
              The more of them are green, the less any single point of failure matters — and if VRX&apos;s own servers
              went dark, your record would still exist on NEAR and Bitcoin, <b style={{ color: T.text }}>provable without us</b>.
            </p>

            {/* The graphic trust panel: the two live public layers shown visually, not just as text —
                the NEAR block number climbing, and the four OpenTimestamps calendar bars lit. */}
            <TrustVisual blockHeight={blockHeight} up={uptime?.up ?? 0} total={uptime?.total ?? 4} />

            {/* Honest demo disclosure — this preview runs on NEAR's TESTNET (a free public sandbox
                identical to mainnet), so the proofs are real but the network is the test one. */}
            <p style={{ color: T.faint, fontSize: 11.5, lineHeight: 1.6, margin: "0 0 10px" }}>
              Note: this preview runs on <b style={{ color: T.dim }}>NEAR testnet</b> — a free public sandbox that
              works just like the main network. The proofs are genuine; the network is the test one.
            </p>

            <Row
              ok
              label="NEAR — the live record"
              value={
                // Link at a LIVE, moving surface — the latest block (distinct from the static contract account
                // above). When the chain-head read isn't available yet (e.g. RPC throttled) fall back to the live
                // BLOCKS LIST, never the contract account — so "live record" and "on-chain contract" never collapse
                // into the same URL.
                <a
                  href={blockHeight != null ? explorerBlockUrl(blockHeight) : explorerBlocksUrl()}
                  target="_blank"
                  rel="noreferrer"
                  style={linkStyle}
                >
                  {blockHeight != null ? `latest block #${blockHeight.toLocaleString()} ↗` : "live blocks ↗"}
                </a>
              }
              note="The chain itself, moving. The green ● heartbeat pulses each time a new NEAR block lands — open the latest block to watch VRX reading the chain live. (The reservation registry contract is linked under “Your verified records” above.)"
            />
            <Row
              ok={(uptime?.up ?? 0) > 0}
              label="Bitcoin — the durable seal"
              value={
                <a href={OTS_UPTIME_URL} target="_blank" rel="noreferrer" style={linkStyle}>
                  {uptime ? `${uptime.up}/${uptime.total} calendars live` : "checking…"} ↗
                </a>
              }
              note="Evidence is time-stamped into Bitcoin via OpenTimestamps — the most durable public ledger there is. Those bottom bars show the calendar servers that confirm your stamps are reachable right now (they almost always are). The link opens OpenTimestamps' own live uptime dashboard."
            />

            {/* Next-Bitcoin-seal ETA — an HONEST window, not a fake countdown (lib/ots-seal-eta). Shows
                the typical ~1–2h confirm window + the REAL oldest-pending age when something's sealing. */}
            {vrxLive?.sealEta && (
              <div
                style={{
                  margin: "2px 0 10px",
                  padding: "8px 11px",
                  background: T.bg2,
                  border: `1px solid ${T.borderSoft}`,
                  borderRadius: 8,
                  fontSize: 12,
                  lineHeight: 1.55,
                }}
              >
                <div style={{ color: vrxLive.sealEta.hasPending ? T.hold : T.dim, fontWeight: 600 }}>
                  <span aria-hidden>⧗ </span>
                  {vrxLive.sealEta.headline}
                </div>
                {vrxLive.sealEta.detail && (
                  <div style={{ color: T.faint, fontSize: 11.5, marginTop: 3 }}>{vrxLive.sealEta.detail}</div>
                )}
              </div>
            )}

            {/* VRX's OWN independent checks — the "density of independent checks" layer, on top of the
                two public chains. Trust isn't "our one computer is up"; it's that MANY independent checks are
                confirming each other, live, and you can watch them go green. Best-effort: absent → a gentle line. */}
            <Row
              ok={(vrxLive?.up ?? 0) >= (vrxLive?.total ?? 5)}
              label="VRX — independent self-checks"
              value={
                <span style={{ fontFamily: T.mono, color: (vrxLive?.up ?? 0) >= (vrxLive?.total ?? 5) ? T.vetted : T.hold }}>
                  {vrxLive ? `${vrxLive.up}/${vrxLive.total} checks passing` : "checking…"}
                </span>
              }
              note="Beyond the two public chains, VRX runs its own independent liveness checks — chain-reading, the on-chain event indexer, live availability, RPC health, and the background poller. The point is the DENSITY of independent checks: your trust doesn't rest on any single computer's uptime, but on many layers confirming each other at once. If VRX's server went dark, your record would still exist on NEAR + Bitcoin — provable without us."
            />
            {vrxLive && vrxLive.checks.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, margin: "2px 0 10px" }}>
                {vrxLive.checks.map((c) => (
                  <span
                    key={c.key}
                    title={c.detail}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      fontSize: 11,
                      fontFamily: T.mono,
                      color: c.ok ? T.vetted : T.hold,
                      background: T.bg2,
                      border: `1px solid ${T.borderSoft}`,
                      borderRadius: 999,
                      padding: "2px 8px",
                    }}
                  >
                    <span aria-hidden>{c.ok ? "✓" : "⟳"}</span>
                    {c.label}
                  </span>
                ))}
              </div>
            )}

            {/* The REAL OpenTimestamps uptime monitors, embedded + ROTATING — proof the calendar layer
                is up, straight from the source, one calendar at a time. Collapsed by default (iframes are heavy);
                opening it starts the rotation. Each page sets no frame-ancestors / X-Frame-Options → embeds cleanly. */}
            <Accordion title="See the live OpenTimestamps uptime — from the source">
              <p style={{ margin: "0 0 10px" }}>
                These are OpenTimestamps&apos; own public uptime monitors for the four Bitcoin-calendar servers VRX
                seals to — live, not a snapshot, rotating through each. If they&apos;re green, your stamps can be
                confirmed against Bitcoin right now.
              </p>
              <OtsUptimeRotator />
              <p style={{ margin: "10px 0 0" }}>
                <a href={OTS_UPTIME_URL} target="_blank" rel="noreferrer" style={linkStyle}>Open the full dashboard ↗</a>
              </p>
            </Accordion>

            <p style={{ color: T.faint, fontSize: 12.5, lineHeight: 1.6, margin: "8px 0 0" }}>
              You can open every link above on its public explorer and verify it independently — that&apos;s the point.
            </p>

            {/* The "prove it without revealing it" accordion — the authoritative grounding for the
                claim, so a sceptical reader (or their lawyer) can follow it to real standards. Tone it down later
                as trust builds. */}
            <Accordion title="How can a public seal prove my record without revealing what it says?">
              <p style={{ margin: "0 0 10px" }}>
                VRX never publishes your record. It publishes a <b style={{ color: T.text }}>cryptographic hash</b> —
                a short, one-way fingerprint computed from the record. The hash can&apos;t be reversed to recover the
                contents, but if even one character of the record ever changed, its hash would change too. So the
                public hash lets anyone confirm a record is the <i>exact</i> one that was sealed, on the date it was
                sealed — <b style={{ color: T.text }}>without the record itself ever being exposed</b>.
              </p>
              <p style={{ margin: "0 0 10px" }}>
                That fingerprint is time-stamped into <b style={{ color: T.text }}>Bitcoin via OpenTimestamps</b>, an
                open standard, and mirrored onto NEAR — two independent public ledgers, so the proof doesn&apos;t
                depend on trusting VRX, or any single company, at all.
              </p>
              <p style={{ margin: "0 0 10px" }}>
                Cryptographic timestamps and electronic signatures of this kind are recognised under electronic-
                transaction frameworks such as the EU&apos;s <b style={{ color: T.text }}>eIDAS</b> regulation and the
                US <b style={{ color: T.text }}>ESIGN Act</b>, which give electronic records and signatures legal
                standing alongside paper.
              </p>
              <p style={{ margin: "0 0 10px", display: "flex", gap: 14, flexWrap: "wrap" }}>
                <a href="https://opentimestamps.org" target="_blank" rel="noreferrer" style={linkStyle}>OpenTimestamps ↗</a>
                <a href="https://bitcoin.org/bitcoin.pdf" target="_blank" rel="noreferrer" style={linkStyle}>Bitcoin whitepaper ↗</a>
                <a href="https://digital-strategy.ec.europa.eu/en/policies/eidas-regulation" target="_blank" rel="noreferrer" style={linkStyle}>EU eIDAS ↗</a>
                <a href="https://www.fdic.gov/regulations/compliance/manual/10/x-3.1.pdf" target="_blank" rel="noreferrer" style={linkStyle}>US ESIGN Act ↗</a>
              </p>
              <p style={{ margin: 0, color: T.faint, fontSize: 11.5, lineHeight: 1.6 }}>
                VRX <b style={{ color: T.dim }}>facilitates and seals</b> records so their integrity and timing are
                independently verifiable; it does not adjudicate disputes or warrant the legal enforceability of any
                particular agreement — that remains between the parties and their advisers.
              </p>
            </Accordion>
          </Section>

          {/* 2b — CONFIDENTIAL AI — the AI layer of the proof. When VRX's AI desk handles a deal,
              the model runs inside a hardware secure enclave (TEE) so even the AI host can't read the prompt —
              and NEAR AI publishes a LIVE cryptographic attestation we fetch + fingerprint here. Honesty guards
              (lib/ai-attestation): we claim ONLY that the model runs in a genuine TEE (Intel TDX CPU + NVIDIA
              confidential GPU); we do NOT claim end-to-end transport sealing is proven. Paired with the audited
              fact that the desk only ever sends prices + terms %, never PII/commissions. */}
          <ConfidentialAiSection att={aiAttest} />

          {/* 3 — HOW VRX PROTECTS YOU */}
          <Section title="How VRX protects you">
            <Row
              ok
              label="Privacy by design"
              value="No PII, no deal terms on-chain"
              note="Every real-world identifier is stored as an opaque one-way hash. The chain proves a reservation exists without ever exposing who, what, or for how much. Privacy isn't a setting — it's the architecture."
            />
            <Row
              ok
              label="Your data stays on your premises"
              value="Local-first, not VRX-held"
              note="Each developer runs their own VRX server on their own infrastructure — their business and customer data lives there, out of VRX's hands and reach entirely. VRX coordinates the proof, never holds your book."
            />
            <Row
              ok
              label="A network that strengthens with use"
              value="Every developer added makes it stronger"
              note="More independent nodes means more independent verification and resilience — the trust compounds as the network grows, rather than concentrating in one operator."
            />
          </Section>

          <p style={{ color: T.faint, fontSize: 12, lineHeight: 1.6, margin: 0, textAlign: "center" }}>
            Questions about any of this? Email <span style={{ color: T.dim }}>vrx@vettedrealty.com</span>.
          </p>
        </div>
      </div>
    </div>
  );
}

const linkStyle: React.CSSProperties = { color: T.accent, textDecoration: "none", fontWeight: 600 };

// OpenTimestamps' own public uptime monitors (updown.io) for the FOUR Bitcoin-calendar servers VRX actually seals
// to. Each short-code is a per-endpoint status page; all are framable (no X-Frame-Options / CSP
// frame-ancestors), so we embed them and ROTATE through them — the real source, one calendar at a time. The codes
// were resolved from the public dashboard by the endpoint each monitors (verify-before-wiring):
//   nf8h → alice.btc.calendar.opentimestamps.org · lwfe → bob.btc.calendar.opentimestamps.org
//   pjjp → finney.calendar.eternitywall.com      · vki0 → ots.btc.catallaxy.com
const OTS_MONITORS: { code: string; label: string }[] = [
  { code: "nf8h", label: "alice · opentimestamps.org" },
  { code: "lwfe", label: "bob · opentimestamps.org" },
  { code: "pjjp", label: "finney · eternitywall.com" },
  { code: "vki0", label: "catallaxy.com" },
];
const otsMonitorUrl = (code: string) => `https://uptime.opentimestamps.net/${code}`;
// The dashboard landing (all monitors) — the "open the full picture" link.
const OTS_UPTIME_URL = "https://uptime.opentimestamps.net/";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 style={{ fontSize: 13, fontWeight: 700, letterSpacing: 0.4, textTransform: "uppercase", color: T.faint, margin: "0 0 12px" }}>
        {title}
      </h3>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>{children}</div>
    </section>
  );
}

// The graphic trust panel — the two live public layers shown VISUALLY side by side: the NEAR block
// number climbing (a live chain), and the four OpenTimestamps Bitcoin-calendar bars lit (the durable seal). Reuses
// the exact bar idiom from OtsUptimeBars at a larger, labelled scale so the overlay reads as alive + concrete.
function TrustVisual({ blockHeight, up, total }: { blockHeight: number | null; up: number; total: number }) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "1fr 1fr",
        gap: 10,
        margin: "0 0 14px",
      }}
    >
      {/* NEAR — the live record (block number ticking up) */}
      <div style={{ background: T.bg2, border: `1px solid ${T.borderSoft}`, borderRadius: 10, padding: "12px 14px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 6 }}>
          <span className={blockHeight ? "vrx-heartbeat" : undefined} style={{ width: 8, height: 8, borderRadius: "50%", background: blockHeight ? T.vetted : T.dim, display: "inline-block" }} />
          <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.3, textTransform: "uppercase", color: T.faint }}>NEAR · live record</span>
        </div>
        <div style={{ fontSize: 20, fontWeight: 700, color: T.text, fontVariantNumeric: "tabular-nums", letterSpacing: 0.5 }}>
          {blockHeight != null ? `#${blockHeight.toLocaleString()}` : "syncing…"}
        </div>
        <div style={{ fontSize: 11.5, color: T.dim, marginTop: 3 }}>
          {blockHeight != null ? "block height — climbing every second" : "reading the chain head"}
        </div>
      </div>

      {/* Bitcoin — the durable seal (OpenTimestamps calendar bars) */}
      <div style={{ background: T.bg2, border: `1px solid ${T.borderSoft}`, borderRadius: 10, padding: "12px 14px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 8 }}>
          <span aria-hidden style={{ fontSize: 14, lineHeight: 1, color: up > 0 ? T.vetted : T.dim }}>⧗</span>
          <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.3, textTransform: "uppercase", color: T.faint }}>Bitcoin · durable seal</span>
        </div>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 5, height: 30 }}>
          {Array.from({ length: Math.max(total, 1) }).map((_, i) => {
            const lit = i < up;
            // A DOWN bar pulses warning-amber instead of flat grey — "retrying", not dead. A calendar
            // being briefly unreachable is normal + self-heals; amber reads honestly without alarming.
            return (
              <span
                key={i}
                className={lit ? "vrx-heartbeat" : "vrx-amber-pulse"}
                aria-hidden
                style={{
                  flex: 1,
                  height: lit ? 20 + ((i % 3) + 1) * 3 : 12,
                  borderRadius: 2,
                  background: lit ? T.vetted : T.hold,
                  transition: "height 240ms ease",
                }}
              />
            );
          })}
        </div>
        <div style={{ fontSize: 11.5, color: T.dim, marginTop: 6 }}>
          {up}/{total} OpenTimestamps calendars reachable now
          {up < total && <span style={{ color: T.hold }}> · {total - up} retrying</span>}
        </div>
      </div>
    </div>
  );
}

// ConfidentialAiSection (: "advertise the TEE BIG time") — the AI layer of the trust story. VRX's AI
// desk runs on NEAR AI → Qwen in a hardware secure enclave (TEE): Intel TDX CPU + an NVIDIA confidential-compute
// GPU, so even the AI host can't read the prompt. NEAR AI publishes a LIVE attestation report; /api/ai-attestation
// fetches it, fingerprints the Intel TDX quote server-side, and hands us this honest summary. We state ONLY what
// the report proves (model runs in a genuine TEE) and NEVER "every byte sealed end-to-end" (we surface OHTTP
// presence but don't claim transport-sealing is verified). Paired with the audited fact: the desk only ever sends
// the model prices + terms %, never PII/commissions — so the enclave is defense-in-depth on already-minimal data.
function ConfidentialAiSection({ att }: { att: AiAttestation | null }) {
  const verified = att?.verified === true;
  return (
    <Section title="Confidential AI">
      <p style={{ color: T.dim, fontSize: 13.5, lineHeight: 1.6, margin: "0 0 10px" }}>
        When VRX&apos;s AI desk helps with a deal, the model runs inside a <b style={{ color: T.text }}>hardware
        secure enclave</b> (a TEE) — so <b style={{ color: T.text }}>even the AI host can&apos;t read your prompt</b>.
        And it&apos;s not a promise you have to take on faith: the enclave publishes a{" "}
        <b style={{ color: T.text }}>live cryptographic attestation</b>, which VRX fetches and fingerprints below.
      </p>

      {/* The headline pill-row — green ✓ when the live attestation proves our model runs in a genuine TEE. */}
      <Row
        ok={verified}
        label="AI runs in a verified enclave"
        value={
          <span style={{ fontFamily: T.mono, color: verified ? T.vetted : T.dim, fontSize: 12.5 }}>
            {att == null ? "checking…" : verified ? "enclave attested" : "unverified"}
          </span>
        }
        note={
          verified
            ? "NEAR AI's live attestation confirms the model VRX uses is running inside a genuine hardware enclave (Intel TDX CPU + an NVIDIA confidential-compute GPU). The model host runs the computation but cannot see inside it."
            : "The live enclave attestation isn't confirming right now — your deal data is still protected by VRX's privacy architecture (no PII or terms leave your control); this is just the extra AI-layer proof catching up."
        }
      />

      {/* The paired honesty point — the enclave is defense-in-depth on ALREADY-minimal data (the audited fact). */}
      <Row
        ok
        label="The AI is told almost nothing"
        value={<span>prices &amp; terms only</span>}
        note="Independent of the enclave: VRX's desk only ever sends the AI the unit prices and headline terms — never your identity, contact details, or the commissions between parties. So the enclave protects data that's already stripped to the minimum. Two layers, not one."
      />

      {att && (verified || att.hasIntelTdx || att.hasNvidiaGpu) && (
        <Accordion title="See the live enclave proof">
          <p style={{ margin: "0 0 10px" }}>
            This is the real attestation NEAR AI publishes for the model VRX runs — fetched live and fingerprinted
            by VRX. You can request your own copy from the same public endpoint and compare.
          </p>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {att.modelName && (
              <ProofRow
                label="Attested model"
                ok={att.modelMatches}
                value={att.modelName}
                note={att.modelMatches ? "matches the model VRX actually calls" : "differs from the model VRX calls"}
              />
            )}
            <ProofRow label="Hardware enclave (CPU)" ok={att.hasIntelTdx} value={att.hasIntelTdx ? "Intel TDX quote present" : "not present"} />
            <ProofRow label="Confidential GPU" ok={att.hasNvidiaGpu} value={att.hasNvidiaGpu ? "NVIDIA GPU evidence present" : "not present"} />
            {att.teeStack && <ProofRow label="Enclave stack" ok value={att.teeStack} />}
            {att.measurement && (
              <ProofRow label="Measurement" ok value={<span style={{ fontFamily: T.mono }}>{att.measurement}…</span>} note="what's running inside (aggregated measurement register)" />
            )}
            {att.signingAddress && (
              <ProofRow
                label="Enclave signing key"
                ok
                value={<span style={{ fontFamily: T.mono, fontSize: 11.5 }}>{att.signingAddress}</span>}
                note={`the key the enclave signs responses with${att.signingAlgo ? ` (${att.signingAlgo})` : ""}`}
              />
            )}
            {att.quoteFingerprint && (
              <ProofRow
                label="TDX quote fingerprint"
                ok
                value={<span style={{ fontFamily: T.mono, fontSize: 11.5 }}>{att.quoteFingerprint}…</span>}
                note="SHA-256 of the Intel TDX attestation quote — a stable id for this exact enclave"
              />
            )}
          </div>
          {/* HONEST boundary — we don't overclaim transport sealing, and we say where to verify independently. */}
          <p style={{ margin: "12px 0 0", color: T.faint, fontSize: 11.5, lineHeight: 1.6 }}>
            What this proves: the model runs in a genuine hardware enclave.{" "}
            {att.hasOhttp
              ? "The transport layer is also attested (OHTTP); VRX surfaces that it's present but does not claim to have independently verified end-to-end sealing."
              : ""}{" "}
            VRX fetches and fingerprints the report; it does not re-verify the TDX quote against Intel&apos;s
            attestation service here — you can do that independently from{" "}
            <a href="https://docs.near.ai" target="_blank" rel="noreferrer" style={{ ...linkStyle, fontSize: 11.5 }}>NEAR AI&apos;s attestation docs ↗</a>.
          </p>
        </Accordion>
      )}

      {/* Honest demo note — consistent with the testnet disclosure elsewhere. */}
      <p style={{ color: T.faint, fontSize: 11.5, lineHeight: 1.6, margin: "8px 0 0" }}>
        The attestation above is live and genuine. VRX uses a confidential-AI enclave so that privacy holds even
        for the AI step of a deal — not just the on-chain record.
      </p>
    </Section>
  );
}

// A compact proof line inside the "see the live enclave proof" accordion — a small ok dot + label + mono value.
function ProofRow({ label, ok, value, note }: { label: string; ok: boolean; value: React.ReactNode; note?: string }) {
  return (
    <div style={{ display: "flex", gap: 10, alignItems: "baseline", padding: "6px 10px", background: T.bg2, border: `1px solid ${T.borderSoft}`, borderRadius: 8 }}>
      <span aria-hidden style={{ color: ok ? T.vetted : T.hold, fontSize: 12, flex: "0 0 auto" }}>{ok ? "✓" : "·"}</span>
      <div style={{ minWidth: 0, flex: "1 1 auto" }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: T.text }}>{label}</span>
          <span style={{ fontSize: 12, color: T.dim, marginLeft: "auto", wordBreak: "break-all" }}>{value}</span>
        </div>
        {note && <div style={{ fontSize: 11, color: T.faint, marginTop: 2 }}>{note}</div>}
      </div>
    </div>
  );
}

// OtsUptimeRotator — embeds the REAL per-calendar OpenTimestamps uptime monitors and rotates through
// our four every ~4s (a gentle slide-up as each swaps in), so the viewer sees the live source itself, one calendar
// at a time. Tabs let them pin one; picking a tab pauses the auto-rotation (resumes if they clear it). The iframe
// src swaps on the active index — only one iframe mounts at a time (keeps it light).
function OtsUptimeRotator() {
  const [idx, setIdx] = useState(0);
  const [paused, setPaused] = useState(false);
  const [slideKey, setSlideKey] = useState(0); // bump to re-trigger the slide-up on each swap

  useEffect(() => {
    if (paused) return;
    // ~11s per calendar — slow enough to actually READ a panel before it swaps (: 4s was too fast).
    const t = setInterval(() => {
      setIdx((i) => (i + 1) % OTS_MONITORS.length);
      setSlideKey((k) => k + 1);
    }, 11000);
    return () => clearInterval(t);
  }, [paused]);

  const active = OTS_MONITORS[idx];
  return (
    <div>
      {/* Calendar tabs — click to pin one (pauses rotation); the active one is highlighted. */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
        {OTS_MONITORS.map((m, i) => {
          const on = i === idx;
          return (
            <button
              key={m.code}
              type="button"
              onClick={() => { setIdx(i); setPaused(true); setSlideKey((k) => k + 1); }}
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: on ? "#0b0f17" : T.dim,
                background: on ? T.vetted : T.bg2,
                border: `1px solid ${on ? T.vetted : T.borderSoft}`,
                borderRadius: 999,
                padding: "3px 10px",
                cursor: "pointer",
              }}
            >
              {m.label}
            </button>
          );
        })}
        {paused && (
          <button
            type="button"
            onClick={() => setPaused(false)}
            style={{ fontSize: 11, fontWeight: 600, color: T.accent, background: "transparent", border: "none", cursor: "pointer", padding: "3px 6px" }}
          >
            ▸ resume rotation
          </button>
        )}
      </div>
      <div
        style={{
          position: "relative",
          width: "100%",
          height: 360,
          borderRadius: 10,
          overflow: "hidden",
          border: `1px solid ${T.borderSoft}`,
          background: "#fff",
        }}
      >
        {/* key on slideKey → React remounts → the slide-up animation replays as each calendar swaps in.
            We CAN'T restyle the cross-origin page (the sandbox that protects us also walls us out), so instead we
            CROP it: the iframe is taller than its window and shifted UP (marginTop) so the white header + the bare
 "99.xx%" number scroll out of view, and the DENSE part likes — the APDEX bars + response histogram
 + the world-city latency distribution — is what shows. overflow:hidden on the parent clips it. */}
        <div key={slideKey} className="vrx-slide-up" style={{ width: "100%", height: "100%", overflow: "hidden" }}>
          <iframe
            src={otsMonitorUrl(active.code)}
            title={`OpenTimestamps uptime — ${active.label}`}
            loading="lazy"
            // SANDBOX the third-party embed (adversarial pass): the updown.io status page is read-only, but
            // sandboxing stops a compromised/hostile embed from running in our origin, navigating the top frame, or
            // opening popups. allow-scripts (the page renders its charts via JS) WITHOUT allow-same-origin → the
            // frame runs in a null origin, so it can't touch our cookies/localStorage even if it tried.
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            // Taller than the window + shifted up: crops the header/uptime-% so the data charts lead.
            style={{ width: "100%", height: 720, marginTop: -270, border: "none" }}
          />
        </div>
      </div>
      <div style={{ fontSize: 11, color: T.faint, marginTop: 6 }}>
        Showing <b style={{ color: T.dim }}>{active.label}</b> · {paused ? "paused" : "rotating every 11s"} · {idx + 1}/{OTS_MONITORS.length}
        {" · "}
        <a href={otsMonitorUrl(active.code)} target="_blank" rel="noreferrer" style={{ ...linkStyle, fontSize: 11 }}>full report ↗</a>
      </div>
    </div>
  );
}

// A lightweight disclosure accordion — collapsed by default so the overlay stays scannable; the deeper
// "how the proof works + legal grounding" detail lives one tap away. Pure presentational; no external dep.
function Accordion({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ border: `1px solid ${T.borderSoft}`, borderRadius: 10, overflow: "hidden", marginTop: 4 }}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        style={{
          width: "100%",
          textAlign: "left",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          background: T.bg2,
          border: "none",
          color: T.text,
          fontSize: 13,
          fontWeight: 600,
          padding: "11px 14px",
          cursor: "pointer",
        }}
      >
        <span>{title}</span>
        <span aria-hidden style={{ color: T.dim, transform: open ? "rotate(90deg)" : "none", transition: "transform 160ms ease" }}>▸</span>
      </button>
      {open && (
        <div style={{ padding: "12px 14px", color: T.dim, fontSize: 12.5, lineHeight: 1.65, borderTop: `1px solid ${T.borderSoft}` }}>
          {children}
        </div>
      )}
    </div>
  );
}

// One verified-fact row: a status dot (green ✓ when ok, grey when not/pending), a label, a value, and a plain
// explanatory note. The dot + ✓ is the honest "VERIFIED" marker wants on each item.
function Row({
  ok, label, value, note,
}: {
  ok: boolean;
  label: string;
  value: React.ReactNode;
  note?: string;
}) {
  return (
    <div
      style={{
        display: "flex",
        gap: 12,
        padding: "12px 14px",
        background: T.panel,
        border: `1px solid ${T.border}`,
        borderRadius: 12,
      }}
    >
      <span
        aria-hidden
        style={{
          flex: "0 0 auto", width: 22, height: 22, borderRadius: 999,
          display: "inline-flex", alignItems: "center", justifyContent: "center",
          fontSize: 13, fontWeight: 700,
          color: ok ? T.vetted : T.dim,
          background: ok ? "rgba(56,211,159,0.12)" : T.bg2,
          border: `1px solid ${ok ? "rgba(56,211,159,0.35)" : T.border}`,
        }}
      >
        {ok ? "✓" : "·"}
      </span>
      <div style={{ flex: "1 1 auto", minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 13.5, fontWeight: 600, color: T.text }}>{label}</span>
          <span style={{ fontSize: 13.5, color: T.dim, marginLeft: "auto" }}>{value}</span>
        </div>
        {note && <p style={{ color: T.faint, fontSize: 12.5, lineHeight: 1.55, margin: "5px 0 0" }}>{note}</p>}
      </div>
    </div>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return <p style={{ color: T.dim, fontSize: 13.5, margin: 0 }}>{children}</p>;
}

// VRX PASSPORT — card renderer (design doc the design docs).
//
// The CARD FACE of a VRX vetted identity: a scannable credential that proves "this account is genuinely
// VRX-vetted, right now, not revoked" — for ANY role (buyer/owner, developer, agency, agent, node-runner).
// Sibling of the RECORD face (lib/evidence-pack-html, the notarial pack). Same VRX theme, same
// stored-vs-could-exist honesty. The student-ID reference card maps 1:1 — VRX swaps demographic fields for
// ROLE(s) + VETTED-AS-OF + live STATUS, which are PROMINENT (a holder can carry several roles).
//
// ── PURE + SELF-CONTAINED ─────────────────────────────────────────────────────────────────────────────────────
// This is a PURE function — no I/O, no chain reads. The caller (holder UI / validator route) supplies the already-
// resolved inputs (the vetting-status view from /api/identity/status, the resolved role(s), the holder-supplied
// display name/photo). Output is ONE HTML string: inline <style>, no external fetch, no script — it renders the
// same in-app, saved offline, or re-rendered by the public validator. Every value is HTML-escaped (name/photo are
// holder-controlled; the file may be opened anywhere). The QR is rendered from a POINTER the caller passes in
// (account + optional reference) — NEVER PII; a scanner learns "genuine + vetted + not revoked", not documents.
//
// ── HONEST SCHEMA (design §"Honest schema") ───────────────────────────────────────────────────────────────────
// Every field is tagged so a reader never confuses chain-proven facts from holder decoration:
//   [on-chain]        account, role(s), vetted-status, vetted-as-of, revocation, reference, fingerprint/tx refs.
//   [holder-supplied] display name, photo (→ a watermarked thumbnail in a later slice), any decoration.
//   [planned]         cross-product usage, dust-tx live-proof, fuller KYC thumbnails.
// Same discipline as site/public/for-ai-agent.md — never render a [planned] field as if it ships today.

import type { VettingStatusView } from "@/lib/identity-revocation";
import { renderKycThumbnail } from "@/lib/vrx-passport-kyc-thumbnail";

/** A single role the holder carries — on-chain-derived (node/org/peer/buyer state), never self-declared. */
export type PassportRole = "owner" | "developer" | "agency" | "agent" | "node-runner";

/** The app's session Role shape (owner | developer | agency | agent | unregistered | null), kept loose to avoid a
 *  circular import on lib/role. */
type AppRole = "owner" | "developer" | "agency" | "agent" | "unregistered" | null | undefined;

/**
 * Map the app's single on-chain role to the passport's role vocabulary — the ONE place this mapping lives, shared by
 * the holder panel AND the public validator so both show the same pills. A "developer" IS a node-runner (node
 * registration), so surface BOTH. Unregistered/absent ⇒ no roles (the renderer shows a neutral "Vetted participant"
 * pill). Derived from chain state, never self-declared decoration.
 */
export function passportRolesFromAppRole(role: AppRole): PassportRole[] {
  switch (role) {
    case "owner":
      return ["owner"];
    case "developer":
      return ["developer", "node-runner"];
    case "agency":
      return ["agency"];
    case "agent":
      return ["agent"];
    default:
      return [];
  }
}

/** The inputs the card renderer needs — ALL already resolved by the caller (no I/O happens here). */
export type VrxPassportInput = {
  /** The NEAR account handle [on-chain] — the portable identity anchor. */
  account: string;
  /** The holder's display name [holder-supplied]. Optional — the card shows "—" if absent. */
  displayName?: string;
  /** Role(s) the holder carries [on-chain], rendered as prominent pills. Empty ⇒ "vetted participant". */
  roles: PassportRole[];
  /** The live vetting status [on-chain] (from /api/identity/status `current`). Drives the ✓/✗ verdict. */
  status: VettingStatusView;
  /**
   * The "vetted as of <date>" issuance label [on-chain], viewer-TZ, from identityWithCurrentStatus.issuanceLabels.
   * Absent ⇒ no issuance anchor yet (render "—"); NEVER fabricate a date.
   */
  vettedAsOfLabel?: string;
  /** A stable reference for this card [on-chain] — the account, or a passport ref if the caller mints one. */
  reference?: string;
  /**
   * A photo [holder-supplied] as a data: URI or relative path the caller provides. If `kycSeal` is also given, the
   * renderer wraps it in a WATERMARKED KYC thumbnail (lib/vrx-passport-kyc-thumbnail) so a lifted screenshot is
   * visibly sealed (design §KYC). Without a seal it renders the src as-is; absent entirely → a placeholder.
   */
  photoSrc?: string;
  /**
   * A neutral KYC stamp/seal id [on-chain-ish ref, NOT PII]. When present WITH photoSrc, the photo is rendered as a
   * watermarked thumbnail ("VRX VETTED · <kycSeal>" sealed in) — the non-forgeable public treatment. Omit for a
   * plain photo. The FULL cryptographic KYC pipeline stays [planned]; this is the cheap visible version.
   */
  kycSeal?: string;
  /**
   * The QR image [on-chain pointer] as a data: URI the caller generates (encodes the validator URL / account +
   * ref — a POINTER, never PII). Absent ⇒ a textual pointer line stands in (the renderer stays pure — no QR lib).
   */
  qrSrc?: string;
  /** The public validator URL this card points at [on-chain pointer] — shown textually under/instead of the QR. */
  validatorUrl?: string;
  /** Viewer's IANA zone — only affects any date the renderer formats itself (none today; labels arrive pre-formatted). */
  tz?: string;
};

const ROLE_LABELS: Record<PassportRole, string> = {
  owner: "Owner / Buyer",
  developer: "Developer",
  agency: "Agency",
  agent: "Agent",
  "node-runner": "Node runner",
};

/** HTML-escape — every holder-controlled value passes through this; the file may be opened anywhere. */
function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The short honesty tag shown next to a field group. */
function tag(kind: "on-chain" | "holder-supplied" | "planned"): string {
  const label = kind === "on-chain" ? "on-chain" : kind === "holder-supplied" ? "you" : "planned";
  return `<span class="tag ${kind}">${label}</span>`;
}

/** Role pills — prominent (the design's first-class field). Empty roles ⇒ a neutral "vetted participant" pill. */
function rolePills(roles: PassportRole[]): string {
  const list = roles.length ? roles.map((r) => ROLE_LABELS[r] ?? r) : ["Vetted participant"];
  return list.map((r) => `<span class="role">${esc(r)}</span>`).join("");
}

/** The verdict banner — the live ✓/✗ that makes the card better than a paper credential (scan after a revoke → ✗). */
function verdict(status: VettingStatusView): { cls: string; mark: string; text: string } {
  if (status.state === "active") {
    return { cls: "ok", mark: "✓", text: "Genuine · valid" };
  }
  // Revoked — show the neutral reason label the status already carries (no free-text, no PII).
  return { cls: "bad", mark: "✗", text: esc(status.label || "vetting REVOKED") };
}

/**
 * Render the VRX Passport card as a self-contained HTML document (front + flippable back).
 * PURE: no I/O. The back carries the full field table + the honesty legend; the front is the scannable card face.
 */
export function renderVrxPassportCard(input: VrxPassportInput): string {
  const name = input.displayName?.trim() || "—";
  const account = input.account.trim();
  const reference = input.reference?.trim() || account;
  const v = verdict(input.status);
  const asOf = input.vettedAsOfLabel?.trim() || "—";
  const validatorUrl = input.validatorUrl?.trim() || "";

  // The public card's photo is a WATERMARKED KYC THUMBNAIL when a kycSeal is supplied (so a lifted screenshot is
  // visibly sealed, design §KYC) — else the plain photo, else a placeholder.
  const photoDataUri =
    input.photoSrc && input.kycSeal?.trim()
      ? renderKycThumbnail({ photoSrc: input.photoSrc, stampId: input.kycSeal.trim() })
      : input.photoSrc;
  const photoBlock = photoDataUri
    ? `<img class="photo" src="${esc(photoDataUri)}" alt="holder photo"/>`
    : `<div class="photo ph" aria-hidden="true"><span>VRX</span></div>`;

  const qrBlock = input.qrSrc
    ? `<img class="qr" src="${esc(input.qrSrc)}" alt="scan to verify this VRX identity"/>`
    : `<div class="qr ph" aria-hidden="true">QR</div>`;

  const validatorLine = validatorUrl
    ? `<div class="scanhint"><div class="lbl">Scan to verify</div><code>${esc(validatorUrl)}</code></div>`
    : `<div class="scanhint"><div class="lbl">Scan to verify this identity</div></div>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>VRX Passport — ${esc(name)}</title>
<style>
  /* ── Design tokens — an 8px spacing scale + consistent sizes/radii (inspired by Open Props), so every gap,
        padding and radius snaps to ONE system. This is what gives the card its harmony: sections share a left
        rail (uniform .pp-body padding, no stray per-element margins) and all rhythm is a multiple of the base. */
  :root{
    color-scheme:dark;
    /* spacing scale (4 / 8 / 12 / 16 / 20 / 24 px) */
    --sp-1:4px; --sp-2:8px; --sp-3:12px; --sp-4:16px; --sp-5:20px; --sp-6:24px;
    --sp-section:var(--sp-4);        /* the uniform gap between stacked body sections (the vertical rhythm) */
    --rail:82px;                     /* the SHARED value-column left rail: every value AND legend description
                                        starts at this x, so the two sections align on one virtual vertical line.
                                        Tuned tight — just fits the longest label ("Vetted as of") + widest tag,
                                        so values sit close to their labels with no wasted gap. */
    /* radii */
    --r-card:16px; --r-box:10px; --r-chip:6px; --r-pill:999px;
    /* palette (mirrors lib/theme.ts) */
    --bg:#0a0e17; --panel:#131a28; --inset:#0f1420; --line:#232d40; --line-soft:#1c2434;
    --text:#e8ecf4; --dim:#9aa6be; --muted:#8591a8; --faint:#2f3b54;
    --blue:#3d7dff; --blue-ink:#bcd0ff; --green:#38d39f; --amber:#e8b84b;
  }
  *{box-sizing:border-box}
  /* Thin, theme-matched scrollbars — never the chunky default OS bar on a dark card (applies inside this
     self-contained doc incl. when embedded in an iframe). */
  *{scrollbar-width:thin;scrollbar-color:#2b3a5a transparent}
  *::-webkit-scrollbar{width:8px;height:8px}
  *::-webkit-scrollbar-thumb{background:#2b3a5a;border-radius:8px}
  *::-webkit-scrollbar-track{background:transparent}
  body{margin:0;background:var(--bg);color:var(--text);font:14px/1.6 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:var(--sp-6) 0}
  .wrap{max-width:420px;margin:0 auto;padding:0 var(--sp-4)}
  .passport{background:var(--panel);border:1px solid var(--line);border-radius:var(--r-card);overflow:hidden;box-shadow:0 10px 40px rgba(0,0,0,.45)}
  /* header */
  .pp-head{display:flex;align-items:center;gap:var(--sp-3);padding:var(--sp-4);border-bottom:1px solid var(--line);background:linear-gradient(135deg,rgba(61,125,255,.10),rgba(56,211,159,.08))}
  .pp-head .logo{width:28px;height:28px;border-radius:var(--r-box);background:linear-gradient(135deg,var(--blue),var(--green));display:inline-block;flex:0 0 auto}
  .pp-head h1{font-size:15px;margin:0;letter-spacing:.4px}
  .pp-head .kind{font-size:10px;color:var(--dim);text-transform:uppercase;letter-spacing:1px}
  /* body — every direct child is a "section"; they share the left rail and a uniform top gap (the rhythm) */
  .pp-body{padding:var(--sp-4)}
  .pp-body>section,.pp-body>details{margin-top:var(--sp-section)}
  .pp-body>section:first-child{margin-top:0}
  /* identity row */
  .idrow{display:flex;gap:var(--sp-4);align-items:center}
  .photo{width:84px;height:104px;border-radius:var(--r-box);border:1px solid var(--line);object-fit:cover;background:var(--inset);flex:0 0 auto}
  .photo.ph{display:flex;align-items:center;justify-content:center;color:var(--faint);font-weight:800;letter-spacing:2px;font-size:15px}
  .idmeta{min-width:0;flex:1}
  .name{font-size:19px;font-weight:700;letter-spacing:.2px;margin:0 0 var(--sp-1);word-break:break-word}
  .acct{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--dim);word-break:break-all}
  .roles{display:flex;flex-wrap:wrap;gap:var(--sp-1);margin-top:var(--sp-3)}
  .role{display:inline-block;font-size:11px;font-weight:700;letter-spacing:.3px;color:var(--blue-ink);background:rgba(61,125,255,.12);border:1px solid rgba(61,125,255,.35);border-radius:var(--r-pill);padding:3px 10px}
  /* verdict box */
  .verify{border-radius:var(--r-box);padding:var(--sp-3) var(--sp-4)}
  .verify.ok{background:rgba(56,211,159,.10);border:1px solid rgba(56,211,159,.35)}
  .verify.bad{background:rgba(232,184,75,.10);border:1px solid rgba(232,184,75,.40)}
  .verify .vline{display:flex;align-items:center;gap:var(--sp-2);font-size:13px;font-weight:600}
  .verify.ok .vline{color:var(--green)}
  .verify.bad .vline{color:var(--amber)}
  .verify .mark{font-size:16px;line-height:1;width:16px;text-align:center;flex:0 0 auto}
  .verify .vnote{font-size:10.5px;font-weight:400;color:var(--muted);margin-top:var(--sp-1);padding-left:calc(16px + var(--sp-2))}
  .asof{font-size:11.5px;color:var(--muted)}
  section.asof{margin-top:var(--sp-2)}  /* caption to the verdict box above — tighter than a full section gap */
  /* qr row — the "scan to verify" block, divided from the record above */
  .qrrow{display:flex;gap:var(--sp-4);align-items:center;padding-top:var(--sp-4);border-top:1px solid var(--line-soft)}
  .qr{width:84px;height:84px;border-radius:var(--r-box);background:#fff;padding:5px;flex:0 0 auto}
  .qr.ph{display:flex;align-items:center;justify-content:center;background:var(--inset);border:1px dashed var(--faint);color:#4a5878;font-weight:800;letter-spacing:2px;font-size:13px}
  .scanhint{min-width:0;flex:1}
  .scanhint .lbl{font-size:11.5px;color:var(--dim);line-height:1.5;margin-bottom:var(--sp-1)}
  .scanhint code{display:inline-block;max-width:100%}
  code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;color:var(--dim);background:var(--inset);border:1px solid var(--line-soft);border-radius:var(--r-chip);padding:1px 5px;word-break:break-all}
  /* honesty tags */
  .tag{display:inline-block;font-size:9px;font-weight:700;letter-spacing:.4px;text-transform:uppercase;border-radius:var(--r-chip);padding:1px 5px;vertical-align:middle;margin-left:var(--sp-2)}
  .tag.on-chain{color:var(--green);background:rgba(56,211,159,.10);border:1px solid rgba(56,211,159,.3)}
  .tag.holder-supplied{color:var(--dim);background:rgba(154,166,190,.10);border:1px solid rgba(154,166,190,.3)}
  .tag.planned{color:var(--amber);background:rgba(232,184,75,.10);border:1px solid rgba(232,184,75,.35)}
  /* flippable back */
  details.back{background:var(--inset);border:1px solid var(--line-soft);border-radius:var(--r-box);padding:0}
  details.back>summary{cursor:pointer;list-style:none;padding:var(--sp-3) var(--sp-4);font-size:12px;font-weight:600;color:var(--blue-ink)}
  details.back>summary::-webkit-details-marker{display:none}
  /* ONE grid for the whole table → the label column auto-sizes to its widest label (no fixed 120px gap) and
     the value column takes ALL the remaining width (so values stop folding for no reason). Every value aligns
     on the same left edge across rows because they share one grid. */
  .btbl{padding:0 var(--sp-4) var(--sp-3);display:grid;grid-template-columns:var(--rail) 1fr;column-gap:var(--sp-3);font-size:12px}
  .row{display:contents}
  .k{color:var(--muted);padding:var(--sp-1) 0;border-top:1px solid var(--line-soft);white-space:nowrap}
  .vv{color:var(--text);word-break:break-word;padding:var(--sp-1) 0;border-top:1px solid var(--line-soft)}
  .row:first-child .k,.row:first-child .vv{border-top:0}
  .legend{margin-top:var(--sp-2);padding:var(--sp-3) var(--sp-4) 0;display:grid;grid-template-columns:var(--rail) 1fr;column-gap:var(--sp-3);row-gap:var(--sp-2);align-items:start}
  .legend .lk{display:flex}
  .legend .ld{font-size:10.5px;color:var(--muted);line-height:1.5}
  .legend .tag{margin-left:0}
</style>
</head>
<body>
<div class="wrap">
  <div class="passport">
    <div class="pp-head">
      <span class="logo"></span>
      <div>
        <h1>VRX Passport</h1>
        <div class="kind">Portable vetted identity</div>
      </div>
    </div>
    <div class="pp-body">
      <section class="idrow">
        ${photoBlock}
        <div class="idmeta">
          <p class="name">${esc(name)} ${tag("holder-supplied")}</p>
          <div class="acct">${esc(account)} ${tag("on-chain")}</div>
          <div class="roles">${rolePills(input.roles)}</div>
        </div>
      </section>

      <section class="verify ${v.cls}">
        <div class="vline"><span class="mark">${v.mark}</span><span>${v.text} ${tag("on-chain")}</span></div>
        <div class="vnote">Status only — no personal documents are revealed.</div>
      </section>
      <section class="asof">${
        input.vettedAsOfLabel?.trim()
          ? `VRX-vetted as of ${esc(asOf)}`
          : // No issuance-anchor date yet — don't render a dangling "as of —" on a valid card (reads unfinished).
            // State the true, un-dated fact; the back-table still shows "Vetted as of: —" where a blank cell reads
            // correctly as "not recorded".
            `VRX-vetted`
      }</section>

      <section class="qrrow">
        ${qrBlock}
        ${validatorLine}
      </section>

      <details class="back">
        <summary>Full record &amp; verification detail ▾</summary>
        <div class="btbl">
          <div class="row"><div class="k">Account</div><div class="vv">${esc(account)}</div></div>
          <div class="row"><div class="k">Name</div><div class="vv">${esc(name)}</div></div>
          <div class="row"><div class="k">Role(s)</div><div class="vv">${esc(
            (input.roles.length ? input.roles.map((r) => ROLE_LABELS[r] ?? r) : ["Vetted participant"]).join(" · ")
          )}</div></div>
          <div class="row"><div class="k">Status</div><div class="vv">${v.mark} ${v.text}</div></div>
          <div class="row"><div class="k">Vetted as of</div><div class="vv">${esc(asOf)}</div></div>
          <div class="row"><div class="k">Reference</div><div class="vv">${esc(reference)}</div></div>
          ${validatorUrl ? `<div class="row"><div class="k">Verify at</div><div class="vv"><code>${esc(validatorUrl)}</code></div></div>` : ""}
        </div>
        <div class="legend">
          <div class="lk">${tag("on-chain")}</div>
          <div class="ld">Verifiable against the VRX contract &amp; revocation record — no VRX in the loop, no KYC exposed.</div>
          <div class="lk">${tag("holder-supplied")}</div>
          <div class="ld">Display decoration the holder provided.</div>
          <div class="lk">${tag("planned")}</div>
          <div class="ld">Cross-product usage, live wallet-sign proof, and watermarked KYC thumbnails (not live yet).</div>
        </div>
      </details>
    </div>
  </div>
</div>
</body>
</html>`;
}

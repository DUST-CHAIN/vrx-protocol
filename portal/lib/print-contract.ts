// ── Crash-safe "Save as PDF / Print" for the contract viewer (bug) ──────────────────────
// THE BUG: a direct buyer on a phone opened the S&P fine on-screen, tapped "Print / Save as PDF", and the
// INSTALLED PWA instantly crashed/closed. Root cause = bare `window.print` inside a standalone PWA on
// mobile. Confirmed against current (2026) platform behaviour:
//   • Android standalone PWA / in-app WebViews (e.g. the Google-app WebView that overrides window.print to a
//  missing messageHandler): `window.print` THROWS → with no browser chrome to catch it, the standalone
//  app window dies. This is the "instant crash/close".
//  • iOS standalone PWA (through iOS 27): `window.print` is SILENTLY IGNORED — no print sheet, beforeprint
//     never fires. Not a crash, but a dead button (equally broken from the buyer's view).
// So a correct fix must survive BOTH a throw AND a silent no-op, and must still work perfectly on desktop +
// normal mobile browsers (where bare window.print is fine).
//
// THE FIX (the real root cause, after two earlier mis-fixes): on mobile, DO NOT call print AT ALL.
// the crash was on Android FIREFOX, which has NO print service whatsoever (Mozilla bug 1247609 — window.print
// is a silent no-op / crash on Firefox for Android, by design, not a patchable bug). Android WebView also prints the
// WRONG document when you print an iframe (Chromium 41222716). So BOTH earlier fixes were chasing the wrong failure
// mode:
//  • new-tab print → Android PWA opened an external unwritable tab (blank about:blank).
//  • iframe srcdoc print → fixed the PWA-navigation mode but STILL calls print, which Firefox-Android
//  cannot do → the crash persisted (live-tested on Android Firefox).
// The only path that works on Android Firefox: open the contract as a READABLE page and let the user save it with
// their OWN browser's menu (⋮ → Save as PDF / Share). No programmatic print on mobile = nothing to crash.
//
// Graceful degradation order:
//  1. safe context (desktop / normal browser) → livePrint the live document (the proven @media-print path)
//   2. mobile / standalone PWA                   → open the contract HTML in a new tab + a "save via your browser
//  menu" banner; the user saves natively. NO print call.
//   3. new tab blocked (pop-up blocker)          → return "popup-blocked" so the UI prompts to allow pop-ups
//
// We deliberately did NOT reach for a client-side PDF lib (jspdf/html2canvas): a new dep + new bug surface +
// real OOM risk rendering a full contract to canvas on a low-RAM phone — exactly the new-bug-class asked
// to avoid. The readable-page path reuses the self-contained sheet HTML we already generate; the user's own
// browser does the PDF.

/** Is the page running as an installed/standalone PWA (no browser chrome to host a print dialog)? */
export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  try {
    // Android/Chrome + most engines expose this; iOS exposes the legacy navigator.standalone.
    const mql = window.matchMedia?.("(display-mode: standalone)");
    if (mql?.matches) return true;
    // iOS Safari home-screen app.
    const nav = window.navigator as Navigator & { standalone?: boolean };
    if (nav.standalone === true) return true;
  } catch {
    /* matchMedia can be absent in exotic WebViews — treat as not-standalone and let the mobile check decide */
  }
  return false;
}

/** Coarse mobile/touch check — the other context where bare window.print is unreliable. */
export function isMobileLike(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const narrow = window.matchMedia?.("(max-width: 860px)")?.matches ?? false;
    const touch = "ontouchstart" in window || (window.navigator?.maxTouchPoints ?? 0) > 0;
    return narrow || touch;
  } catch {
    return false;
  }
}

/** True when bare window.print on the live document is the crash-prone / dead-button path. */
export function printIsUnsafeHere(): boolean {
  return isStandalonePwa() || isMobileLike();
}

export type PrintResult =
  | { ok: true; via: "live-print" | "iframe-print" | "popup-print" | "mobile-open" }
  | { ok: false; reason: "popup-blocked" | "print-unavailable" | "error" };

/** Firefox on Android has NO print service at all (window.print is a silent/crashy no-op — Mozilla bug
 *  1247609), and Android in-WebView print of an iframe prints the WRONG document. So on mobile we must NOT
 * call print at all; we open the contract as a readable page and let the user save it via the browser's
 *  own ⋮ menu → "Save as PDF" / "Share". This is the only path that actually works on Android Firefox. */
function openContractPageForManualSave(sheetHtml: string, docTitle: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    const w = window.open("", "_blank");
    if (!w) return false;
    // Add a small, print-hidden hint banner telling the user how to save it with their own browser.
    const hint =
      `<div style="position:sticky;top:0;z-index:9;background:#111826;color:#dfe6f2;` +
      `font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:13px;line-height:1.5;` +
      `padding:10px 14px;border-bottom:1px solid #2a3550;" class="vrx-savehint">` +
      `To save this as a PDF, use your browser menu (⋮ or the share icon) → <b>Save as PDF</b> / <b>Print</b>.` +
      `</div>`;
    const titled = sheetHtml
      .replace("</head>", `<title>${escapeHtml(docTitle)}</title><style>@media print{.vrx-savehint{display:none!important}}</style></head>`)
      .replace("<body>", `<body>${hint}`);
    w.document.open();
    w.document.write(titled);
    w.document.close();
    try { w.focus(); } catch { /* best-effort */ }
    return true;
  } catch {
    return false;
  }
}

/**
 * Print `sheetHtml` (a complete, self-contained HTML document string for the contract sheet) safely.
 * `docTitle` becomes the tab/document title → the default "Save as PDF" filename.
 *
 * On a safe context (desktop / normal browser) we print the LIVE document via the caller's `livePrint`
 * callback (so the existing print-stylesheet scoping keeps working unchanged). On mobile / standalone PWA we
 * do NOT call print at all — Android Firefox has no print service (it crashes / no-ops) and Android WebView
 * iframe-print prints the wrong document — so we open the contract as a readable new-tab page with a "save via
 * your browser menu" banner and the user saves it natively. Nothing here can throw into the app shell.
 */
export function printContractSafely(opts: {
  docTitle: string;
  sheetHtml: string;
  /** Prints the live in-page document (the existing window.print path). Called only on a safe context. */
  livePrint: () => void;
}): PrintResult {
  const { docTitle, sheetHtml, livePrint } = opts;

  // Safe context (desktop / normal browser) → keep the proven live-document print, scoped by the existing
  // @media print stylesheet. This is the only context where a programmatic print reliably works.
  if (typeof window !== "undefined" && !printIsUnsafeHere()) {
    try {
      livePrint();
      return { ok: true, via: "live-print" };
    } catch {
      // extremely rare on desktop, but never let it bubble — fall through to the mobile-open path below
    }
  }

  // MOBILE / standalone PWA → do NOT call print at all (Android Firefox has no print service and crashes;
  // Android WebView iframe-print prints the wrong document — confirmed via Mozilla bug 1247609). Open
  // the contract as a readable page with a "save via your browser menu" banner; the user saves it natively.
  if (openContractPageForManualSave(sheetHtml, docTitle)) {
    return { ok: true, via: "mobile-open" };
  }

  // New tab blocked (pop-up blocker) → tell the caller so the UI can prompt to allow pop-ups.
  if (typeof window !== "undefined") {
    return { ok: false, reason: "popup-blocked" };
  }
  return { ok: false, reason: "print-unavailable" };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;"));
}

// ── Self-contained printable HTML for the contract sheet ─────────────────────────────────────────────
// Mirrors <ContractModal>'s on-screen sheet (same paper styling, DRAFT/Unsigned watermark, numbered sections,
// execution/seal block, signature lines) as a standalone document the popup can print. Kept in THIS file so the
// safe-print path owns its own rendering — one source for "what the saved PDF looks like" in the popup path.
// Screen-only chrome (the action row, the Review panel) is intentionally omitted — a printed contract never
// carried those anyway (they were `vrx-contract-noprint`).

import type { ContractDoc } from "@/lib/contract";

export function contractDocToHtml(
  doc: ContractDoc,
  roles?: { party1: string; party2: string }
): string {
  const role1 = roles?.party1 ?? "The Developer";
  const role2 = roles?.party2 ?? "The Agency";

  // Execution number = one past the highest "N." body heading (same rule as the modal).
  const lastNumbered = doc.sections.reduce((max, s) => {
    const m = /^(\d+)\./.exec(s.heading);
    return m ? Math.max(max, parseInt(m[1], 10)) : max;
  }, 0);
  const execNo = lastNumbered + 1;

  const watermark = !doc.execution.signed
    ? `<div class="wm">${doc.execution.verified ? "Draft" : "Unsigned"}</div>`
    : "";

  const sections = doc.sections
    .map(
      (s) =>
        `<section><h2>${escapeHtml(s.heading)}</h2>${s.body
          .map((p) => `<p>${escapeHtml(p)}</p>`)
          .join("")}</section>`
    )
    .join("");

  const execLines = doc.execution.lines
    .map(
      (l, i) =>
        `<p class="${i === 0 && !doc.execution.verified ? "unverified" : ""}">${escapeHtml(l)}</p>`
    )
    .join("");

  const sig = (slot: ContractDoc["execution"]["developer"], role: string) => {
    const inked = slot.signed
      ? `<div class="ink">${escapeHtml(slot.name)}</div>${
          slot.proofRef
            ? `<div class="proof">&#10003; signed &middot; id ${escapeHtml(slot.proofRef)}</div>`
            : ""
        }`
      : `<span class="await">awaiting signature</span>`;
    return `<div class="sigcol"><div class="sigline">${inked}</div><div class="signame">${escapeHtml(
      slot.name
    )}</div><div class="sigrole">${escapeHtml(role)}</div></div>`;
  };

  // Inline styles only (a popup document has no stylesheet links). Mirrors the modal's serif paper look.
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light; }
  html,body { margin:0; padding:0; background:#fff; }
  .sheet { position:relative; max-width:820px; margin:0 auto; padding:48px 56px; background:#faf9f6;
           color:#1a1a1a; font-family:Georgia,'Times New Roman',serif; line-height:1.6; }
  .wm { position:absolute; inset:0; display:flex; align-items:center; justify-content:center;
        pointer-events:none; transform:rotate(-30deg); font-size:120px; font-weight:800; letter-spacing:8px;
        color:rgba(154,42,42,0.12); text-transform:uppercase; white-space:nowrap; font-family:Arial,sans-serif; }
  .body { position:relative; z-index:1; }
  h1 { font-size:24px; letter-spacing:2px; text-align:center; margin:0 0 4px; }
  .dateline { text-align:center; font-size:13.5px; opacity:0.7; margin:0 0 32px; }
  section { margin-bottom:22px; }
  h2 { font-size:15.5px; margin:0 0 8px; font-weight:700; }
  p { margin:0 0 7px; font-size:14px; }
  .exec { margin-top:28px; border-top:2px solid #ccc5b4; padding-top:18px; }
  .exec p { font-size:13.5px; }
  .unverified { color:#9a2a2a; }
  .seal { margin-top:14px; padding:10px 12px; background:#f1efe8; border:1px solid #ddd8cb; border-radius:6px; }
  .seal-label { font-size:11px; opacity:0.6; margin-bottom:3px; font-family:Arial,sans-serif; letter-spacing:0.3px; }
  .seal-hash { font-family:ui-monospace,Menlo,monospace; font-size:12px; word-break:break-all; color:#1a1a1a; }
  .sigs { display:flex; gap:48px; margin-top:36px; flex-wrap:wrap; }
  .sigcol { flex:1 1 240px; }
  .sigline { border-bottom:1px solid #1a1a1a; padding-bottom:4px; min-height:40px; display:flex;
             flex-direction:column; justify-content:flex-end; }
  .ink { font-family:'Segoe Script','Brush Script MT',cursive; font-size:22px; color:rgba(26,60,158,0.72); line-height:1.1; }
  .proof { font-family:ui-monospace,Menlo,monospace; font-size:9.5px; color:rgba(26,60,158,0.72); word-break:break-all; margin-top:2px; }
  .await { font-size:12px; opacity:0.6; font-style:italic; }
  .signame { font-size:13px; margin-top:6px; }
  .sigrole { font-size:12px; opacity:0.6; }
  @media print { @page { margin:14mm; } .sheet { max-width:none; padding:0; background:#fff; } }
</style></head>
<body><div class="sheet">${watermark}<div class="body">
  <h1>${escapeHtml(doc.title)}</h1>
  <p class="dateline">${escapeHtml(doc.dateline)}</p>
  ${sections}
  <section class="exec">
    <h2>${execNo}. Execution</h2>
    ${execLines}
    <div class="seal">
      <div class="seal-label">SEAL REFERENCE (the cryptographic proof of this document)</div>
      <div class="seal-hash">${escapeHtml(doc.execution.sealHashFull)}</div>
    </div>
    <div class="sigs">${sig(doc.execution.developer, role1)}${sig(doc.execution.agency, role2)}</div>
  </section>
</div></div></body></html>`;
}

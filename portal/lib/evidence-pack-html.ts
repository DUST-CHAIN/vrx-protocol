// EVIDENCE-PACK HTML INDEX ([[vrx-evidence-pack-html-index-ui]]) — turn an OPENED evidence pack into
// a self-contained, VRX-styled HTML document the party can save and open offline (double-click → it renders
// locally, no server). The honest fulfilment of "you hold your own independently-openable copy": not a pile of
// raw JSON, but a readable record that looks like every other VRX surface.
//
// ── SCOPE (deliberate, matches what the pack carries TODAY + grows with it) ────────────────────────────────────
// Today's sealed payloads are EVENT-scoped money/consent descriptors (deposit_custody: {event, dealRef, amountUsd,
// at} — see lib/escrow/deposit-evidence). So this renderer renders WHAT THE PAYLOAD CARRIES and degrades
// gracefully: it shows a header (what this pack proves + the verify status + the fingerprint) then a section per
// recognised field, and a raw "all fields" fallback for anything unknown. When the pack payload is later ENRICHED
// to the full deal document set (unit images, floor plans, chat history, S&P, status/ledger — the bigger vision in
// the memory), the SAME renderer lights up those sections (images[], plans[], chat[], sp, statement) with no
// rework — each is rendered only when present. Build it once as a pure function; current packs are its first (thin)
// consumer, the rich deal-pack is the next.
//
// ── SELF-CONTAINED + SAFE ─────────────────────────────────────────────────────────────────────────────────────
// The output is ONE string: inline <style>, no external fetches, no script. Every value is HTML-escaped (the
// payload is party-controlled data, but the file may be opened anywhere — never emit unescaped text). Images, when
// present, are expected as data: URIs or relative paths the pack bundles; we render <img> with the given src as-is
// (a future zip-assembler decides the bundling). Offline-first: nothing here needs the network.

/** The opened-pack inputs the renderer needs — all party-safe (this runs AFTER the party decrypted their copy). */
export type EvidencePackHtmlInput = {
  /** The pack's stable id (= contentHash). */
  packId: string;
  /** The seal kind ("deposit_custody" | "sp_document" | …) — drives the headline. */
  kind: string;
  /** The deal's neutral ref (buyer/building/unit or requestId). */
  ref: string;
  /** Who the pack is for (an account handle). */
  recipient: string;
  /** The private verify digest — shown so the party can re-check it independently. */
  contentHash: string;
  /** When the pack was sealed (epoch ms). */
  createdAt: number;
  /** Did the opened plaintext hash back to contentHash? (The tamper check.) */
  verified: boolean;
  /** The decrypted payload (parsed JSON object, or a raw string if it wasn't JSON). */
  payload: unknown;
};

const KIND_LABELS: Record<string, string> = {
  deposit_custody: "Deposit held in custody",
  sp_document: "Sale & Purchase document",
  handover: "Handover",
  signing: "Signing",
  change_governance: "Change of terms",
  other: "Evidence record",
};

/** HTML-escape — the payload is data, never markup. Also used on attribute values. */
function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Format an epoch-ms value as a readable UTC timestamp (offline-safe: no locale/TZ assumptions baked into the file). */
function fmtTime(ms: unknown): string {
  const n = typeof ms === "number" ? ms : Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "—";
  // Deterministic ISO-ish UTC string; a viewer's own clock/TZ isn't needed to READ the record.
  const d = new Date(n);
  const iso = d.toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
  return iso;
}

/** USD-ish money format (the payloads carry plain USD numbers; keep it simple + offline). */
function fmtUsd(v: unknown): string {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return "—";
  return "$" + n.toLocaleString("en-US");
}

/** A record<string,unknown> view of the payload if it's an object, else null. */
function asObject(payload: unknown): Record<string, unknown> | null {
  return payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;
}

/** Render one labelled key→value row. */
function row(label: string, valueHtml: string): string {
  return `<div class="row"><div class="k">${esc(label)}</div><div class="v">${valueHtml}</div></div>`;
}

/** A section card with a title + inner HTML. */
function section(title: string, innerHtml: string): string {
  return `<section class="card"><h2>${esc(title)}</h2>${innerHtml}</section>`;
}

/** Render the KNOWN money/consent-event fields (what today's packs carry) as a clean summary. Returns "" if none. */
function renderEventSummary(o: Record<string, unknown>): string {
  const rows: string[] = [];
  if (o.event != null) rows.push(row("Event", `<span class="pill">${esc(o.event)}</span>`));
  if (o.dealRef != null) rows.push(row("Deal", `<code>${esc(o.dealRef)}</code>`));
  if (o.custodyRef != null && String(o.custodyRef).length) rows.push(row("Custody ref", `<code>${esc(o.custodyRef)}</code>`));
  if (o.amountUsd != null) rows.push(row("Amount", `<b>${esc(fmtUsd(o.amountUsd))}</b>`));
  if (o.at != null) rows.push(row("Recorded", esc(fmtTime(o.at))));
  return rows.length ? section("What this record shows", rows.join("")) : "";
}

/** Render a GALLERY of images if the payload carries images[] (the future rich deal-pack; inert today). Each item
 *  may be a string src or {src,label}. Rendered only when present. */
function renderImages(title: string, items: unknown): string {
  if (!Array.isArray(items) || items.length === 0) return "";
  const cells = items
    .map((it) => {
      const src = typeof it === "string" ? it : (it as Record<string, unknown>)?.src;
      const label = typeof it === "string" ? "" : (it as Record<string, unknown>)?.label;
      if (!src) return "";
      return `<figure><img src="${esc(src)}" alt="${esc(label || title)}" loading="lazy"/>${label ? `<figcaption>${esc(label)}</figcaption>` : ""}</figure>`;
    })
    .join("");
  return cells ? section(title, `<div class="gallery">${cells}</div>`) : "";
}

/** Render a CHAT transcript if payload carries chat[] ({from,text,at}). Rendered only when present. */
function renderChat(items: unknown): string {
  if (!Array.isArray(items) || items.length === 0) return "";
  const lines = items
    .map((m) => {
      const o = asObject(m);
      if (!o) return "";
      const who = esc(o.from ?? "—");
      const when = o.at != null ? `<span class="when">${esc(fmtTime(o.at))}</span>` : "";
      return `<div class="msg"><div class="who">${who} ${when}</div><div class="text">${esc(o.text ?? "")}</div></div>`;
    })
    .join("");
  return lines ? section("Conversation", `<div class="chat">${lines}</div>`) : "";
}

/** Render a free-text / HTML-escaped document body if payload carries an S&P text (sp or spText). */
function renderSp(o: Record<string, unknown>): string {
  const sp = o.sp ?? o.spText;
  if (sp == null || !String(sp).length) return "";
  return section("Sale & Purchase", `<pre class="doc">${esc(sp)}</pre>`);
}

/** Render a payment statement/ledger if payload carries statement[] ({label,amountUsd,paid,at}). */
function renderStatement(items: unknown): string {
  if (!Array.isArray(items) || items.length === 0) return "";
  const rows = items
    .map((l) => {
      const o = asObject(l);
      if (!o) return "";
      const paid = o.paid ? `<span class="ok">✓ paid</span>` : `<span class="due">due</span>`;
      const when = o.at != null ? esc(fmtTime(o.at)) : "";
      return `<tr><td>${esc(o.label ?? "—")}</td><td class="num">${esc(fmtUsd(o.amountUsd))}</td><td>${paid}</td><td class="when">${when}</td></tr>`;
    })
    .join("");
  return rows
    ? section("Payment statement", `<table class="ledger"><thead><tr><th>Item</th><th class="num">Amount</th><th>Status</th><th>When</th></tr></thead><tbody>${rows}</tbody></table>`)
    : "";
}

/** Render a PARTIES block (notarial-certificate style) if the payload carries parties[] ({account, role, vetted,
 *  vettedAsOf}). This is the seam the portable VRX-ID / Passport identity slots into: each party line can carry a
 *  live vetted-status + "as of" date (read from the chain, NOT PII). Rendered only when present. */
function renderParties(items: unknown): string {
  if (!Array.isArray(items) || items.length === 0) return "";
  const rows = items
    .map((p) => {
      const o = asObject(p);
      if (!o) return "";
      const role = o.role ? `<span class="pill">${esc(o.role)}</span>` : "";
      const vetted =
        o.vetted === true
          ? `<span class="ok">✓ VRX-vetted${o.vettedAsOf ? ` · as of ${esc(fmtTime(o.vettedAsOf))}` : ""}</span>`
          : o.vetted === false
          ? `<span class="due">not vetted</span>`
          : "";
      return row(esc(o.account ?? "—"), `${role} ${vetted}`.trim());
    })
    .join("");
  return rows ? section("Parties", rows) : "";
}

/** The raw "all fields" fallback — every payload field, so nothing is ever hidden from the party (the record is
 *  THEIRS; show it in full). Pretty-printed + escaped. */
function renderRaw(payload: unknown): string {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
  return section("Full sealed record", `<pre class="doc">${esc(text)}</pre>`);
}

/**
 * Build the complete self-contained HTML document for an opened evidence pack. Pure (no IO) + deterministic. The
 * output is a full `<!doctype html>` string the caller can save as a .html file or render in an iframe/new tab.
 */
export function renderEvidencePackHtml(input: EvidencePackHtmlInput): string {
  const o = asObject(input.payload);
  const kindLabel = KIND_LABELS[input.kind] || KIND_LABELS.other;

  // Verify banner — the headline trust cue (the party's independent tamper check).
  const verifyBanner = input.verified
    ? `<div class="verify ok">✓ Opened &amp; verified intact — this copy matches its sealed fingerprint exactly.</div>`
    : `<div class="verify bad">⚠ Opened, but the fingerprint did NOT match — this copy may have been altered.</div>`;

  // ── CERTIFIED-INSTRUMENT STRUCTURE ("a good sort of legal layout", modelled on a notarial
  //    certified-true-copy + an eIDAS/ESIGN electronic-evidence record) ──────────────────────────────────────────
  // The reading order mirrors a legal instrument: (1) identification of the record (what + unique reference +
  // date), (2) the parties and their roles/vetting, (3) the substantive attestation/content, (4) the SEAL / jurat
  // block (fingerprint + the chains + how to verify independently), (5) the full record, (6) the disclaimer.
  // The certificate "reference" is the pack's own contentHash prefix — a stable, unique instrument number.
  const certRef = input.packId.slice(0, 12).toUpperCase();

  // 1) IDENTIFICATION — what this instrument is + its unique reference + when it was sealed.
  const header = section(
    "Certified record",
    [
      row("Record type", `<b>${esc(kindLabel)}</b>`),
      row("Reference", `<code>${esc(certRef)}</code>`),
      row("Issued to", `<code>${esc(input.recipient)}</code>`),
      row("Concerning", `<code>${esc(input.ref)}</code>`),
      row("Sealed", esc(fmtTime(input.createdAt))),
    ].join("")
  );

  // 2) PARTIES (identity/vetting — the portable-VRX-ID seam) + 3) the substantive content. Each renders only when
  //    present (thin today, rich when the payload grows — images/plans/sp/chat/statement/parties).
  const content = o
    ? [
        renderParties(o.parties),
        renderEventSummary(o),
        renderImages("Unit images", o.images),
        renderImages("Floor plans", o.plans),
        renderSp(o),
        renderChat(o.chat),
        renderStatement(o.statement),
      ]
        .filter(Boolean)
        .join("")
    : "";

  // 4) SEAL / JURAT — the verification block: the fingerprint + the two public chains it's anchored to + the plain
  //    instruction to verify independently. This is what makes the instrument self-proving.
  const jurat = section(
    "Seal & verification",
    [
      row("Fingerprint", `<code class="hash">${esc(input.contentHash)}</code>`),
      row("Anchored to", `NEAR (live record) &amp; Bitcoin via OpenTimestamps (durable seal)`),
      row("How to verify", `Re-hash this opened copy (SHA-256) — it must equal the fingerprint above. The public anchors confirm it existed, unchanged, as of the sealed date — without revealing its contents.`),
    ].join("")
  );

  // Order = the legal-instrument reading order: banner → identification → parties+content → seal/jurat → full record.
  const body = [verifyBanner, header, content, jurat, renderRaw(input.payload)].filter(Boolean).join("\n");

  // Inline VRX theme (mirrors lib/theme.ts tokens) — dark, institutional, mobile-first, fully offline.
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>VRX evidence record — ${esc(input.ref)}</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;background:#0a0e17;color:#e8ecf4;font:14px/1.6 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:0 0 48px}
  .wrap{max-width:860px;margin:0 auto;padding:0 18px}
  header.top{display:flex;align-items:center;gap:10px;padding:18px 0 10px;border-bottom:1px solid #232d40;margin-bottom:18px}
  header.top .logo{width:26px;height:26px;border-radius:7px;background:linear-gradient(135deg,#3d7dff,#38d39f);display:inline-block}
  header.top h1{font-size:16px;margin:0;letter-spacing:.3px}
  header.top .sub{font-size:11px;color:#9aa6be;margin-left:auto}
  .verify{border-radius:10px;padding:10px 14px;font-size:13px;font-weight:600;margin:0 0 16px}
  .verify.ok{color:#38d39f;background:rgba(56,211,159,.10);border:1px solid rgba(56,211,159,.35)}
  .verify.bad{color:#e8b84b;background:rgba(232,184,75,.10);border:1px solid rgba(232,184,75,.40)}
  .card{background:#131a28;border:1px solid #232d40;border-radius:12px;padding:14px 16px;margin:0 0 14px}
  .card h2{font-size:12px;letter-spacing:.6px;text-transform:uppercase;color:#9aa6be;margin:0 0 10px;font-weight:700}
  .row{display:grid;grid-template-columns:140px 1fr;gap:10px;padding:4px 0;border-top:1px solid #1c2434}
  .row:first-of-type{border-top:0}
  .k{color:#8591a8;font-size:12px}
  .v{color:#e8ecf4;font-size:13px;word-break:break-word}
  code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:#9aa6be;background:#0f1420;border:1px solid #1c2434;border-radius:6px;padding:1px 6px}
  code.hash{font-size:10.5px;word-break:break-all;color:#8591a8}
  .pill{display:inline-block;font-size:11px;font-weight:700;letter-spacing:.4px;color:#38d39f;background:rgba(56,211,159,.10);border:1px solid rgba(56,211,159,.3);border-radius:999px;padding:2px 9px}
  .gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px}
  figure{margin:0}
  figure img{width:100%;border-radius:8px;border:1px solid #232d40;display:block;background:#0f1420}
  figcaption{font-size:11px;color:#9aa6be;margin-top:4px}
  .chat{display:grid;gap:8px}
  .msg{background:#0f1420;border:1px solid #1c2434;border-radius:8px;padding:8px 10px}
  .msg .who{font-size:11px;color:#9aa6be;margin-bottom:2px}
  .msg .when{color:#8591a8;margin-left:6px}
  pre.doc{margin:0;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;color:#cdd5e4;background:#0f1420;border:1px solid #1c2434;border-radius:8px;padding:10px 12px;max-height:420px;overflow:auto}
  table.ledger{width:100%;border-collapse:collapse;font-size:12.5px}
  table.ledger th{text-align:left;color:#8591a8;font-weight:600;font-size:11px;padding:4px 6px;border-bottom:1px solid #232d40}
  table.ledger td{padding:5px 6px;border-bottom:1px solid #1c2434}
  table.ledger .num{text-align:right;font-family:ui-monospace,Menlo,monospace}
  table.ledger .when{color:#8591a8;font-size:11px}
  .ok{color:#38d39f;font-weight:600}
  .due{color:#e8b84b}
  footer{color:#8591a8;font-size:11px;text-align:center;margin-top:22px;line-height:1.7}
  footer b{color:#9aa6be}
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <span class="logo" aria-hidden="true"></span>
    <h1>VRX — your sealed record</h1>
    <span class="sub">offline copy · open anywhere</span>
  </header>
  ${body}
  <footer>
    This is <b>your own independently-openable copy</b>, decrypted with a key only you hold. VRX never sees the key
    and stores only ciphertext it cannot read.<br/>
    The fingerprint above lets anyone confirm this record is genuine and unchanged — <b>without revealing its contents</b>.
    VRX facilitates and seals records so their integrity and timing are independently verifiable; it does not
    adjudicate disputes or warrant legal enforceability — that remains between the parties and their advisers.
  </footer>
</div>
</body>
</html>`;
}

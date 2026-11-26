// VRX PASSPORT â€” watermarked KYC thumbnail (slice 4; design Â§"KYC photo / scans on the card").
//
// The card's photo defaults to a WATERMARKED STAMP-ID THUMBNAIL, not a full scan and not a bare attestation:
// a reduced image with the VRX seal + stamp-id watermarked INTO it, so a leaked/forwarded card can't be used
// to impersonate (the watermark + stamp-id tie the image to the live validator). The holder's OWN pack (their
// key, their copy) may still carry fuller images; the PUBLIC/scannable card gets this watermarked thumbnail.
//
// â”€â”€ SCOPE (honest â€” the "cheap solo pass" the design calls for) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// This is the CHEAP, visible version: a PURE function that composites the given photo into an SVG frame with a
// diagonal "VRX VETTED Â· <stampId>" watermark + a corner seal + the stamp-id caption, returned as a self-
// contained data: URI the card embeds. It does NOT do real cryptographic watermarking, document reduction via
// sharp, or tamper-detectable steganographic metadata â€” that's the FULL KYC pipeline (its own security-sensitive
// arc), and the card still tags KYC [planned] for it. What this delivers: the card VISIBLY shows a sealed,
// non-bare photo treatment so a casual screenshot-lift is obviously watermarked, and the shape/seam is in place
// for the real pipeline to drop into (same `kycSeal` input, richer output).
//
// PURE + SELF-CONTAINED: no I/O, no network. The photo is passed in as a data: URI (or any <img>-able src); the
// output is one SVG data: URI. HTML/attribute-safe (the caller's values are escaped before they reach the SVG).

/** Inputs for a watermarked KYC thumbnail. */
export type KycThumbnailInput = {
  /** The source photo as a data: URI (or relative path the card bundles). Composited into the frame. */
  photoSrc: string;
  /** The stamp / seal id watermarked into the image (a neutral reference, NOT PII) â€” ties the image to the
   *  validator. e.g. a short seal ref. */
  stampId: string;
  /** Optional seal line (defaults to "VRX VETTED"). Capability-level text only, never document contents. */
  sealLabel?: string;
};

/** XML/attribute-escape for safe embedding inside the SVG (the values are data, never markup). */
function x(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Produce a watermarked KYC thumbnail as a self-contained SVG data: URI. PURE.
 * The frame is portrait (card-photo ratio); the photo fills it; a repeating diagonal seal watermark + a corner
 * seal badge + a stamp-id caption sit on top. Visibly sealed â†’ a lifted screenshot is obviously watermarked.
 */
export function renderKycThumbnail(input: KycThumbnailInput): string {
  const W = 168;
  const H = 208;
  const seal = (input.sealLabel?.trim() || "VRX VETTED").toUpperCase();
  const stamp = input.stampId.trim();
  const mark = `${seal} Â· ${stamp}`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <clipPath id="frame"><rect width="${W}" height="${H}" rx="10"/></clipPath>
    <pattern id="wm" width="150" height="46" patternUnits="userSpaceOnUse" patternTransform="rotate(-24)">
      <text x="0" y="24" font-family="ui-sans-serif,system-ui,sans-serif" font-size="11" font-weight="700"
        fill="#38d39f" fill-opacity="0.22" letter-spacing="1">${x(mark)}</text>
    </pattern>
  </defs>
  <g clip-path="url(#frame)">
    <rect width="${W}" height="${H}" fill="#0f1420"/>
    <image href="${x(input.photoSrc)}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice"/>
    <!-- diagonal repeating seal watermark across the whole face -->
    <rect width="${W}" height="${H}" fill="url(#wm)"/>
    <!-- a darkened caption strip carrying the stamp id (non-bare: the image is always tied to a reference) -->
    <rect x="0" y="${H - 22}" width="${W}" height="22" fill="#0a0e17" fill-opacity="0.72"/>
    <text x="7" y="${H - 7}" font-family="ui-monospace,Menlo,monospace" font-size="9" fill="#9aa6be">${x(mark)}</text>
    <!-- corner seal badge (doubled so the vetting overlay reads clearly) -->
    <circle cx="${W - 26}" cy="26" r="20" fill="#0a0e17" fill-opacity="0.82" stroke="#38d39f" stroke-opacity="0.7" stroke-width="1.5"/>
    <text x="${W - 26}" y="33" text-anchor="middle" font-family="ui-sans-serif,system-ui,sans-serif"
      font-size="20" font-weight="800" fill="#38d39f">âœ“</text>
    <rect width="${W}" height="${H}" rx="10" fill="none" stroke="#232d40"/>
  </g>
</svg>`;

  // base64 so the data: URI is robust to any characters in the composited photo src.
  const b64 = typeof btoa === "function" ? btoa(unescape(encodeURIComponent(svg))) : Buffer.from(svg, "utf8").toString("base64");
  return `data:image/svg+xml;base64,${b64}`;
}

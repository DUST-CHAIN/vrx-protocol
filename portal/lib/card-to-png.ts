// card-to-png — turn a self-contained passport-card HTML string into a PNG blob, with ZERO new deps.
//
// WHY ([[vrx-passport-followups]]): the holder panel can download the card as HTML, but people want a PNG
// to drop into a wallet app / chat / print. The card (lib/vrx-passport-card) is already ONE self-contained HTML
// document — inline <style>, inline SVG, a QR as a data: URI, NO external fetch — which makes it snapshot-able with
// only native browser APIs: render it, wrap its DOM in an SVG <foreignObject>, load that SVG as an <img>, paint to
// a <canvas>, and read the canvas as a PNG blob.
//
// WHY NO html2canvas / html-to-image: (1) the card renders inside a SANDBOXED iframe in the panel, which a DOM lib
// can't reach into; (2) those libs are heavy and flaky with the SVG + data-URI content the card uses; (3) every
// pixel the card needs is already same-origin (inline styles + data: URIs), so the foreignObject route keeps the
// canvas UNTAINTED — `toBlob` works, no CORS taint. Doing it by hand is smaller AND more robust here.
//
// HONEST limits (documented, not hidden): foreignObject snapshotting paints the CURRENT layout of the card as the
// browser lays it out — it rasterises the FRONT face; the flippable <details> "back" is captured in whatever
// open/closed state it's rendered in (we snapshot it CLOSED, matching how a scanner first sees the card). Fonts are
// the system UI stack the card already uses (no webfont fetch to inline). This is a faithful picture of the card as
// shown, not a re-layout.

/** Options for the snapshot. */
export type CardPngOptions = {
  /** Device-pixel scale for crispness (2 = retina-sharp, the default). Clamped to [1, 4]. */
  scale?: number;
  /** Explicit CSS width to lay the card out at. Defaults to the card's natural 420px. */
  width?: number;
  /** Background behind the card (the card body is dark; keep it matching so transparent corners read right). */
  background?: string;
};

const DEFAULT_WIDTH = 420;
const CARD_BG = "#0a0e17"; // mirrors the card body --bg

/**
 * Render a passport-card HTML document to a PNG Blob. Browser-only (uses DOM + canvas). Returns the PNG blob, or
 * throws if the environment can't snapshot (caller should fall back to the HTML download). PURE w.r.t. app state —
 * it only reads the string it's given and transient offscreen DOM it creates + removes itself.
 */
export async function cardHtmlToPngBlob(cardHtml: string, opts: CardPngOptions = {}): Promise<Blob> {
  if (typeof document === "undefined") throw new Error("cardHtmlToPngBlob: browser-only");
  const scale = Math.min(4, Math.max(1, opts.scale ?? 2));
  const width = opts.width ?? DEFAULT_WIDTH;
  const background = opts.background ?? CARD_BG;

  // 1) Lay the card out offscreen in a real iframe so we get the browser's true layout + measured height. The card
  //    is a full <!doctype html> doc; an iframe renders it exactly as the panel's visible iframe does.
  const { bodyHtml, styleHtml, height, bodyPadding, bodyBackground } = await measureCard(cardHtml, width);

  // 2) Build an SVG whose <foreignObject> carries the card's <style> + body markup. Everything is same-origin
  //    (inline + data: URIs) so the resulting <img> does NOT taint the canvas. The foreignObject root is a <div>,
  //    not a <body>, so the card's own `body{padding;background}` rule wouldn't apply — carry those through
  //    explicitly so the snapshot matches the on-screen card (the card body has vertical padding around the wrap).
  const svg = buildCardSvg({ bodyHtml, styleHtml, width, height, background: bodyBackground || background, bodyPadding });

  const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);

  // 3) Paint to a scaled canvas and read a PNG blob.
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("cardHtmlToPngBlob: no 2d context");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.drawImage(img, 0, 0);

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("cardHtmlToPngBlob: toBlob returned null"))), "image/png");
  });
}

/**
 * Convert every `<img ... src="data:...">` in the card body into a `<div>` with the same classes and the image set
 * as a CSS `background-image` (cover/center). PURE string transform.
 *
 * WHY (the bug the live walk caught): an `<img>` ELEMENT inside an SVG `<foreignObject>` does NOT rasterise when
 * that SVG is loaded via `<img>` — Chrome fails the whole SVG load (`img.onerror`), so the card produced no PNG at
 * all (only the graceful HTML fallback fired). A data: URI set as a CSS `background-image`, by contrast, DOES
 * rasterise and keeps the canvas untainted (same-origin). The card's only images are the QR + the photo/placeholder,
 * both self-contained data: URIs, so this swap is loss-free and keeps the (essential) QR in the exported image.
 * Unit tests + tsc could never have caught this — it's a real-browser rasteriser limitation, only a live render shows it.
 *
 * SIZING (the live eyeball): the QR is a SQUARE that must stay un-cropped — `background-size:cover` would
 * crop it and clip its rounded corners, so a `.qr` box uses `contain` (whole QR visible, still scannable). The photo
 * keeps `cover` (fills its portrait box like the original `object-fit:cover`).
 */
export function imgToBackgroundDiv(bodyHtml: string): string {
  return bodyHtml.replace(/<img\b([^>]*?)\/?>/gi, (whole, attrs: string) => {
    const cls = (attrs.match(/\bclass="([^"]*)"/i) || [])[1] || "";
    const src = (attrs.match(/\bsrc="([^"]*)"/i) || [])[1] || "";
    if (!src) return whole; // nothing to carry → leave as-is
    // The src came from the card renderer (already HTML-escaped), but we're moving it into a CSS url('…') context —
    // a DIFFERENT grammar. Percent-encode the chars that could break out of the quoted url: single-quote, the
    // closing paren, backslash, and whitespace. The card's srcs are base64/percent-encoded data: URIs (which never
    // legitimately contain these), so this is loss-free + defense-in-depth against a malformed/hostile src.
    const safeSrc = src.replace(/['()\\\s]/g, (c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0"));
    const clsAttr = cls ? ` class="${cls}"` : "";
    // A QR must not be cropped (it's a square + has rounded corners) → contain; everything else fills its box → cover.
    const size = /\bqr\b/.test(cls) ? "contain" : "cover";
    return `<div${clsAttr} style="background-image:url('${safeSrc}');background-size:${size};background-position:center;background-repeat:no-repeat"></div>`;
  });
}

/**
 * Build the foreignObject SVG wrapping the card's extracted <style> + body markup at a fixed width/height. PURE +
 * DOM-free (string only) so it's unit-testable without a browser. Everything it embeds is same-origin (inline
 * styles + data: URIs the card already carries), which is what keeps the painted canvas untainted. Card `<img>`
 * elements are converted to background-image divs first (see imgToBackgroundDiv — foreignObject can't rasterise <img>).
 */
export function buildCardSvg(args: {
  bodyHtml: string;
  styleHtml: string;
  width: number;
  height: number;
  background: string;
  /** The card body's own padding (e.g. "24px 0") — re-applied to the wrapper since a <div> isn't a <body>. */
  bodyPadding?: string;
}): string {
  const { bodyHtml, styleHtml, width, height, background, bodyPadding } = args;
  const pad = bodyPadding ? `padding:${bodyPadding};` : "";
  const safeBody = imgToBackgroundDiv(bodyHtml);
  // Pin an explicit sans-serif on the wrapper (the live eyeball): when the SVG rasterises, a `ui-sans-serif`
  // / `system-ui` stack doesn't resolve inside the foreignObject image context and Chrome falls back to its default
  // (serif-ish) font, so the card looked "default". Naming concrete families forces the intended look in the PNG.
  const font = "font-family:'Segoe UI',system-ui,Roboto,Helvetica,Arial,sans-serif;";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<foreignObject width="100%" height="100%">` +
    `<div xmlns="http://www.w3.org/1999/xhtml" style="box-sizing:border-box;width:${width}px;background:${background};${font}${pad}">` +
    `<style>${styleHtml}</style>${safeBody}` +
    `</div></foreignObject></svg>`
  );
}

/**
 * Render the card into a throwaway offscreen iframe to extract its <style> + body markup AND its true laid-out
 * height at the target width. We snapshot the card as first shown (back <details> closed). Always removes the iframe.
 */
async function measureCard(
  cardHtml: string,
  width: number
): Promise<{ bodyHtml: string; styleHtml: string; height: number; bodyPadding: string; bodyBackground: string }> {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.cssText = `position:fixed;left:-9999px;top:0;width:${width}px;height:10px;border:0;visibility:hidden`;
  document.body.appendChild(iframe);
  try {
    const doc = iframe.contentDocument;
    if (!doc) throw new Error("measureCard: no iframe document");
    doc.open();
    doc.write(cardHtml);
    doc.close();
    // Let layout settle (data: URI images decode synchronously-ish, but give the frame one tick).
    await nextFrame();
    const styleHtml = Array.from(doc.querySelectorAll("style"))
      .map((s) => s.textContent || "")
      .join("\n");
    const body = doc.body;
    const bodyHtml = body ? body.innerHTML : "";
    // The card's own body padding + background aren't carried by innerHTML (a <div> wrapper isn't a <body>), so
    // read the computed values to reproduce them on the snapshot wrapper. iframe.contentWindow is same-origin.
    const win = iframe.contentWindow;
    const cs = win && body ? win.getComputedStyle(body) : null;
    const bodyPadding = cs
      ? `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`
      : "";
    const bodyBackground = cs ? cs.backgroundColor : "";
    // scrollHeight of the body is the true content height at this width (it already includes the body padding).
    const measured = body ? Math.ceil(body.scrollHeight) : 0;
    const height = Math.max(1, measured);
    return { bodyHtml, styleHtml, height, bodyPadding, bodyBackground };
  } finally {
    iframe.remove();
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("cardHtmlToPngBlob: SVG image failed to load"));
    img.src = src;
  });
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 16);
  });
}

/** Trigger a browser download of a blob under `filename`. Small shared helper (mirrors the panel's HTML download). */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

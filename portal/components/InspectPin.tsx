"use client";

// In-app "Inspect & Pin" dev overlay (Bug 2, the idea → built).
//
// A DEV-ONLY overlay that lets point at an EXACT UI element — no more "which button did you
// mean?" round-trips. It is NON-INVASIVE by design: it injects NO ids/GUIDs into the real UI. When
//  arms inspect mode and hovers/clicks an element, it READS what's already there on demand:
//   • the React component display name    (walks the element's React fiber)
//   • the source file:line                (React's _debugSource, present in DEV builds only)
//   • a best-effort stable DOM selector   (id / data-* / nth-of-type path)
//   • a trimmed text snippet
// and builds a compact pin tag like  `BuyerPaymentPanel.tsx:234 · "Pay deposit" button`.
// The pin is copied to the clipboard AND posted to /api/ui-pins (→ portal/.data/ui-pins.json), the UI
// twin of the franc-mom-notes channel: reads the pin list at session start.
//
// FENCE: renders nothing unless demoRoleUxArmed (public-demo flag OR localnet god-mode). On a real
// wallet deploy both flags are unset → this component is null and /api/ui-pins 403s, so it can never
// ship to prod. Same fence as DevAccountSwitcher.

import { useCallback, useEffect, useRef, useState } from "react";
import { demoRoleUxArmed } from "@/lib/dev-signer-fence";

type Resolved = {
  component?: string;
  source?: string;
  selector?: string;
  text?: string;
  label: string;
};

// --- React fiber introspection (dev-build only; degrades gracefully in prod builds) ---------------

function fiberOf(el: Element): any {
  for (const key in el) {
    if (key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")) {
      return (el as any)[key];
    }
  }
  return null;
}

/** Walk up the fiber tree to the nearest NAMED function/class component + its _debugSource. */
function componentInfo(el: Element): { name?: string; source?: string } {
  let fiber = fiberOf(el);
  let name: string | undefined;
  let source: string | undefined;
  let hops = 0;
  while (fiber && hops < 30) {
    const t = fiber.type;
    if (!name && t && typeof t !== "string") {
      const n = t.displayName || t.name;
      if (n && n !== "Unknown") name = n;
    }
    if (!source && fiber._debugSource) {
      const s = fiber._debugSource;
      const file = String(s.fileName || "").split(/[\\/]/).pop();
      if (file) source = `${file}:${s.lineNumber ?? "?"}`;
    }
    if (name && source) break;
    fiber = fiber.return;
    hops++;
  }
  return { name, source };
}

/** Best-effort stable-ish DOM selector: #id → [data-*] → tag.classes → nth-of-type path (short). */
function selectorOf(el: Element): string {
  if (el.id) return `#${el.id}`;
  for (const a of Array.from(el.attributes)) {
    if (a.name.startsWith("data-") && a.value) return `[${a.name}="${a.value}"]`;
  }
  const parts: string[] = [];
  let node: Element | null = el;
  let depth = 0;
  while (node && node.nodeType === 1 && depth < 4 && node.tagName.toLowerCase() !== "body") {
    const cur: Element = node;
    let part = cur.tagName.toLowerCase();
    const parent: Element | null = cur.parentElement;
    if (parent) {
      const sameTag = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
      if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(cur) + 1})`;
    }
    parts.unshift(part);
    if (node.id) {
      parts[0] = `#${node.id}`;
      break;
    }
    node = parent;
    depth++;
  }
  return parts.join(" > ");
}

function textOf(el: Element): string {
  const t = (el.textContent || "").replace(/\s+/g, " ").trim();
  return t.length > 60 ? t.slice(0, 60) + "…" : t;
}

function resolve(el: Element): Resolved {
  const { name, source } = componentInfo(el);
  const selector = selectorOf(el);
  const text = textOf(el);
  const tag = el.tagName.toLowerCase();
  const kind = text ? `"${text}" ${tag}` : tag;
  // Compact human label. React's _debugSource (file:line) is absent in newer Next/React dev builds, so
  // lead with whatever locates the element most precisely: source:line if present, else the component
  // name, and ALWAYS append the DOM selector as a fallback anchor can grep/query for.
  const head = source || name || selector;
  const anchor = head !== selector ? ` [${selector}]` : "";
  const label = `${head} · ${kind}${anchor}`;
  return { component: name, source, selector, text, label };
}

// --------------------------------------------------------------------------------------------------

export default function InspectPin() {
  const [armed, setArmed] = useState(false); // inspect mode on/off
  const [mounted, setMounted] = useState(false); // fence (read env client-side after mount)
  const [hover, setHover] = useState<Resolved | null>(null);
  // The bounding rect of the element currently under the cursor — drives the red highlight box. We draw a
  // separate fixed overlay over the target rather than mutating the target's own style (non-invasive).
  const [hoverRect, setHoverRect] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const [lastPin, setLastPin] = useState<string | null>(null);
  const [count, setCount] = useState(0);
  // The tool is ALWAYS just a small draggable pin icon — tap to arm/disarm inspect, drag to move
  // it anywhere; it never expands into a panel that could cover the page.
  // Draggable position of the puck. null = the default anchor (above the Help widget). Once dragged we
  // pin to an absolute {top,left}. A tiny drag threshold distinguishes a click (expand) from a move.
  const [puckPos, setPuckPos] = useState<{ top: number; left: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; moved: boolean; dx: number; dy: number } | null>(null);
  const boxRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setMounted(demoRoleUxArmed());
  }, []);

  // refresh the pin count when the panel opens
  const refreshCount = useCallback(() => {
    fetch("/api/ui-pins")
      .then((r) => (r.ok ? r.json() : { pins: [] }))
      .then((d) => setCount(Array.isArray(d.pins) ? d.pins.length : 0))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (mounted) refreshCount();
  }, [mounted, refreshCount]);

  // Is this element part of OUR overlay? (don't inspect ourselves)
  const isOurs = useCallback((el: Element | null): boolean => {
    return !!el && !!boxRef.current && (boxRef.current === el || boxRef.current.contains(el));
  }, []);

  useEffect(() => {
    if (!armed) {
      setHover(null);
      setHoverRect(null);
      return;
    }
    const onMove = (e: MouseEvent) => {
      const el = e.target as Element | null;
      if (!el || isOurs(el)) {
        setHover(null);
        setHoverRect(null);
        return;
      }
      setHover(resolve(el));
      const r = el.getBoundingClientRect();
      setHoverRect({ top: r.top, left: r.left, width: r.width, height: r.height });
    };
    // RIGHT-CLICK to pin — so normal LEFT-click interactions keep working while inspect mode is
    // armed: you can navigate/open panels AND pin elements in the same pass. We suppress the browser context
    // menu only while armed (a dev tool; Escape exits). Apps virtually never bind right-click, so no collision.
    const onContext = (e: MouseEvent) => {
      const el = e.target as Element | null;
      if (!el || isOurs(el)) return; // our own controls behave normally (incl. their own context menu)
      e.preventDefault();
      e.stopPropagation();
      pin(resolve(el));
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setArmed(false);
    };
    // capture phase so we intercept before the app's own handlers fire
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("contextmenu", onContext, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("contextmenu", onContext, true);
      document.removeEventListener("keydown", onKey, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [armed, isOurs]);

  const pin = useCallback(
    (r: Resolved) => {
      const payload = {
        label: r.label,
        component: r.component,
        source: r.source,
        selector: r.selector,
        text: r.text,
        url: typeof window !== "undefined" ? window.location.pathname + window.location.search : undefined,
      };
      // copy to clipboard (best-effort) so can paste it straight into chat
      try {
        navigator.clipboard?.writeText(r.label);
      } catch {
        /* clipboard blocked — the POST below is the durable path */
      }
      fetch("/api/ui-pins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((d) => {
          if (d?.count != null) setCount(d.count);
        })
        .catch(() => {});
      setLastPin(r.label);
    },
    [],
  );

  const clearPins = useCallback(() => {
    fetch("/api/ui-pins", { method: "DELETE" })
      .then(() => {
        setCount(0);
        setLastPin(null);
      })
      .catch(() => {});
  }, []);

  // ── Draggable collapsed puck (mirrors the Help widget's drag). A small move = drag; a tap = expand. ─────────
  const onPuckDown = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const el = e.currentTarget;
    const r = el.getBoundingClientRect();
    dragRef.current = { startX: e.clientX, startY: e.clientY, moved: false, dx: e.clientX - r.left, dy: e.clientY - r.top };
    el.setPointerCapture(e.pointerId);
  }, []);
  const onPuckMove = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d) return;
    if (Math.abs(e.clientX - d.startX) > 3 || Math.abs(e.clientY - d.startY) > 3) d.moved = true;
    if (d.moved) {
      const top = Math.max(4, Math.min(e.clientY - d.dy, window.innerHeight - 20));
      const left = Math.max(4, Math.min(e.clientX - d.dx, window.innerWidth - 20));
      setPuckPos({ top, left });
    }
  }, []);
  const onPuckUp = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (d && !d.moved) {
      // a tap (not a drag) toggles inspect mode directly — the puck IS the control, no panel
      setArmed((a) => !a);
      setLastPin(null);
    }
  }, []);

  if (!mounted) return null;

  // The puck's current on-screen position. Default = above the Help "?" puck (bottom-right); once dragged we
  // pin to absolute {top,left}. Small chips (hover readout / pinned confirm / clear) anchor to THIS, never to
  // the logo's corner — so the tool is only ever a small movable icon, nothing covers the page.
  const anchorStyle: React.CSSProperties = puckPos
    ? { top: puckPos.top, left: puckPos.left }
    : { bottom: "calc(134px + env(safe-area-inset-bottom, 0px))", right: 10 };
  // Chips sit just to the LEFT of the puck (it lives near the right edge) and above it, so they never overlap it.
  const chipAnchor: React.CSSProperties = puckPos
    ? { top: Math.max(4, puckPos.top - 4), left: undefined, right: `calc(100vw - ${puckPos.left}px + 8px)` }
    : { bottom: "calc(134px + env(safe-area-inset-bottom, 0px))", right: 44 };

  return (
    <>
      {/* The red DOTTED highlight box over the hovered element — a fixed overlay matching its bounding rect, so
          we never mutate the target's own style. pointer-events:none so it doesn't steal the hover/click. */}
      {armed && hoverRect && (
        <div
          aria-hidden
          style={{
            position: "fixed",
            top: hoverRect.top,
            left: hoverRect.left,
            width: hoverRect.width,
            height: hoverRect.height,
            border: "1px dotted #ff3b5c",
            borderRadius: 3,
            background: "rgba(255,59,92,0.08)",
            pointerEvents: "none",
            zIndex: 99998,
          }}
        />
      )}

      {/* A small chip anchored next to the puck: the live hover readout while armed, else a brief "pinned"
          confirmation, else (idle, with pins) a clear control. Never a full panel — nothing covers the page. */}
      {(armed && hover) || (!armed && lastPin) || (!armed && !lastPin && count > 0) ? (
        <div
          style={{
            position: "fixed",
            ...chipAnchor,
            zIndex: 901,
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
            fontSize: 11.5,
            maxWidth: "min(70vw, 300px)",
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: 4,
          }}
        >
          {armed && hover && (
            <div
              style={{
                background: "#0b1f2a",
                color: "#8fe3ff",
                border: "1px solid #2b6c86",
                borderRadius: 6,
                padding: "5px 8px",
                lineHeight: 1.4,
                wordBreak: "break-all",
                textAlign: "right",
                boxShadow: "0 4px 18px rgba(0,0,0,0.5)",
              }}
            >
              <div style={{ color: "#bfefff", fontWeight: 600 }}>{hover.source || hover.component || "(element)"}</div>
              {hover.text ? <div style={{ opacity: 0.85 }}>{hover.text}</div> : null}
              <div style={{ opacity: 0.6, marginTop: 2 }}>right-click to pin · esc to exit</div>
            </div>
          )}
          {!armed && lastPin && (
            <div
              style={{
                background: "#12210f",
                color: "#aef5a0",
                border: "1px solid #3f7a2e",
                borderRadius: 6,
                padding: "5px 8px",
                wordBreak: "break-all",
                textAlign: "right",
              }}
            >
              📌 {lastPin}
            </div>
          )}
          {!armed && count > 0 && (
            <button
              onClick={clearPins}
              title="clear the pin list"
              style={{
                background: "#141c28",
                color: "#8aa0b8",
                border: "1px solid #33475f",
                borderRadius: 6,
                padding: "3px 8px",
                cursor: "pointer",
              }}
            >
              {count} pin{count === 1 ? "" : "s"} · clear
            </button>
          )}
        </div>
      ) : null}

      {/* The control itself: ALWAYS just a small draggable pin icon — tap to arm/disarm inspect, drag to move it
 anywhere on screen. No expanding panel. Red while armed so its state reads at a glance;
          a ring shows a non-zero pin count. */}
      <button
        ref={boxRef}
        onPointerDown={onPuckDown}
        onPointerMove={onPuckMove}
        onPointerUp={onPuckUp}
        title={`Inspect & Pin — ${armed ? "inspecting (tap to stop)" : "tap to inspect"}, drag to move${count > 0 ? ` · ${count} pin${count === 1 ? "" : "s"}` : ""}`}
        aria-label="Inspect & Pin (tap to inspect, drag to move)"
        aria-pressed={armed}
        style={{
          position: "fixed",
          ...anchorStyle,
          zIndex: 900,
          width: 26,
          height: 26,
          borderRadius: 13,
          padding: 0,
          cursor: "grab",
          touchAction: "none",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 14,
          lineHeight: 1,
          background: armed ? "#5a1026" : "#141c28",
          border: `1px solid ${armed ? "#ff3b5c" : "#33475f"}`,
          color: armed ? "#ffd1dc" : "#8fa6c2",
          opacity: armed ? 0.95 : 0.82,
          boxShadow: count > 0 ? "0 0 0 2px rgba(120,160,200,0.30)" : "0 2px 8px rgba(0,0,0,0.4)",
        }}
      >
        📌
      </button>
    </>
  );
}

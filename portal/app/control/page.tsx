// VRX Live Control Center — the dashboard (Slice 1,; pretty pass). A standalone, demo-gated,
// noindex watch surface (deliberately OFF the normal nav — never a tab in the real product). It opens an SSE
// EventSource on /api/control/stream and renders, live: a run banner (which scenario, pass/fail, elapsed,
// block height, FastNEAR credits), a per-session grid (who/role/phase/last-action/pass-fail), and a
// newest-on-top event feed. the design docs §3 Layer B.
//
// Recording note: captures are TOP-OF-PAGE ONLY. So the banner + session row + the newest
// events all live in the top band and never scroll off; the event feed is a fixed-height, newest-on-top
// scroller. Presenter FX (the pick): the newest event row fades in, and a landed on-chain confirm gets
// the theme's green confirm-flash — the ONLY things that glow are on-chain truths (theme brief §3).
//
// Read-only view: all state arrives over SSE from the in-memory bus the orchestrator feeds. Nothing here
// mutates anything. If the demo flag is off, the stream route 404s and the page shows "disabled".

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { T } from "@/lib/theme";
import { SLIDES } from "@/lib/control-center/slides";
import VrxLogoMark from "@/components/VrxLogoMark";

type ControlEvent = {
  seq: number;
  sessionId: string;
  role: string;
  account: string;
  action: string;
  target?: string;
  result: "ok" | "fail" | "info";
  detail?: string;
  phase?: string;
  ts: number;
};

type SessionState = {
  sessionId: string;
  role: string;
  account: string;
  phase: string;
  lastAction: string;
  lastDetail: string;
  okCount: number;
  failCount: number;
  updatedTs: number;
};

type Scenario = { id: string; title: string; category: string; rpc: string };
type Intro = { title: string; count: number };
type Outro = { passed: number; total: number; keyed: number | null; ms: number | null };

const ROLE_COLOR: Record<string, string> = {
  buyer: T.accent,
  agent: T.alt,
  agency: "#d98cc7",
  developer: T.vetted,
  operator: T.hold,
  system: T.dim,
};

const CATEGORY_COLOR: Record<string, string> = {
  happy: T.vetted,
  money: T.hold,
  adversarial: T.danger,
  multiparty: T.alt,
};

// Actions that represent a landed on-chain / money-settling truth → earn the green confirm-flash.
const ONCHAIN_ACTIONS = new Set([
  "reserve", "pay_deposit", "release", "grant_exclusive", "hand_token", "verdict", "held", "settled", "confirm",
]);
function isConfirm(e: ControlEvent): boolean {
  return e.result === "ok" && ONCHAIN_ACTIONS.has(e.action);
}

function resultColor(r: ControlEvent["result"]): string {
  return r === "ok" ? T.vetted : r === "fail" ? T.danger : T.dim;
}

function clock(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// The on-screen caption shows the EXACT words speaks (manifest `text`, both derive from NARRATION[key] — they
// can't drift). The spoken text carries phonetic spellings so the TTS pronounces acronyms/numbers right
// ("V.R.X.", "A.I.", "T.E.E.", "three-oh-one", "two-hour"); strip those for a readable caption — the WORDS are
// identical, only the rendering is cleaned (: screen must match the voice, no see/hear mismatch).
function toCaption(say: string): string {
  return say
    .replace(/\bV\.R\.X\./g, "VRX")
    .replace(/\bA\.I\./g, "AI")
    .replace(/\bT\.E\.E\./g, "TEE")
    .replace(/\bK\.Y\.C\./g, "KYC")
    .replace(/\bS\.&\.?P\.?\b/g, "S&P")
    .replace(/\s+—\s+/g, " — ")
    .trim();
}

// The narration manifest: key → { text (exact spoken words), secs (clip duration) }. Fetched once; drives both
// the caption text AND the on-screen hold (so the voice is never cut off).
type ClipMeta = { text?: string; secs?: number };

export default function ControlCenterPage() {
  const [connected, setConnected] = useState<"init" | "live" | "down">("init");
  const [sessions, setSessions] = useState<Map<string, SessionState>>(new Map());
  const [events, setEvents] = useState<ControlEvent[]>([]);
  const [height, setHeight] = useState<number | null>(null);
  const [credits, setCredits] = useState<number | null>(null);
  const [scenario, setScenario] = useState<Scenario | null>(null);
  const [intro, setIntro] = useState<Intro | null>(null);
  const [outro, setOutro] = useState<Outro | null>(null);
  const [runStartTs, setRunStartTs] = useState<number | null>(null);
  const [now, setNow] = useState<number>(() => 0); // SSR-stable; set on mount
  const topSeq = events[0]?.seq ?? -1; // for the newest-row pulse

  // Resizable split — sets the event-feed width himself by dragging the divider. Persisted so a
  // reload keeps his chosen layout. `rightW` = the right (event feed) column width in px.
  const [rightW, setRightW] = useState<number>(460);
  useEffect(() => {
    const saved = Number(localStorage.getItem("vrxControlRightW"));
    if (Number.isFinite(saved) && saved >= 300) setRightW(saved);
  }, []);
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  const onDragStart = (e: React.MouseEvent) => {
    dragRef.current = { startX: e.clientX, startW: rightW };
    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      // Dragging the handle LEFT widens the right pane; RIGHT narrows it.
      const next = Math.max(300, Math.min(1000, dragRef.current.startW - (ev.clientX - dragRef.current.startX)));
      setRightW(next);
    };
    const onUp = () => {
      dragRef.current = null;
      try { localStorage.setItem("vrxControlRightW", String(rightWRef.current)); } catch { /* ok */ }
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.userSelect = "";
    };
    document.body.style.userSelect = "none"; // no text-selection while dragging
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };
  const rightWRef = useRef(rightW);
  useEffect(() => { rightWRef.current = rightW; }, [rightW]);

  // Narration manifest (exact spoken text + clip seconds per key) — captions match the voice, and slide holds use
  // the real durations so is never cut off.
  const [clips, setClips] = useState<Record<string, ClipMeta>>({});
  const clipsRef = useRef<Record<string, ClipMeta>>({});
  useEffect(() => { clipsRef.current = clips; }, [clips]);
  useEffect(() => {
    let alive = true;
    void fetch("/control/narration/manifest.json", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => { if (alive && j?.clips) setClips(j.clips as Record<string, ClipMeta>); })
      .catch(() => { /* captions degrade to titles if the manifest can't load */ });
    return () => { alive = false; };
  }, []);
  const captionFor = (key: string): string | null => {
    const t = clipsRef.current[key]?.text;
    return t ? toCaption(t) : null;
  };

  // ── NARRATION — 's voice, one clip per scenario (+ intro/outro), played WHEN that scenario starts so
  //    voice ↔ on-screen action are connected. Clips are pre-rendered MP3s (edge-tts) at /control/narration/<key>.mp3.
  //    OFF by default (a browser blocks autoplay audio until a user gesture anyway — the ▶ Run / 🔊 click arms it);
  //    toggle with the 🔊 button. A new clip interrupts the previous one (narration tracks the latest scenario). ──
  const [narrate, setNarrate] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);   // 's voice clip (one at a time)
  const bedRef = useRef<HTMLAudioElement | null>(null);     // the looping ambient music bed (quiet)
  const chimeRef = useRef<HTMLAudioElement | null>(null);   // the ding-dong transition marker
  const lastCatRef = useRef<string | null>(null);           // last scenario category → chime only on a CHANGE
  const narrateRef = useRef(false);
  useEffect(() => { narrateRef.current = narrate; }, [narrate]);

  // Start/stop the ambient bed with the narration toggle (low volume — it sits UNDER 's voice).
  useEffect(() => {
    try {
      if (narrate) {
        if (!bedRef.current) { const b = new Audio("/control/ambient-bed.wav"); b.loop = true; b.volume = 0.18; bedRef.current = b; }
        void bedRef.current.play().catch(() => { /* needs the toggle-click gesture — which this is */ });
      } else { bedRef.current?.pause(); }
    } catch { /* best-effort */ }
  }, [narrate]);

  const playClip = (key: string) => {
    if (!narrateRef.current || !key) return;
    try {
      const prev = audioRef.current;
      // If a clip is still playing when the next scenario arrives (a close event boundary), a hard pause makes an
      // ugly mid-word CHOP ("it breaks the voice"). Hand the OUTGOING clip to a throwaway clone and
      // fade IT out over ~180ms while the new clip starts clean on a fresh element — the tail reads as a gentle
      // duck, never a cut. The suite's clip-length hold makes an overlap rare; this covers the edge cases.
      if (prev && !prev.paused && !prev.ended) {
        const dying = prev;
        let v = dying.volume;
        const fade = setInterval(() => {
          v -= 0.12;
          if (v <= 0) { clearInterval(fade); try { dying.pause(); } catch { /* ok */ } }
          else { try { dying.volume = Math.max(0, v); } catch { /* ok */ } }
        }, 22);
        setTimeout(() => { clearInterval(fade); try { dying.pause(); } catch { /* ok */ } }, 240);
      }
      // Fresh element for the new clip so the fade above can finish independently.
      const a = new Audio();
      audioRef.current = a;
      a.volume = 1.0;
      a.src = `/control/narration/${encodeURIComponent(key)}.mp3`;
      void a.play().catch(() => { /* autoplay blocked until a gesture — the toggle click arms it */ });
    } catch { /* no audio element / unsupported — narration is best-effort, never blocks the run */ }
  };

  // A soft ding-dong when the SUBJECT changes (a new scenario category: happy → money → adversarial → …).
  // Returns TRUE when it actually chimed, so the caller can give the bell a clean beat BEFORE the voice starts
  // (otherwise the chime + the new line collide and the voice sounds cut off / rushed).
  const CHIME_LEAD_MS = 850; // how long to let the bell ring before begins the new line
  const maybeChime = (category: string | undefined): boolean => {
    if (!narrateRef.current || !category) return false;
    if (lastCatRef.current === category) return false; // same subject → no chime
    lastCatRef.current = category;
    try {
      if (!chimeRef.current) { const c = new Audio("/control/chime-transition.wav"); c.volume = 0.5; chimeRef.current = c; }
      chimeRef.current.currentTime = 0;
      void chimeRef.current.play().catch(() => { /* best-effort */ });
      return true;
    } catch { /* best-effort */ return false; }
  };

  // Fold a snapshot's session list into the map. Intercepts the scenario-banner event so it never becomes a card.
  const applySnapshot = (snap: { events: ControlEvent[]; sessions: SessionState[]; runStartTs: number | null }) => {
    const m = new Map<string, SessionState>();
    for (const s of snap.sessions) if (s.sessionId !== "control") m.set(s.sessionId, s);
    setSessions(m);
    const rev = [...snap.events].reverse();
    const banner = rev.find((e) => e.action === "scenario");
    if (banner) setScenario(parseScenario(banner));
    // A fresh load / hard-refresh must NOT replay a prior run's full-screen intro/outro card (the "sticky outro"
    // trap — the recorder lands on a stale END frame). The operator presses ▶ Present / ▶ Run suite to begin, and
    // the LIVE events then show the cards. So on a snapshot we clear both overlays and only restore the session
    // grid + event log for context.
    setIntro(null);
    setOutro(null);
    const META = new Set(["scenario", "run_intro", "run_outro"]);
    setEvents([...snap.events].reverse().filter((e) => !META.has(e.action))); // newest-on-top, meta-events excluded
    setRunStartTs(snap.runStartTs);
  };

  const applyEvent = (e: ControlEvent) => {
    if (e.action === "run_intro") { setIntro(parseJson(e.detail)); setOutro(null); lastCatRef.current = null; playClip("intro"); return; } // start card
    if (e.action === "run_outro") { setOutro(parseJson(e.detail)); setIntro(null); playClip("outro"); return; }  // end card
    if (e.action === "reset") { setOutro(null); lastCatRef.current = null; } // a fresh run clears a lingering end card
    if (e.action === "scenario") {
      const s = parseScenario(e); setScenario(s); setIntro(null);
      const chimed = maybeChime(s?.category); // bell on subject change…
      // …then narrate. If the bell just rang, let it ring for a beat so the chime + the new line don't collide
      // (the voice no longer sounds cut off / rushed by the bell). No chime → start immediately.
      if (s?.id) { if (chimed) setTimeout(() => playClip(s.id), CHIME_LEAD_MS); else playClip(s.id); }
      return;
    }
    setEvents((prev) => [e, ...prev].slice(0, 300));
    setRunStartTs((prev) => (prev == null ? e.ts : prev));
    setSessions((prev) => {
      if (e.sessionId === "control" && e.action === "reset") return new Map(); // run reset → clear the grid
      if (e.sessionId === "control") return prev; // other control/system markers don't get a session card
      const m = new Map(prev);
      const old = m.get(e.sessionId);
      m.set(e.sessionId, {
        sessionId: e.sessionId,
        role: e.role,
        account: e.account,
        phase: e.phase ?? old?.phase ?? "—",
        lastAction: e.action,
        lastDetail: e.detail ?? "",
        okCount: (old?.okCount ?? 0) + (e.result === "ok" ? 1 : 0),
        failCount: (old?.failCount ?? 0) + (e.result === "fail" ? 1 : 0),
        updatedTs: e.ts,
      });
      return m;
    });
  };

  // SSE connection.
  useEffect(() => {
    setNow(Date.now());
    const es = new EventSource("/api/control/stream");
    es.addEventListener("snapshot", (ev) => {
      setConnected("live");
      try { applySnapshot(JSON.parse((ev as MessageEvent).data)); } catch { /* ignore malformed */ }
    });
    es.addEventListener("event", (ev) => {
      try { applyEvent(JSON.parse((ev as MessageEvent).data)); } catch { /* ignore */ }
    });
    es.onopen = () => setConnected("live");
    es.onerror = () => setConnected((c) => (c === "live" ? "live" : "down")); // SSE auto-reconnects; only show down pre-connect
    return () => es.close();
  }, []);

  // Chain head poll (the live block height for the chain panel).
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const r = await fetch("/api/chain-head", { cache: "no-store" });
        const j = await r.json();
        if (alive && j.live && typeof j.height === "number") setHeight(j.height);
      } catch { /* syncing */ }
    };
    void poll();
    const t = setInterval(poll, 12_000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  // FastNEAR keyed-call meter (the same /api/usage the suite samples) — shows the suite isn't silently burning.
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const r = await fetch("/api/usage", { cache: "no-store" });
        const j = await r.json();
        if (alive && typeof j.calls === "number") setCredits(j.calls);
      } catch { /* gated / unreadable */ }
    };
    void poll();
    const t = setInterval(poll, 6_000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  // A 1s tick for the elapsed clock.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Show only the MOST RECENTLY ACTIVE sessions, capped — a 24-scenario run accumulates dozens of sessions and
  // the left column would overflow the screen (unrecordable). Newest-active first, cap to what fits
  // one FHD screen; older sessions fall off (their results are in the event feed on the right regardless).
  const SESSION_CAP = 15;
  const sessionList = useMemo(
    () => [...sessions.values()].sort((a, b) => (b.updatedTs ?? 0) - (a.updatedTs ?? 0)).slice(0, SESSION_CAP),
    [sessions],
  );
  const totals = useMemo(() => {
    let ok = 0, fail = 0;
    for (const s of sessions.values()) { ok += s.okCount; fail += s.failCount; }
    return { ok, fail };
  }, [sessions]);
  const elapsed = runStartTs && now ? Math.max(0, Math.floor((now - runStartTs) / 1000)) : 0;

  const catColor = scenario ? CATEGORY_COLOR[scenario.category] ?? T.dim : T.dim;

  const [launching, setLaunching] = useState(false);
  const launch = async (all = false, narrated = false) => {
    setLaunching(true);
    // Clear any lingering state (a prior run's outro + its grid/feed) BEFORE kicking off, so every run starts from
    // a clean screen — the client clears immediately and the suite resets the server bus at startup too. (Only wipe
    // the grid/feed when NOT mid-present: present already cleared + the slideshow is up; this covers plain ▶ Run.)
    setOutro(null); setIntro(null);
    if (!presentingRef.current) { setSessions(new Map()); setEvents([]); setScenario(null); setRunStartTs(null); }
    // `all` = the full ▶ Present finale (deterministic THEN live AI negotiations); `narrated` = pace to 's voice.
    try { await fetch("/api/control/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ all, narrated }) }); } catch { /* best-effort */ }
    setTimeout(() => setLaunching(false), 6000); // the intro hold covers the kickoff; re-enable after
  };

  // ── THE PRESENTER — the self-driving slideshow that leads into the run. "▶ Present" walks the SLIDES
  //    deck full-screen, narrating each (slide-<id>.mp3) and auto-advancing when the clip ENDS (or on a timer if
  //  narration is off), then launches the live suite. One continuous narrated production — just records. ──
  const [slideIdx, setSlideIdx] = useState(-1); // -1 = not presenting
  const slideIdxRef = useRef(-1);
  const presentingRef = useRef(false);
  useEffect(() => { slideIdxRef.current = slideIdx; }, [slideIdx]);

  const advanceSlide = () => {
    const next = slideIdxRef.current + 1;
    if (next >= SLIDES.length) { setSlideIdx(-1); presentingRef.current = false; void launch(true, true); return; } // deck done → the FULL run (deterministic + live negotiations), narration-paced
    setSlideIdx(next);
    showSlide(next);
  };
  const showSlide = (i: number) => {
    const slide = SLIDES[i];
    if (!slide) return;
    // Play the slide's narration; advance when it ENDS (primary) — that's what keeps the voice from being cut off.
    // Fallback timer = the clip's MEASURED duration (manifest `secs`) + a safety margin, so even if `onended`
    // never fires (autoplay quirk, a slow clip), we still hold long enough for to finish, then advance.
    const measured = clipsRef.current[`slide-${slide.id}`]?.secs;
    const fallbackMs = measured ? Math.ceil(measured * 1000) + 1400 : Math.max(6000, 2600 + slide.bullets.join(" ").length * 45);
    let advanced = false;
    const go = () => { if (advanced || !presentingRef.current) return; advanced = true; advanceSlide(); };
    if (narrateRef.current) {
      try {
        let a = audioRef.current;
        if (!a) { a = new Audio(); audioRef.current = a; }
        a.pause();
        a.onended = go;
        a.volume = 1.0;
        a.src = `/control/narration/slide-${encodeURIComponent(slide.id)}.mp3`;
        // Safety net: advance by the measured duration even if `onended` is missed (never cut off, but never hang).
        setTimeout(go, fallbackMs);
        void a.play().catch(() => { /* onended won't fire; the fallback timer above covers it */ });
      } catch { setTimeout(go, fallbackMs); }
    } else {
      setTimeout(go, fallbackMs);
    }
  };
  const present = () => {
    if (presentingRef.current) return;
    presentingRef.current = true;
    setOutro(null); setIntro(null);
    // CLEAN SLATE for the recording ("when the recording starts the screen is full with the last
    // logs, not nice"). The server bus only resets when the suite kicks off ~2.5 min later (after the slideshow),
    // so clear the client-side grid + feed NOW, before the slideshow paints, so the whole production starts clean.
    setSessions(new Map()); setEvents([]); setScenario(null); setRunStartTs(null);
    lastCatRef.current = null;
    // Arm narration + the ambient bed for the whole production (the click is the gesture browsers require). Set the
    // REF synchronously too — showSlide(0) runs before the setNarrate effect would flip narrateRef.
    narrateRef.current = true;
    if (!narrate) setNarrate(true);
    try {
      if (!bedRef.current) { const b = new Audio("/control/ambient-bed.wav"); b.loop = true; b.volume = 0.18; bedRef.current = b; }
      void bedRef.current.play().catch(() => {});
    } catch { /* best-effort */ }
    setSlideIdx(0);
    showSlide(0);
  };
  // Stop/abort EVERYTHING: the slideshow (if mid-deck), the running suite (kill the child), and all audio +
  // overlays — so a presenter can bail out of a run to re-record (: "how to stop/pause?").
  const stopPresent = () => {
    presentingRef.current = false;
    setSlideIdx(-1); setIntro(null); setOutro(null);
    try { audioRef.current?.pause(); } catch { /* ok */ }
    try { bedRef.current?.pause(); } catch { /* ok */ }
    try { chimeRef.current?.pause(); } catch { /* ok */ }
    setNarrate(false); narrateRef.current = false;
    void fetch("/api/control/stop", { method: "POST" }).catch(() => { /* best-effort */ });
  };

  return (
    <div style={{ minHeight: "100vh", background: `radial-gradient(1200px 500px at 70% -10%, #12203a 0%, ${T.bg} 55%)`, color: T.text, fontFamily: "system-ui, sans-serif", padding: "18px 24px 24px" }}>
      <style>{KEYFRAMES}</style>

      {/* Full-screen SLIDESHOW (the narrated intro that leads into the run) + START / END cards. The caption is
 the EXACT words speaks (from the manifest) so on-screen text == voice. */}
      {slideIdx >= 0 && SLIDES[slideIdx] ? <SlideCard slide={SLIDES[slideIdx]} idx={slideIdx} total={SLIDES.length} caption={captionFor(`slide-${SLIDES[slideIdx].id}`)} /> : null}
      {intro ? <IntroCard intro={intro} caption={captionFor("intro")} /> : null}
      {outro ? <OutroCard outro={outro} caption={captionFor("outro")} /> : null}

      {/* ── RUN BANNER (top band — never scrolls off; this is what the recording frames). TWO stable rows so the
 controls never wrap into the title (layout fix): Row 1 = identity + controls + telemetry;
          Row 2 = the now-running scenario as a prominent full-width band. ── */}
      <div style={{
        background: "linear-gradient(180deg, #16203250, #131a2890)", border: `1px solid ${T.border}`,
        borderRadius: 14, padding: "10px 20px", marginBottom: 12, boxShadow: "0 1px 0 #ffffff08 inset",
      }}>
        {/* Row 1 — identity (left) · controls + telemetry (right). No-wrap so they never collide. */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 20 }}>
          {/* Identity — the VRX logo mark sits in THIS bar (the /control route suppresses the generic Nav, so the
              brand lives here; one unified top bar, no stacked second header). */}
          <div style={{ display: "flex", alignItems: "center", gap: 14, flexShrink: 0 }}>
            <VrxLogoMark size={46} />
            <div>
              <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 0.4, color: T.accent }}>
                VRX <span style={{ color: T.text }}>— Proof of Flows</span>
              </div>
              <div style={{ fontSize: 13, color: T.dim, marginTop: 3 }}>our test bench · every action rides the real front-end routes <span style={{ color: T.faint }}>(not a user-facing feature)</span></div>
            </div>
          </div>
          {/* Right cluster — two clearly-spaced sub-groups (buttons · telemetry) so nothing crams together. */}
          <div style={{ display: "flex", alignItems: "center", gap: 26, flexShrink: 0 }}>
            {/* Controls group. */}
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {/* ▶ Present — the whole narrated production: slideshow → live suite. Turns into ■ Stop while running. */}
              <button
                onClick={(slideIdx >= 0 || launching) ? stopPresent : present}
                title="Play the full narrated presentation: slideshow → live suite (records itself). Click again to stop."
                style={{
                  fontSize: 13, fontWeight: 800, letterSpacing: 0.3, color: (slideIdx >= 0 || launching) ? "#fff" : "#07131f",
                  background: (slideIdx >= 0 || launching) ? `linear-gradient(180deg, ${T.danger}, #b23b3b)` : `linear-gradient(180deg, #d9a84a, #c8922f)`,
                  border: `1px solid ${(slideIdx >= 0 || launching) ? T.danger : "#d9a84a"}`, borderRadius: 999, padding: "9px 16px",
                  cursor: "pointer", transition: "all .2s", whiteSpace: "nowrap", boxShadow: (slideIdx >= 0 || launching) ? "none" : "0 0 16px #d9a84a55",
                }}
              >
                {(slideIdx >= 0 || launching) ? "■ Stop" : "▶ Present"}
              </button>
              <button
                onClick={() => setNarrate((v) => !v)}
                title={narrate ? "Narration ON — the assistant speaks each scenario (click to mute)" : "Narration OFF — click for narration per scenario"}
                style={{
                  fontSize: 13, fontWeight: 700, color: narrate ? "#07131f" : T.dim,
                  background: narrate ? `linear-gradient(180deg, ${T.accent}, #4a7fd0)` : T.panel2,
                  border: `1px solid ${narrate ? T.accent : T.border}`, borderRadius: 999, padding: "9px 14px",
                  cursor: "pointer", transition: "all .2s", whiteSpace: "nowrap",
                }}
              >
                {narrate ? "🔊 Narration" : "🔈 Narrate"}
              </button>
              <button
                onClick={() => launch(false)}
                disabled={launching}
                style={{
                  fontSize: 13, fontWeight: 700, letterSpacing: 0.4, color: launching ? T.faint : "#07131f",
                  background: launching ? T.panel2 : `linear-gradient(180deg, ${T.vetted}, #2bb588)`,
                  border: `1px solid ${launching ? T.border : T.vetted}`, borderRadius: 999, padding: "9px 18px",
                  cursor: launching ? "default" : "pointer", boxShadow: launching ? "none" : `0 0 16px ${T.vetted}55`,
                  transition: "all .2s", whiteSpace: "nowrap",
                }}
                title="Run just the suite (no slideshow)"
              >
                {launching ? "▶ running…" : "▶ Run suite"}
              </button>
            </div>
            <div style={{ width: 1, height: 36, background: T.border }} />
            {/* Telemetry group — wider inter-stat gap so the labels/values breathe. */}
            <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
              <Stat label="status" value={connected === "live" ? "● live" : connected === "down" ? "○ down" : "· connecting"} color={connected === "live" ? T.vetted : T.dim} glow={connected === "live"} mono />
              <Stat label="block" value={height ? height.toLocaleString("en-US") : "—"} color={T.closed} mono minW={96} />
              <Stat label="credits" value={credits != null ? credits.toLocaleString("en-US") : "—"} sub="keyed" color={T.hold} mono />
              <Stat label="elapsed" value={`${elapsed}s`} color={T.text} mono />
              <Stat label="steps" value={`${totals.ok} ✓${totals.fail ? ` / ${totals.fail} ✗` : ""}`} color={totals.fail ? T.danger : T.vetted} mono />
            </div>
          </div>
        </div>

        {/* Row 2 — the now-running scenario. Line 1 = the meta chips; line 2 = the EXACT words is speaking
 (caption == voice), so a viewer reads precisely what they hear. */}
        <div style={{ marginTop: 10, paddingTop: 10, borderTop: `1px solid ${T.border}`, minWidth: 0 }}>
          {scenario ? (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: 0.8, textTransform: "uppercase", color: catColor, background: catColor + "1a", border: `1px solid ${catColor}55`, borderRadius: 999, padding: "3px 10px", flexShrink: 0 }}>
                  {scenario.category}
                </span>
                <div style={{ fontSize: 15, fontWeight: 600, color: T.text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>{scenario.title}</div>
                <div style={{ fontSize: 12.5, color: T.faint, fontFamily: T.mono, flexShrink: 0, marginLeft: "auto" }}>
                  {scenario.id} · rpc:{scenario.rpc} {scenario.rpc === "keyed" ? "⚡" : "·free"}
                </div>
              </div>
              {captionFor(scenario.id) ? (
                <div style={{ fontSize: 17, color: T.text, lineHeight: 1.5, marginTop: 8 }}>{captionFor(scenario.id)}</div>
              ) : null}
            </>
          ) : (
            <div style={{ fontSize: 14, color: T.dim }}>Waiting for a scenario… press <span style={{ color: "#d9a84a", fontWeight: 700 }}>▶ Present</span> for the full narrated run, or <span style={{ color: T.vetted, fontWeight: 700 }}>▶ Run suite</span>.</div>
          )}
        </div>
      </div>

      {/* ── two columns: sessions (left, fills the rest) · a DRAG HANDLE · event feed (right, width sets) ── */}
      <div style={{ display: "grid", gridTemplateColumns: `minmax(0, 1fr) 14px ${rightW}px`, alignItems: "start" }}>
        {/* LEFT: session grid */}
        <div style={{ paddingRight: 4 }}>
          <SectionTitle>Sessions <span style={{ color: T.faint, fontWeight: 500 }}>({sessions.size > SESSION_CAP ? `${sessionList.length} of ${sessions.size}` : sessionList.length})</span></SectionTitle>
          {sessionList.length === 0 ? (
            <Empty>No active sessions. Run a scenario: <code style={{ color: T.accent }}>node scripts/control-center/suite.mjs</code></Empty>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(198px, 1fr))", gap: 12 }}>
              {sessionList.map((s) => (
                <SessionCard key={s.sessionId} s={s} stale={now > 0 && now - s.updatedTs > 8000} fresh={now > 0 && now - s.updatedTs < 1200} />
              ))}
            </div>
          )}
        </div>

        {/* DRAG HANDLE — sets the split; drag left to widen the feed, right to shrink it. */}
        <div
          onMouseDown={onDragStart}
          title="Drag to resize the event feed"
          style={{
            alignSelf: "stretch", cursor: "col-resize", display: "flex", alignItems: "center", justifyContent: "center",
            marginTop: 30, // line up past the section titles
          }}
        >
          <div style={{ width: 4, height: 54, borderRadius: 999, background: T.border, transition: "background .2s" }}
            onMouseEnter={(e) => (e.currentTarget.style.background = T.accent)}
            onMouseLeave={(e) => (e.currentTarget.style.background = T.border)}
          />
        </div>

        {/* RIGHT: event feed */}
        <div>
          <SectionTitle>Event feed <span style={{ color: T.faint, fontWeight: 500 }}>(newest first)</span></SectionTitle>
          <div style={{ background: T.panel, border: `1px solid ${T.border}`, borderRadius: 12, overflow: "hidden", height: "calc(100vh - 230px)", minHeight: 320, overflowY: "auto" }}>
            {events.length === 0 ? (
              <Empty>Waiting for events…</Empty>
            ) : (
              events.map((e) => <EventRow key={e.seq} e={e} isNewest={e.seq === topSeq} />)
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function parseJson<T>(s?: string): T | null {
  try { return s ? (JSON.parse(s) as T) : null; } catch { return null; }
}

function parseScenario(e: ControlEvent): Scenario | null {
  try {
    const d = JSON.parse(e.detail ?? "{}");
    if (d && d.id) return { id: d.id, title: d.title ?? d.id, category: d.category ?? "—", rpc: d.rpc ?? "free" };
  } catch { /* fall through */ }
  return e.target ? { id: e.target, title: e.target, category: "—", rpc: "free" } : null;
}

function Stat({ label, value, sub, color, mono, glow, minW }: { label: string; value: string; sub?: string; color: string; mono?: boolean; glow?: boolean; minW?: number }) {
  return (
    <div style={{ textAlign: "right", minWidth: minW, flexShrink: 0 }}>
      <div style={{ fontSize: 11, color: T.faint, textTransform: "uppercase", letterSpacing: 0.7 }}>{label}</div>
      {/* tabular-nums so a ticking number keeps a constant width (no jitter / no reflow of the neighbours). */}
      <div style={{ fontSize: 19, fontWeight: 700, color, fontFamily: mono ? T.mono : undefined, fontVariantNumeric: "tabular-nums", textShadow: glow ? `0 0 10px ${color}99` : undefined, whiteSpace: "nowrap" }}>{value}</div>
      {sub ? <div style={{ fontSize: 10.5, color: T.faint, letterSpacing: 0.3 }}>{sub}</div> : null}
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 12, fontWeight: 700, color: T.dim, textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 10 }}>{children}</div>;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div style={{ padding: 20, color: T.faint, fontSize: 13, lineHeight: 1.6 }}>{children}</div>;
}

function SessionCard({ s, stale, fresh }: { s: SessionState; stale: boolean; fresh: boolean }) {
  const rc = ROLE_COLOR[s.role] ?? T.dim;
  return (
    <div style={{
      background: `linear-gradient(180deg, ${rc}0d, ${T.panel})`,
      border: `1px solid ${stale ? T.borderSoft : rc + "55"}`,
      borderRadius: 12, padding: 14, opacity: stale ? 0.55 : 1, transition: "opacity .4s, border-color .4s",
      animation: fresh ? "vrxCardPulse .9s ease-out" : undefined,
    }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: rc, textTransform: "uppercase", letterSpacing: 0.6, background: rc + "1a", border: `1px solid ${rc}44`, borderRadius: 999, padding: "2px 9px" }}>{s.role}</span>
        <span style={{ fontSize: 12, color: T.faint, fontFamily: T.mono }}>{s.sessionId}</span>
      </div>
      <div style={{ fontSize: 13, color: T.dim, fontFamily: T.mono, marginBottom: 10, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.account}</div>
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
        <span style={{ fontSize: 11, color: T.faint, textTransform: "uppercase", letterSpacing: 0.5 }}>phase</span>
        <span style={{ fontSize: 13, fontWeight: 600, color: T.text, background: T.bg2, borderRadius: 6, padding: "1px 8px", border: `1px solid ${T.borderSoft}` }}>{s.phase}</span>
      </div>
      <div style={{ fontSize: 14, color: T.text, fontWeight: 600 }}>{s.lastAction}</div>
      {s.lastDetail ? <div style={{ fontSize: 13, color: T.dim, marginTop: 2, lineHeight: 1.45 }}>{s.lastDetail}</div> : null}
      <div style={{ display: "flex", gap: 10, marginTop: 10, fontSize: 12, fontFamily: T.mono }}>
        <span style={{ color: T.vetted }}>{s.okCount} ✓</span>
        {s.failCount > 0 ? <span style={{ color: T.danger }}>{s.failCount} ✗</span> : null}
      </div>
    </div>
  );
}

function EventRow({ e, isNewest }: { e: ControlEvent; isNewest: boolean }) {
  const rc = ROLE_COLOR[e.role] ?? T.dim;
  const confirm = isConfirm(e);
  return (
    <div style={{
      display: "flex", alignItems: "baseline", gap: 10, padding: "7px 14px",
      borderBottom: `1px solid ${T.borderSoft}`, fontSize: 12.5, lineHeight: 1.5,
      animation: isNewest ? (confirm ? "vrxConfirmFlash 1.1s ease-out" : "vrxRowIn .5s ease-out") : undefined,
    }}>
      <span style={{ color: T.faint, fontFamily: T.mono, fontSize: 11 }}>{clock(e.ts)}</span>
      <span style={{ color: rc, fontFamily: T.mono, fontWeight: 600, minWidth: 78 }}>{e.sessionId}</span>
      <span style={{ color: resultColor(e.result), fontWeight: 600 }}>
        {e.result === "ok" ? "✓ " : e.result === "fail" ? "✗ " : ""}{e.action}
      </span>
      {e.target ? <span style={{ color: T.text, fontFamily: T.mono }}>{e.target}</span> : null}
      {e.detail ? <span style={{ color: e.result === "fail" ? T.danger : T.dim }}>— {e.detail}</span> : null}
    </div>
  );
}

const OVERLAY: React.CSSProperties = {
  position: "fixed", inset: 0, zIndex: 50, display: "flex", flexDirection: "column",
  alignItems: "center", justifyContent: "center", textAlign: "center",
  background: `radial-gradient(900px 500px at 50% 35%, #15243f 0%, ${T.bg} 60%, #05080f 100%)`,
  animation: "vrxOverlayIn .5s ease-out",
};

// A full-screen slide in the narrated intro deck — title + the EXACT caption of what is speaking (so the
// viewer reads precisely what they hear; no see/hear mismatch). Falls back to the slide's bullets
// only if the manifest caption hasn't loaded.
function SlideCard({ slide, idx, total, caption }: { slide: { id: string; title: string; subtitle?: string; bullets: string[] }; idx: number; total: number; caption: string | null }) {
  return (
    <div style={{ ...OVERLAY, animation: "vrxOverlayIn .45s ease-out" }}>
      <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: 3, color: T.accent, textTransform: "uppercase", marginBottom: 20 }}>● VRX · how we prove it</div>
      <div style={{ fontSize: 50, fontWeight: 800, color: T.text, letterSpacing: 0.3, lineHeight: 1.08, maxWidth: 1000, padding: "0 24px" }}>{slide.title}</div>
      {slide.subtitle ? <div style={{ fontSize: 20, color: T.vetted, marginTop: 12, fontWeight: 600 }}>{slide.subtitle}</div> : null}
      {caption ? (
        // The spoken words, verbatim — the caption IS the script.
        <div style={{ marginTop: 34, maxWidth: 900, fontSize: 25, color: T.text, lineHeight: 1.55, padding: "0 28px", letterSpacing: 0.1 }}>{caption}</div>
      ) : (
        <div style={{ marginTop: 34, maxWidth: 820, textAlign: "left", display: "flex", flexDirection: "column", gap: 16, padding: "0 24px" }}>
          {slide.bullets.map((b, i) => (
            <div key={i} style={{ fontSize: 21, color: T.dim, lineHeight: 1.45, display: "flex", gap: 14 }}>
              <span style={{ color: T.accent, flexShrink: 0 }}>—</span><span>{b}</span>
            </div>
          ))}
        </div>
      )}
      {/* progress dots */}
      <div style={{ display: "flex", gap: 8, marginTop: 44 }}>
        {Array.from({ length: total }).map((_, i) => (
          <span key={i} style={{ width: i === idx ? 26 : 8, height: 8, borderRadius: 999, background: i === idx ? T.accent : T.border, transition: "all .3s" }} />
        ))}
      </div>
    </div>
  );
}

function IntroCard({ intro, caption }: { intro: Intro; caption: string | null }) {
  return (
    <div style={OVERLAY}>
      <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: 3, color: T.accent, textTransform: "uppercase", marginBottom: 18 }}>● VRX · on-chain reservation primitive</div>
      <div style={{ fontSize: 44, fontWeight: 800, color: T.text, letterSpacing: 0.5, lineHeight: 1.1, maxWidth: 900, padding: "0 24px" }}>{intro.title}</div>
      {caption ? (
        // The exact words speaks on the start card (verbatim == voice).
        <div style={{ fontSize: 21, color: T.text, marginTop: 24, maxWidth: 860, lineHeight: 1.6, padding: "0 28px" }}>{caption}</div>
      ) : (
        <div style={{ fontSize: 17, color: T.dim, marginTop: 20, maxWidth: 680, lineHeight: 1.5, padding: "0 24px" }}>
          {intro.count} real end-to-end flows — buyer · developer · agent · escrow · money-safety · adversarial —
          each driven live through the <span style={{ color: T.vetted }}>real front-end routes</span>, asserted, and shown here as it happens.
        </div>
      )}
      <div style={{ marginTop: 30, fontSize: 13, color: T.faint, fontFamily: T.mono }}>starting…</div>
    </div>
  );
}

function OutroCard({ outro, caption }: { outro: Outro; caption: string | null }) {
  const green = outro.passed === outro.total;
  const c = green ? T.vetted : T.danger;
  return (
    <div style={OVERLAY}>
      <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: 2.5, color: c, textTransform: "uppercase", marginBottom: 22, textShadow: `0 0 18px ${c}77` }}>
        {green ? "✓ all green" : "✗ regressions found"}
      </div>
      <div style={{ fontSize: 68, fontWeight: 800, color: c, fontFamily: T.mono, textShadow: `0 0 26px ${c}55` }}>
        {outro.passed}/{outro.total}
      </div>
      <div style={{ fontSize: 17, color: T.dim, marginTop: 8 }}>scenarios passed</div>
      <div style={{ display: "flex", gap: 34, marginTop: 30, fontFamily: T.mono }}>
        {outro.ms != null ? <OutroStat label="total time" value={`${(outro.ms / 1000).toFixed(1)}s`} /> : null}
        {outro.keyed != null ? <OutroStat label="keyed RPC" value={`${outro.keyed} call${outro.keyed === 1 ? "" : "s"}`} /> : null}
        <OutroStat label="chain" value="live · testnet" color={T.closed} />
      </div>
      {caption ? (
        // The exact words speaks over the closing card (verbatim == voice).
        <div style={{ marginTop: 28, fontSize: 19, color: T.text, maxWidth: 840, lineHeight: 1.6, padding: "0 28px" }}>{caption}</div>
      ) : (
        <div style={{ marginTop: 34, fontSize: 13, color: T.faint }}>every action rode the real routes · no mock, no shortcut</div>
      )}
      {/* Credit line. */}
      <div style={{ marginTop: 26, paddingTop: 20, borderTop: `1px solid ${T.border}`, display: "flex", gap: 30, alignItems: "center", fontSize: 13.5, color: T.dim }}>
        <span>built for <span style={{ color: T.text, fontWeight: 700 }}>VRX</span></span>
      </div>
    </div>
  );
}

function OutroStat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div style={{ textAlign: "center" }}>
      <div style={{ fontSize: 10, color: T.faint, textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 700, color: color ?? T.text }}>{value}</div>
    </div>
  );
}

// Presenter FX — the ONLY things that glow are on-chain truths (theme brief §3). A new row fades in; a landed
// on-chain confirm gets a one-shot green wash; a just-updated session card gives a soft border pulse.
const KEYFRAMES = `
@keyframes vrxRowIn { from { background: ${T.accent}18; transform: translateX(-2px); } to { background: transparent; transform: none; } }
@keyframes vrxConfirmFlash { 0% { background: ${T.vetted}33; box-shadow: inset 2px 0 0 ${T.vetted}; } 60% { background: ${T.vetted}18; } 100% { background: transparent; box-shadow: inset 2px 0 0 transparent; } }
@keyframes vrxCardPulse { 0% { box-shadow: 0 0 0 0 ${T.accent}44; } 100% { box-shadow: 0 0 0 10px transparent; } }
@keyframes vrxOverlayIn { from { opacity: 0; transform: scale(.985); } to { opacity: 1; transform: none; } }
`;

// VRX Control Center — the in-memory event bus (Slice 1). A tiny process-local pub/sub + ring
// buffer that the orchestrator writes to (via POST /api/control/event) and the dashboard reads from
// (via the SSE stream GET /api/control/stream). Zero infra by design — this is a DEBUG/observability
// surface, demo-gated, never a real-build endpoint (the design docs §3, §7).
//
// Why a module singleton: both routes import THIS module, so in a single Next server process they share
// one bus. (HMR can re-evaluate the module; we stash the instance on globalThis so a dev-reload keeps the
// same buffer + subscribers — otherwise the SSE route and the event route would drift onto two buses.)

export type ControlEvent = {
  seq: number; // monotonic per-process; lets a late SSE client resume / dedupe
  sessionId: string; // which scripted/agent session emitted this
  role: string; // buyer | agent | agency | developer | operator
  account: string; // the demo account driving
  action: string; // e.g. "reserve", "pay_deposit", "browse"
  target?: string; // e.g. "unit-204", a building, a conversationId
  result: "ok" | "fail" | "info"; // step outcome class (drives the colour)
  detail?: string; // human one-liner: "held ✓", "RACE LOST → suggested unit-207"
  phase?: string; // current screen/phase the session is on (browse/desk/reserve/pay/tray)
  ts: number; // emit time (ms)
};

// A session's live snapshot (the dashboard's per-card state), folded from its event stream.
export type SessionState = {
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

type Subscriber = (e: ControlEvent) => void;

type Bus = {
  seq: number;
  buffer: ControlEvent[]; // ring buffer (last N)
  sessions: Map<string, SessionState>;
  subs: Set<Subscriber>;
  runStartTs: number | null; // set on the first event of a run; the dashboard shows elapsed
};

const RING = 500; // keep the last 500 events in memory — plenty for a watch session, bounded for RAM

function freshBus(): Bus {
  return { seq: 0, buffer: [], sessions: new Map(), subs: new Set(), runStartTs: null };
}

// HMR-safe singleton: survive a dev module re-eval so both routes share one bus.
const g = globalThis as unknown as { __vrxControlBus?: Bus };
function bus(): Bus {
  if (!g.__vrxControlBus) g.__vrxControlBus = freshBus();
  return g.__vrxControlBus;
}

/** Publish an event. Assigns the monotonic seq + timestamp, folds the per-session snapshot, rings the
 *  buffer, and fans out to every live SSE subscriber. Returns the stamped event. */
export function publish(e: Omit<ControlEvent, "seq" | "ts"> & { ts?: number }): ControlEvent {
  const b = bus();
  const stamped: ControlEvent = { ...e, seq: ++b.seq, ts: e.ts ?? Date.now() };
  if (b.runStartTs == null) b.runStartTs = stamped.ts;

  b.buffer.push(stamped);
  if (b.buffer.length > RING) b.buffer.shift();

  // Fold the session snapshot.
  const prev = b.sessions.get(stamped.sessionId);
  const next: SessionState = {
    sessionId: stamped.sessionId,
    role: stamped.role,
    account: stamped.account,
    phase: stamped.phase ?? prev?.phase ?? "—",
    lastAction: stamped.action,
    lastDetail: stamped.detail ?? "",
    okCount: (prev?.okCount ?? 0) + (stamped.result === "ok" ? 1 : 0),
    failCount: (prev?.failCount ?? 0) + (stamped.result === "fail" ? 1 : 0),
    updatedTs: stamped.ts,
  };
  b.sessions.set(stamped.sessionId, next);

  for (const s of b.subs) {
    try { s(stamped); } catch { /* a dead subscriber must not break publish */ }
  }
  return stamped;
}

/** Subscribe to the live stream. Returns an unsubscribe fn. The caller (the SSE route) gets every event
 *  published AFTER it subscribes; it should replay the snapshot (below) first for a cold client. */
export function subscribe(fn: Subscriber): () => void {
  const b = bus();
  b.subs.add(fn);
  return () => { b.subs.delete(fn); };
}

/** The current full snapshot — buffered events + folded session states — for a freshly-connected client. */
export function snapshot(): { events: ControlEvent[]; sessions: SessionState[]; runStartTs: number | null; seq: number } {
  const b = bus();
  return {
    events: [...b.buffer],
    sessions: [...b.sessions.values()],
    runStartTs: b.runStartTs,
    seq: b.seq,
  };
}

/** Reset the bus — clears sessions + buffer so a fresh run starts clean. (Called by the orchestrator at
 *  the start of a run, exposed via POST /api/control/event { reset:true }.) Subscribers stay attached. */
export function reset(): void {
  const b = bus();
  b.buffer = [];
  b.sessions.clear();
  b.runStartTs = null;
  // deliberately keep b.seq monotonic across resets so an SSE client never sees seq go backwards
  const marker: ControlEvent = {
    seq: ++b.seq, sessionId: "control", role: "system", account: "—",
    action: "reset", result: "info", detail: "run reset", ts: Date.now(),
  };
  b.buffer.push(marker);
  b.sessions.clear();
  for (const s of b.subs) { try { s(marker); } catch { /* ignore */ } }
}

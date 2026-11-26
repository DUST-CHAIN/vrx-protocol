// POST /api/control/event — the Control Center ingest (Slice 1). The orchestrator
// (portal/scripts/control-center/) POSTs one event per scripted step here; it lands in the in-memory
// event bus and fans out to every connected dashboard over SSE (/api/control/stream).
//
// DEMO-GATED (the design docs §7): this is a debug/observability surface. On a real build
// (no NEXT_PUBLIC_VRX_DEMO) it 404s — it must never be a writable endpoint on a serving deploy. The bus
// is process-local in-memory, so there is nothing to persist and nothing to leak off-box.

import { NextResponse } from "next/server";
import { demoRoleUxArmed } from "@/lib/dev-signer-fence";
import { publish, reset, type ControlEvent } from "@/lib/control-center/event-bus";

export const dynamic = "force-dynamic";

function gated() {
  // 404 (not 403) when off: a disabled debug surface should look absent, not merely forbidden.
  return !demoRoleUxArmed();
}

export async function POST(req: Request) {
  if (gated()) return NextResponse.json({ error: "not_found" }, { status: 404 });

  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "bad_json" }, { status: 400 }); }
  const b = (body ?? {}) as Record<string, unknown>;

  if (b.reset === true) { reset(); return NextResponse.json({ ok: true, reset: true }); }

  // Minimal validation — this is a trusted local orchestrator, but keep the shape honest so a bad event
  // can't corrupt the bus fold.
  const role = String(b.role ?? "");
  const sessionId = String(b.sessionId ?? "");
  const action = String(b.action ?? "");
  if (!sessionId || !role || !action) {
    return NextResponse.json({ error: "missing sessionId/role/action" }, { status: 400 });
  }
  const result = (["ok", "fail", "info"].includes(String(b.result)) ? b.result : "info") as ControlEvent["result"];

  const e = publish({
    sessionId,
    role,
    account: String(b.account ?? "—"),
    action,
    target: b.target != null ? String(b.target) : undefined,
    result,
    detail: b.detail != null ? String(b.detail) : undefined,
    phase: b.phase != null ? String(b.phase) : undefined,
  });

  return NextResponse.json({ ok: true, seq: e.seq });
}

// GET/POST /api/root/ai-desk-config — the VRX-root control panel for the AI Sales Director. GET returns
// the live AiDeskConfig; POST applies a partial update (the panel sends only changed fields). Operator-gated
// with the SAME fail-closed x-vrx-operator convention as /api/root/overview (an unset secret DENIES, with an
// explicit VRX_DEMO_OPEN=1 local escape) — fix: this route previously FAILED OPEN (`if (!secret) return
// true`), out of step with every other root/* route, so a misconfigured deploy (secret unset) would leave the
// AI's governance panel world-open. It governs the AI's authority (per-action toggles, concession bound, the
// PII-scrub switch, the master `enabled`), so an unset secret must DENY, not open.
//
// This is the ONE place the AI's authority is governed: the per-action toggles (reveal/concede/call-off/block),
// the concession bound, the PII-scrub switch, and the master `enabled` all live in the config store this writes.
// PRIVACY: config booleans/numbers only, no PII.

import { NextResponse } from "next/server";
import { getAiDeskConfig, updateAiDeskConfig } from "@/lib/ai-desk/config";
import type { AiDeskConfig } from "@/lib/ai-desk/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authed(req: Request): boolean {
  const secret = process.env.VRX_OPERATOR_SECRET;
  if (!secret) return process.env.VRX_DEMO_OPEN === "1"; // fail CLOSED (was `return true`), match overview
  return req.headers.get("x-vrx-operator") === secret;
}

export async function GET(req: Request) {
  if (!authed(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await getAiDeskConfig());
}

export async function POST(req: Request) {
  if (!authed(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let patch: Partial<AiDeskConfig>;
  try {
    patch = (await req.json()) as Partial<AiDeskConfig>;
  } catch {
    return NextResponse.json({ error: "bad_json" }, { status: 400 });
  }
  return NextResponse.json(await updateAiDeskConfig(patch));
}

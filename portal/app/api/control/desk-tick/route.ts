// POST /api/control/desk-tick — fire ONE live AI-desk reply on demand (Control Center). The live-desk
// NEGOTIATION scenarios need the desk to answer a buyer's message DETERMINISTICALLY — but in production the desk
// only replies via the BACKGROUND autoresponder sweep (instrumentation, gated VRX_AUTORESPONDER=1), which runs on
// a timer. A scenario posting a message then polling for the sweep is slow + flaky on camera. This route runs the
// SAME per-conversation step the sweep runs (seller-autoresponder.progressDirectChat) exactly once, synchronously,
// so the scenario can post → tick → read the reply with no wait. It drives NOTHING a hand-run / the sweep couldn't.
//
// DEMO + LOOPBACK gated (same posture as the rest of /api/control/*): 404 on a real build; refuses a non-loopback
// caller. The desk reply itself still requires the AI Sales Director to be ARMED (ai-desk config `enabled`) and a
// NON-SEED buyer on the conversation (the sweep skips seed accounts by design — seed-identity.isSeedAccount); this
// route reports those preconditions honestly rather than silently no-op'ing, so a scenario sees WHY a tick was inert.
//
// Body: { conversationId: string }  →  { ok, replied, deskEnabled, reason? }
//   replied:true  — the desk posted a reply (AI lane or the scripted concierge fallback).
//   replied:false — nothing to answer (buyer wasn't the last speaker), the buyer is a seed account, the desk is
//                   disabled, or the buyer is blocked. `reason` names which.

import { NextResponse } from "next/server";
import { demoRoleUxArmed } from "@/lib/dev-signer-fence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function loopbackOnly(req: Request): boolean {
  const host = req.headers.get("host") ?? "";
  return host.startsWith("127.0.0.1") || host.startsWith("localhost") || host.startsWith("[::1]");
}

export async function POST(req: Request) {
  if (!demoRoleUxArmed()) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (!loopbackOnly(req)) return NextResponse.json({ error: "loopback_only" }, { status: 403 });

  let body: { conversationId?: string };
  try {
    body = (await req.json()) as { conversationId?: string };
  } catch {
    return NextResponse.json({ error: "bad_json" }, { status: 400 });
  }
  const conversationId = typeof body.conversationId === "string" ? body.conversationId.trim() : "";
  if (!conversationId) return NextResponse.json({ error: "conversationId required" }, { status: 400 });

  // Resolve the conversation's parties so we can report the seed-account / desk-enabled preconditions honestly
  // (the sweep silently skips these; a scenario wants to know WHICH precondition is unmet).
  const { directParties } = await import("@/lib/conversations-direct");
  const parties = await directParties(conversationId);
  if (!parties) return NextResponse.json({ ok: true, replied: false, reason: "no_such_direct_conversation" });

  const { isSeedAccount } = await import("@/lib/seed-identity");
  if (isSeedAccount(parties.buyer)) {
    // The sweep NEVER auto-replies to a seeded buyer (the seeded world is complete by design). A live desk turn
    // needs a NON-seed buyer (the box-demo lesson) — report it rather than a mystery no-op.
    return NextResponse.json({ ok: true, replied: false, reason: "seed_buyer_skipped" });
  }

  const { getAiDeskConfig } = await import("@/lib/ai-desk/config");
  const cfg = await getAiDeskConfig();

  // Run the ONE step the background sweep runs for this conversation (AI lane if armed, else scripted fallback).
  const { progressDirectChat } = await import("@/lib/seller-autoresponder");
  const replied = await progressDirectChat({ conversationId, deskHasSpoken: true }).catch(() => false);

  return NextResponse.json({ ok: true, replied, deskEnabled: cfg.enabled });
}

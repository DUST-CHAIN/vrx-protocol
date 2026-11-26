// GET /api/control/stream — the Control Center live feed (Slice 1). Server-Sent Events: the
// dashboard opens one EventSource here and receives (1) a `snapshot` frame on connect (buffered events +
// folded per-session state, so a cold tab is immediately populated), then (2) one `event` frame per step
// as the orchestrator publishes. A periodic `:keepalive` comment stops idle proxies dropping the stream.
//
// DEMO-GATED (§7): 404 on a real build. In-memory bus, loopback debug surface — read-only, no writes here.

import { demoRoleUxArmed } from "@/lib/dev-signer-fence";
import { subscribe, snapshot } from "@/lib/control-center/event-bus";

export const dynamic = "force-dynamic";
export const runtime = "nodejs"; // the bus is a Node module singleton; keep this off the edge runtime

export async function GET() {
  if (!demoRoleUxArmed()) return new Response("not found", { status: 404 });

  const encoder = new TextEncoder();
  let unsub: (() => void) | null = null;
  let keepalive: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream({
    start(controller) {
      const send = (type: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      // 1. Replay the current state so a freshly-opened dashboard is populated immediately.
      send("snapshot", snapshot());

      // 2. Live fan-out.
      unsub = subscribe((e) => {
        try { send("event", e); } catch { /* controller closed mid-send; cleanup runs on cancel */ }
      });

      // 3. Keepalive comment every 20s (SSE comment lines start with ':').
      keepalive = setInterval(() => {
        try { controller.enqueue(encoder.encode(`: keepalive ${Date.now()}\n\n`)); } catch { /* closed */ }
      }, 20000);
    },
    cancel() {
      if (unsub) unsub();
      if (keepalive) clearInterval(keepalive);
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no", // disable proxy buffering so events flush immediately
    },
  });
}

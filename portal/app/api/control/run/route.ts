// POST /api/control/run — kick off the Control Center scenario suite from the dashboard (Slice 1).
// The /control "▶ Run suite" button posts here so a presenter can start the whole run IN-FRAME (no alt-tab to
// a terminal). It spawns `node scripts/control-center/suite.mjs` as a detached child that drives the local
// portal and emits to the live SSE bus — exactly what a human running the suite by hand would do.
//
// DEMO + LOOPBACK gated (same posture as the rest of /api/control/*): 404 on a real build; refuses a non-
// loopback caller. It never drives anything a hand-run couldn't; the child inherits this process's env (so the
// demo flag + VRX_DRIVE_BASE already point at this server). Best-effort — a failed spawn returns 500, never hangs.

import { NextResponse } from "next/server";
import { spawn } from "node:child_process";
import path from "node:path";
import { demoRoleUxArmed } from "@/lib/dev-signer-fence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A single in-flight guard so a double-click can't launch two overlapping suites (they'd scramble shared holds).
const g = globalThis as unknown as { __vrxSuiteRunning?: boolean; __vrxSuitePid?: number };

function loopbackOnly(req: Request): boolean {
  // The dashboard is same-origin on the local server; reject anything with a forwarded/remote origin host.
  const host = req.headers.get("host") ?? "";
  return host.startsWith("127.0.0.1") || host.startsWith("localhost") || host.startsWith("[::1]");
}

export async function POST(req: Request) {
  if (!demoRoleUxArmed()) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (!loopbackOnly(req)) return NextResponse.json({ error: "loopback_only" }, { status: 403 });
  if (g.__vrxSuiteRunning) return NextResponse.json({ ok: true, already: true }, { status: 202 });

  // `{ all: true }` → the ▶ Present recording: deterministic scenarios then the live AI negotiations, one pass.
  // `{ narrated: true }` → pace each scenario to its narration length (so 's voice is never cut off). ▶ Present
  // sends both; a plain ▶ Run suite sends neither (fast).
  let all = false, narrated = false;
  try { const b = await req.json(); all = b?.all === true; narrated = b?.narrated === true; } catch { /* no body = default fast deterministic run */ }

  const cwd = process.cwd(); // the portal dir in dev
  const script = path.join(cwd, "scripts", "control-center", "suite.mjs");
  const scriptArgs = ["--no-warnings", script, ...(all ? ["--all"] : []), ...(narrated ? ["--narrated"] : [])];

  try {
    const child = spawn(process.execPath, scriptArgs, {
      cwd,
      env: { ...process.env, VRX_DRIVE_BASE: process.env.VRX_DRIVE_BASE || "http://127.0.0.1:3011" },
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => { g.__vrxSuiteRunning = false; g.__vrxSuitePid = undefined; });
    child.on("exit", () => { g.__vrxSuiteRunning = false; g.__vrxSuitePid = undefined; });
    child.unref();
    g.__vrxSuiteRunning = true;
    g.__vrxSuitePid = child.pid; // so /api/control/stop can kill it mid-run
    return NextResponse.json({ ok: true, pid: child.pid });
  } catch (e) {
    g.__vrxSuiteRunning = false;
    return NextResponse.json({ error: "spawn_failed", detail: String((e as Error)?.message ?? e) }, { status: 500 });
  }
}

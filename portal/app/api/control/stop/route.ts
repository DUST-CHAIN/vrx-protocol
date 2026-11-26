// POST /api/control/stop — stop a running Control Center suite (: "how to stop/pause?"). The suite
// runs as a detached child (see /api/control/run); this kills it so a presenter can abort a run mid-way (e.g. to
// re-record). Demo + loopback gated like the rest of /api/control/*. Best-effort: if nothing is running, it's a
// no-op success. The page separately silences its own audio + clears overlays.

import { NextResponse } from "next/server";
import { spawnSync } from "node:child_process";
import { demoRoleUxArmed } from "@/lib/dev-signer-fence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The run route stores the child's running flag + pid on globalThis; share the same handle here.
const g = globalThis as unknown as { __vrxSuiteRunning?: boolean; __vrxSuitePid?: number };

function loopbackOnly(req: Request): boolean {
  const host = req.headers.get("host") ?? "";
  return host.startsWith("127.0.0.1") || host.startsWith("localhost") || host.startsWith("[::1]");
}

// Kill the suite child AND its descendants. On Windows a detached Node child is NOT a POSIX process group, so
// `process.kill(-pid)` throws and a bare SIGTERM can leave the `node suite.mjs` tree alive (which keeps emitting
// events to the dashboard — the "I can't stop it even after refresh" bug). Use taskkill /T /F (tree, force) on
// win32; fall back to SIGKILL + group-kill on POSIX.
function killTree(pid: number): boolean {
  if (process.platform === "win32") {
    try { const r = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" }); return r.status === 0; }
    catch { return false; }
  }
  let killed = false;
  try { process.kill(-pid, "SIGKILL"); killed = true; } catch { /* not a group leader */ }
  try { process.kill(pid, "SIGKILL"); killed = true; } catch { /* already gone */ }
  return killed;
}

// Fallback when the tracked pid is gone (e.g. the dev server restarted after the run was spawned, losing the
// globalThis handle): sweep for any orphaned `suite.mjs` node process and kill its tree. This is what makes STOP
// work "even after a refresh" — the refresh doesn't lose the child, but a dev-server reload would.
function killOrphanSuites(): number {
  let n = 0;
  try {
    if (process.platform === "win32") {
      // Find node PIDs whose command line runs our suite script, then tree-kill each.
      const q = spawnSync("wmic", ["process", "where", "name='node.exe'", "get", "ProcessId,CommandLine", "/format:csv"], { encoding: "utf8" });
      const out = q.stdout ?? "";
      for (const line of out.split(/\r?\n/)) {
        if (!/control-center[\\/]+suite\.mjs/.test(line)) continue;
        const pid = Number(line.trim().split(",").pop());
        if (Number.isFinite(pid) && pid > 0) { if (killTree(pid)) n++; }
      }
    } else {
      const q = spawnSync("pkill", ["-9", "-f", "control-center/suite.mjs"], { stdio: "ignore" });
      if (q.status === 0) n++;
    }
  } catch { /* best-effort */ }
  return n;
}

export async function POST(req: Request) {
  if (!demoRoleUxArmed()) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (!loopbackOnly(req)) return NextResponse.json({ error: "loopback_only" }, { status: 403 });

  const pid = g.__vrxSuitePid;
  let killed = false;
  if (pid) killed = killTree(pid);
  // Always sweep for orphans too — covers a lost pid handle (dev-server reload) and any double-spawn.
  const orphans = killOrphanSuites();
  g.__vrxSuiteRunning = false;
  g.__vrxSuitePid = undefined;
  return NextResponse.json({ ok: true, killed: killed || orphans > 0, orphans });
}

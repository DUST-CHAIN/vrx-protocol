// /api/ui-pins — the DEV-ONLY pin sink for the in-app "Inspect & Pin" overlay (Bug 2).
//
//  clicks any element in the running app → the overlay copies a compact pin tag AND posts it
// here; reads portal/.data/ui-pins.json at session start (the UI twin of the franc-mom-notes
// channel). No GUIDs are injected into the real UI — the overlay READS what's already present on
// demand (React component name + source file:line in dev builds + a text snippet + a DOM selector).
//
// ⚠️ FENCED identically to the surface it serves: writes are refused unless the wallet-less demo UX
// is armed (demoRoleUxArmed = public-demo flag OR localnet god-mode). On a real wallet deploy both
// flags are unset → this route 403s and the overlay never mounts, so it cannot exist in prod.
//
//   GET  /api/ui-pins        → { pins: Pin[] }         (newest last)
//   POST /api/ui-pins        → { ok: true, count }      body = Pin (without ts)
//   DELETE /api/ui-pins      → { ok: true }             clears the list

import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { demoRoleUxArmed } from "@/lib/dev-signer-fence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PINS_PATH = path.join(process.cwd(), ".data", "ui-pins.json");
const MAX_PINS = 200; // a pin list is a scratch channel, not a store — cap it so it can't grow unbounded

type Pin = {
  ts: string;
  label: string; // the compact human tag, e.g. 'BuyerPaymentPanel.tsx:234 · "Pay deposit" button'
  component?: string; // React component display name, when resolvable
  source?: string; // file:line from the React fiber (dev builds only)
  selector?: string; // a best-effort stable DOM selector
  text?: string; // trimmed text snippet of the element
  note?: string; // optional free-text typed for this pin
  url?: string; // the page the pin was taken on
};

async function readPins(): Promise<Pin[]> {
  try {
    const raw = await fs.readFile(PINS_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.pins) ? parsed.pins : [];
  } catch {
    return []; // missing/corrupt file → empty, never throw (scratch channel)
  }
}

async function writePins(pins: Pin[]): Promise<void> {
  await fs.mkdir(path.dirname(PINS_PATH), { recursive: true });
  await fs.writeFile(PINS_PATH, JSON.stringify({ pins }, null, 2), "utf8");
}

export async function GET() {
  if (!demoRoleUxArmed()) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  return NextResponse.json({ pins: await readPins() });
}

export async function POST(req: Request) {
  if (!demoRoleUxArmed()) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  let body: Partial<Pin>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_json" }, { status: 400 });
  }
  const label = typeof body.label === "string" ? body.label.trim() : "";
  if (!label) return NextResponse.json({ error: "label_required" }, { status: 400 });

  const pin: Pin = {
    ts: new Date().toISOString(),
    label: label.slice(0, 400),
    component: typeof body.component === "string" ? body.component.slice(0, 200) : undefined,
    source: typeof body.source === "string" ? body.source.slice(0, 400) : undefined,
    selector: typeof body.selector === "string" ? body.selector.slice(0, 600) : undefined,
    text: typeof body.text === "string" ? body.text.slice(0, 400) : undefined,
    note: typeof body.note === "string" ? body.note.slice(0, 1000) : undefined,
    url: typeof body.url === "string" ? body.url.slice(0, 600) : undefined,
  };

  const pins = await readPins();
  pins.push(pin);
  // keep only the most recent MAX_PINS
  const trimmed = pins.length > MAX_PINS ? pins.slice(pins.length - MAX_PINS) : pins;
  await writePins(trimmed);
  return NextResponse.json({ ok: true, count: trimmed.length });
}

export async function DELETE() {
  if (!demoRoleUxArmed()) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  await writePins([]);
  return NextResponse.json({ ok: true });
}

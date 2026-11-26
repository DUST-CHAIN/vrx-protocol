// /api/buyer/building-geo — a BUYER-SCOPED, GATED read of a building's location/site-plan geo for the
// /chat front. The building's exact location + land parcel + footprint polygon are DELIBERATELY withheld from
// a pre-conversation buyer (the anti-browsing funnel, §3 / lib/buyer-catalog: "geo pins stay gated until
// the operator OPENS specific units"). This route serves `building.geo` ONLY once the desk has opened ≥1 unit
// in this building to this buyer — exactly the point at which geo is already permitted (the same gate the
// opened-unit SitePlanMap rides on). Fail-closed: no grant → 403, no geo → { geo: null }.
//
//   GET ?account=<buyer>&building=<id>  → { geo } if the buyer has an opened unit here, else 403.
//
// AUTH: the `account` is bound to the proven session via requireCaller (never a trusted param in prod — the
// VRX-0001 class). A buyer may only read geo for a building THEY were opened units in, on THEIR OWN identity.

import { NextResponse } from "next/server";
import { grantsForBuyerBuilding } from "@/lib/unit-grants";
import { getBuilding } from "@/lib/catalog";
import { requireCaller } from "@/lib/caller";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const account = url.searchParams.get("account")?.trim() || "";
  const building = url.searchParams.get("building")?.trim() || "";

  // Bind the buyer identity to the proven session (a buyer may only read on their OWN account).
  const who = requireCaller(req, { param: account });
  if (!who.ok) return NextResponse.json({ error: "sign-in required" }, { status: 401 });
  if (!building) return NextResponse.json({ error: "building required" }, { status: 400 });

  // THE GATE: the desk must have opened ≥1 unit in this building to this buyer. No grant → the location stays
  // withheld (403), preserving the anti-browsing funnel for a casual pre-conversation browser.
  const grants = await grantsForBuyerBuilding(who.account, building);
  if (grants.length === 0) {
    return NextResponse.json({ error: "not opened to you yet" }, { status: 403 });
  }

  const bld = await getBuilding(building);
  // geo is optional on a building; absent → { geo: null } (the client renders no map, same absent-safe contract
  // as SitePlanMap itself). We expose ONLY geo here — no units, no price, no seller.
  return NextResponse.json({ geo: bld?.geo ?? null });
}

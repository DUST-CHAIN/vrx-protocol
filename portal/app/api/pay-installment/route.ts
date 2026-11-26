// /api/pay-installment — the BUYER pays their NEXT scheduled installment in $VRX (#3b). The completion-half
// twin of the deposit's `pay-vrx` action: where that settles the deposit, this pays down the agreed schedule after
// the contract is signed, advancing the deal through `in_completion` → `completed`.
//
//   POST { account, building, unit }  — the BUYER pays the next due line on (building, unit) from their own $VRX.
//
// AUTH (same posture as the deposit pay-vrx action): the payer MUST be the PROVEN caller AND the deal's buyer — a
// money charge never trusts a forgeable `?account=`. The amount is SERVER-derived from the ledger's nextDue (never
// client-sent). The money-move + idempotency + completion stamp are delegated to the ONE shared path
// lib/pay-installment.payInstallmentVrx — the authorization that relocates at V5 is done HERE (proven caller ==
// buyer); the executor trusts that (the authz seam).

import { NextResponse } from "next/server";
import { requireCaller } from "@/lib/caller";
import { payInstallmentVrx } from "@/lib/pay-installment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const account = typeof body.account === "string" ? body.account.trim() : "";
  const building = typeof body.building === "string" ? body.building.trim() : "";
  const unit = typeof body.unit === "string" ? body.unit.trim() : "";
  if (!account || !building || !unit) {
    return NextResponse.json({ error: "account + building + unit required" }, { status: 400 });
  }

  // The payer MUST be the proven caller AND pay only their OWN installment.
  const who = requireCaller(req, { param: account });
  if (!who.ok) return NextResponse.json({ error: "sign-in required" }, { status: 401 });
  if (who.account.toLowerCase() !== account.toLowerCase()) {
    return NextResponse.json({ error: "you can only pay your own installment" }, { status: 403 });
  }

  const res = await payInstallmentVrx(account, building, unit);
  if (!res.ok) {
    return NextResponse.json(
      {
        error: res.error,
        ...(res.balanceVrx !== undefined ? { balanceVrx: res.balanceVrx } : {}),
        ...(res.amountVrx !== undefined ? { amountVrx: res.amountVrx } : {}),
      },
      { status: res.status },
    );
  }
  if (res.alreadyPaid) return NextResponse.json({ alreadyPaid: true, line: res.line });
  return NextResponse.json({
    line: res.line,
    amountVrx: res.amountVrx,
    balanceVrx: res.balanceVrx,
    paidTo: res.paidTo,
    completed: res.completed,
  });
}

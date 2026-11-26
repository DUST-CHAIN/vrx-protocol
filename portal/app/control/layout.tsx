// /control layout — gates the Control Center to the demo build + marks it noindex (Slice 1).
// The dashboard is a watch/debug surface, NOT a product page: it must be absent on a real serving deploy
// (same posture as the /api/control/* routes — 404 when the demo flag is off) and must never be indexed.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { demoRoleUxArmed } from "@/lib/dev-signer-fence";

export const metadata: Metadata = {
  title: "VRX — Proof of Flows",
  robots: { index: false, follow: false }, // noindex — never a public surface
};

export default function ControlLayout({ children }: { children: React.ReactNode }) {
  // Visible only on a demo/dev build; a real deploy 404s (looks absent, not merely forbidden).
  if (!demoRoleUxArmed()) notFound();
  return <>{children}</>;
}

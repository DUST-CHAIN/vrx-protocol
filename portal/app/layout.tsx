import type { Metadata } from "next";
import type { ReactNode } from "react";
import { inter } from "@/lib/fonts";
import { WalletProvider } from "@/lib/wallet";
import { RoleProvider } from "@/lib/role";
import { CurrencyProvider } from "@/lib/currency-provider";
import { PrefsProvider } from "@/lib/prefs";
import ConditionalNav from "@/components/ConditionalNav";
import DevAccountSwitcher from "@/components/DevAccountSwitcher";
import PasswordGate from "@/components/PasswordGate";
import AppShellGuards from "@/components/AppShellGuards";
import HelpWidget from "@/components/HelpWidget";
import OnboardingSequence from "@/components/OnboardingSequence";
import OtsUptimeBars from "@/components/OtsUptimeBars";
import VrxLivenessBars from "@/components/VrxLivenessBars";
import TrustOverlay from "@/components/TrustOverlay";
import InspectPin from "@/components/InspectPin";
import "./globals.css";

export const metadata: Metadata = {
  title: "VRX — a preview of Vetted Realty",
  description:
    "Constitutional freedom to globally transact. A private, secure reservation platform — a peek into the Vetted Realty world.",
  //  (: keep bots out). Tell every compliant crawler NOT to index/follow — a private preview should
  // never surface in search. Belt-and-suspenders with app/robots.ts (robots.txt) + the middleware UA wall.
  robots: { index: false, follow: false, nocache: true },
  // S159c PWA: iOS ignores the manifest's `display`, so opt it into standalone/fullscreen the Apple way.
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "VRX" },
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  // S159c: match the PWA theme + paint behind the notch so the standalone/installed app reads fullscreen.
  themeColor: "#0a0e17",
  viewportFit: "cover" as const,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body
        style={{
          margin: 0,
          // Self-hosted Inter (lib/fonts) with the old system stack as the built-in fallback (F5, de-google).
          fontFamily: "var(--font-inter), system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif",
          background: "#0a0e17",
          color: "#e8ecf4",
        }}
      >
        <PasswordGate>
          <AppShellGuards>
            <WalletProvider>
              <RoleProvider>
                <CurrencyProvider>
                  <PrefsProvider>
                    <ConditionalNav />
                    {children}
                    <DevAccountSwitcher />
                    <HelpWidget />
                    {/* The Bitcoin-anchor trust signal (bottom bars) + its full-screen overlay payload.
                        Mounted inside WalletProvider so the overlay reads the active account for "your records". */}
                    <OtsUptimeBars />
                    {/* The sibling trust signal: VRX's OWN independent liveness checks, stacked just above the
 Bitcoin-anchor bars — "density of independent checks passing". */}
                    <VrxLivenessBars />
                    <TrustOverlay />
                    {/* DEV-ONLY: point-at-an-element pin overlay (Bug 2). Fenced to demoRoleUxArmed —
                        renders null + its /api/ui-pins sink 403s on a real deploy. */}
                    <InspectPin />
                    <OnboardingSequence />
                  </PrefsProvider>
                </CurrencyProvider>
              </RoleProvider>
            </WalletProvider>
          </AppShellGuards>
        </PasswordGate>
      </body>
    </html>
  );
}

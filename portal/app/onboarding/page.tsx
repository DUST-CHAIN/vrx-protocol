"use client";

//  unify: /onboarding is now the "Onboarding" SECTION of the owner control center (/root).
// This thin redirect keeps old bookmarks/links working.

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function OnboardingRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/root?section=onboarding");
  }, [router]);
  return null;
}

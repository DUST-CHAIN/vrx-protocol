"use client";

//  unify: /provisioned is now the "Onboarded" SECTION of the owner control center (/root).
// This thin redirect keeps old bookmarks/links working.

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function ProvisionedRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/root?section=onboarded");
  }, [router]);
  return null;
}

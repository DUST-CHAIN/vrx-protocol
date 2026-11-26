"use client";

//  unify: /applications is now the "Applications" SECTION of the owner control center (/root).
// This thin redirect keeps old bookmarks/links working.

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function ApplicationsRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/root?section=applications");
  }, [router]);
  return null;
}
